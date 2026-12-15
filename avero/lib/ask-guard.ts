import { createHash } from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import { createAdminSupabase } from '@/lib/supabase/admin';
import type { Database } from '@/lib/supabase/database.types';

const ASK_CACHE_VERSION = 'ask-v1';
const ASK_MODEL_BUCKET = 'groq-free-pool-v1';

// Per-user limits for uncached Ask calls (cache hits are unlimited and free).
const MINUTE_LIMIT = Number(process.env.ASK_RATE_LIMIT_PER_MINUTE ?? 6);
const DAY_LIMIT = Number(process.env.ASK_RATE_LIMIT_PER_DAY ?? 30);

export type AskSelectionInput =
    { kind: 'file'; path: string } | { kind: 'group'; dir: string } | null;

export type AskCacheScope = {
    analysisId: string;
    commitSha: string | null;
    schemaVersion: number | null;
};

type CachedAskPayload = {
    answer: string;
    steps: Array<{ name: string; label: string }>;
};

export function askCacheKey(
    scope: AskCacheScope,
    selection: AskSelectionInput,
    message: string,
): string {
    const normalizedMessage = message.trim().replace(/\s+/g, ' ');
    const normalizedSelection = selection
        ? selection.kind === 'file'
            ? `file:${selection.path}`
            : `group:${selection.dir}`
        : 'repo';

    return createHash('sha256')
        .update(
            JSON.stringify({
                v: ASK_CACHE_VERSION,
                analysisId: scope.analysisId,
                commitSha: scope.commitSha ?? '',
                schemaVersion: scope.schemaVersion ?? 0,
                selection: normalizedSelection,
                message: normalizedMessage,
            }),
        )
        .digest('hex');
}

export async function readAskCache(
    supabase: SupabaseClient<Database>,
    key: string,
): Promise<CachedAskPayload | null> {
    const { data, error } = await supabase
        .from('ai_cache')
        .select('body')
        .eq('task', 'ask-repo')
        .eq('key', key)
        .maybeSingle();

    if (error || !data?.body) return null;

    try {
        const parsed = JSON.parse(data.body) as Partial<CachedAskPayload>;
        if (typeof parsed.answer !== 'string' || !parsed.answer.trim()) return null;
        const steps = Array.isArray(parsed.steps)
            ? parsed.steps.filter(
                  (s): s is { name: string; label: string } =>
                      typeof s === 'object' &&
                      s !== null &&
                      typeof s.name === 'string' &&
                      typeof s.label === 'string',
              )
            : [];
        return { answer: parsed.answer, steps };
    } catch {
        return null;
    }
}

export async function writeAskCache(params: {
    organizationId: string;
    key: string;
    answer: string;
    steps: Array<{ name: string; label: string }>;
}): Promise<void> {
    const answer = params.answer.trim();
    if (!answer) return;

    const admin = createAdminSupabase();
    await admin.from('ai_cache').upsert(
        {
            organization_id: params.organizationId,
            key: params.key,
            task: 'ask-repo',
            model: ASK_MODEL_BUCKET,
            body: JSON.stringify({
                answer,
                steps: params.steps,
            } satisfies CachedAskPayload),
        },
        { onConflict: 'organization_id,key', ignoreDuplicates: true },
    );
}

// ── Per-user active stream lock (1 concurrent Ask stream per user) ───────────

const activeUserStreams = new Map<string, number>();
const STREAM_LOCK_TTL_MS = 90_000;

export function acquireAskStreamLock(userId: string): (() => void) | null {
    const now = Date.now();
    const existing = activeUserStreams.get(userId);
    if (existing !== undefined && now - existing < STREAM_LOCK_TTL_MS) {
        return null;
    }
    activeUserStreams.set(userId, now);
    let released = false;
    return () => {
        if (released) return;
        released = true;
        if (activeUserStreams.get(userId) === now) {
            activeUserStreams.delete(userId);
        }
    };
}

// ── Per-user sliding window quota (Postgres RPC + in-memory fallback) ────────

const memoryWindows = new Map<
    string,
    { minKey: number; minCount: number; dayKey: string; dayCount: number }
>();

export type QuotaDecision =
    { allowed: true } | { allowed: false; retryAfterSeconds: number; message: string };

export async function consumeAskQuota(
    userId: string,
    organizationId: string,
): Promise<QuotaDecision> {
    try {
        const admin = createAdminSupabase();
        const { data, error } = await admin.rpc('consume_ask_quota', {
            p_user_id: userId,
            p_org_id: organizationId,
            p_minute_limit: MINUTE_LIMIT,
            p_day_limit: DAY_LIMIT,
        });

        const row = Array.isArray(data) ? data[0] : data;
        if (!error && row && typeof row.allowed === 'boolean') {
            if (row.allowed) return { allowed: true };
            const retry = Math.max(1, Number(row.retry_after_seconds ?? 30));
            const isDaily = row.reason === 'day_limit';
            return {
                allowed: false,
                retryAfterSeconds: retry,
                message: isDaily
                    ? `Daily Ask limit (${DAY_LIMIT} fresh questions/day) reached. Starter prompts and previously answered questions remain available.`
                    : `Too many questions in a short burst (${MINUTE_LIMIT}/min). Try again in ${retry}s.`,
            };
        }
    } catch {
        // Fall through to process-local limiter if RPC is unreachable.
    }

    const now = Date.now();
    const minKey = Math.floor(now / 60_000);
    const dayKey = new Date(now).toISOString().slice(0, 10);
    const prev = memoryWindows.get(userId);

    const minCount = prev && prev.minKey === minKey ? prev.minCount + 1 : 1;
    const dayCount = prev && prev.dayKey === dayKey ? prev.dayCount + 1 : 1;

    if (minCount > MINUTE_LIMIT) {
        const retryAfterSeconds = Math.max(1, 60 - Math.floor((now % 60_000) / 1000));
        return {
            allowed: false,
            retryAfterSeconds,
            message: `Too many questions in a short burst (${MINUTE_LIMIT}/min). Try again in ${retryAfterSeconds}s.`,
        };
    }

    if (dayCount > DAY_LIMIT) {
        return {
            allowed: false,
            retryAfterSeconds: 3600,
            message: `Daily Ask limit (${DAY_LIMIT} fresh questions/day) reached. Previously answered questions remain available.`,
        };
    }

    memoryWindows.set(userId, { minKey, minCount, dayKey, dayCount });
    return { allowed: true };
}

export function friendlyUpstreamError(rawMessage: string): string {
    if (
        rawMessage.includes('429') ||
        rawMessage.includes('rate_limit_exceeded') ||
        rawMessage.includes('Tokens per minute') ||
        rawMessage.includes('Requests per day')
    ) {
        return 'Free-tier AI capacity is temporarily busy across all models. Wait ~20 seconds and retry, or try one of the cached starter questions.';
    }
    return rawMessage;
}
