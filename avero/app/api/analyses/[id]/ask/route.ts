import { auth } from '@clerk/nextjs/server';
import { AIMessage, HumanMessage, type BaseMessage } from '@langchain/core/messages';
import { NextResponse } from 'next/server';
import { graph } from '@/agent/src/agent';
import {
    acquireAskStreamLock,
    askCacheKey,
    consumeAskQuota,
    friendlyUpstreamError,
    readAskCache,
    writeAskCache,
    type AskSelectionInput,
} from '@/lib/ask-guard';
import { mintAgentToken } from '@/lib/agent-token';
import { createAdminSupabase } from '@/lib/supabase/admin';
import type { Json } from '@/lib/supabase/database.types';
import { createServerSupabase } from '@/lib/supabase/server';

export const maxDuration = 60;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_MESSAGE_CHARS = 1_500;
const MAX_STORED_TURNS = 24;

type AskBody = {
    message: string;
    threadId?: string | null;
    selection?: AskSelectionInput;
};

type ThreadOwner = {
    userId: string;
    organizationId: string;
    analysisId: string;
};

type StoredTurn = {
    role: 'user' | 'assistant';
    content: string;
};

export async function POST(
    request: Request,
    { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
    const { id } = await params;
    if (!UUID.test(id)) {
        return NextResponse.json({ error: 'Invalid analysis id' }, { status: 400 });
    }

    const { userId } = await auth();
    if (!userId) {
        return NextResponse.json({ error: 'Authentication required' }, { status: 401 });
    }

    const parsed = parseAskBody(await request.json().catch(() => null));
    if (!parsed) {
        return NextResponse.json({ error: 'Message is required' }, { status: 400 });
    }

    if (parsed.threadId && !UUID.test(parsed.threadId)) {
        return NextResponse.json({ error: 'Invalid thread id' }, { status: 400 });
    }

    // Ownership check goes through the caller's Clerk session and Postgres RLS.
    const supabase = await createServerSupabase();
    const { data: analysis, error } = await supabase
        .from('analyses')
        .select('id, organization_id, status, commit_sha, schema_version')
        .eq('id', id)
        .maybeSingle();

    if (error) {
        return NextResponse.json(
            { error: `Couldn't read analysis: ${error.message}` },
            { status: 500 },
        );
    }
    if (!analysis) {
        return NextResponse.json({ error: 'Analysis not found' }, { status: 404 });
    }
    if (analysis.status !== 'complete') {
        return NextResponse.json({ error: 'Analysis is not complete yet' }, { status: 409 });
    }

    const existingThreadId = parsed.threadId || null;
    const isCacheEligible = !existingThreadId;
    const cacheKey = isCacheEligible
        ? askCacheKey(
              {
                  analysisId: analysis.id,
                  commitSha: analysis.commit_sha,
                  schemaVersion: analysis.schema_version,
              },
              parsed.selection ?? null,
              parsed.message,
          )
        : null;
    const threadOwner: ThreadOwner = {
        userId,
        organizationId: analysis.organization_id,
        analysisId: analysis.id,
    };
    const userPrompt = formatPromptWithSelection(parsed.message, parsed.selection ?? null);

    // 1. Check immutable repository Q&A cache first (0 LLM tokens, 0 quota cost).
    if (cacheKey) {
        const cached = await readAskCache(supabase, cacheKey);
        if (cached) {
            const seeded = await createAgentThread(threadOwner, [
                { role: 'user', content: userPrompt },
                { role: 'assistant', content: cached.answer },
            ]);
            if (seeded.ok) {
                return streamCachedAnswer(cached.answer, cached.steps, seeded.threadId);
            }
            return NextResponse.json({ error: seeded.error }, { status: seeded.status });
        }
    }

    // 2. Enforce 1 active Ask stream per user before verifying/loading thread state or consuming quota.
    const releaseLock = acquireAskStreamLock(userId);
    if (!releaseLock) {
        return NextResponse.json(
            { error: 'Wait for your current answer to finish before sending another question.' },
            { status: 429 },
        );
    }

    let priorTurns: StoredTurn[] = [];
    if (existingThreadId) {
        const loaded = await loadOwnedThread(existingThreadId, threadOwner);
        if (!loaded.ok) {
            releaseLock();
            return NextResponse.json({ error: loaded.error }, { status: loaded.status });
        }
        priorTurns = loaded.turns;
    }

    // 3. Consume sliding-window quota after acquiring the stream lock and validating thread ownership.
    const quota = await consumeAskQuota(userId, analysis.organization_id);
    if (!quota.allowed) {
        releaseLock();
        return NextResponse.json(
            { error: quota.message },
            {
                status: 429,
                headers: { 'retry-after': String(quota.retryAfterSeconds) },
            },
        );
    }

    let threadId = existingThreadId;
    if (!threadId) {
        const created = await createAgentThread(threadOwner, []);
        if (!created.ok) {
            releaseLock();
            return NextResponse.json({ error: created.error }, { status: created.status });
        }
        threadId = created.threadId;
    }

    const toolToken = mintAgentToken({
        orgId: analysis.organization_id,
        analysisId: analysis.id,
    });

    const nextTurns: StoredTurn[] = [...priorTurns, { role: 'user', content: userPrompt }];
    const inputMessages: BaseMessage[] = nextTurns.map((turn) =>
        turn.role === 'user' ? new HumanMessage(turn.content) : new AIMessage(turn.content),
    );

    const activeThreadId = threadId;
    const orgId = analysis.organization_id;
    const encoder = new TextEncoder();
    let cancelled = false;
    let closed = false;

    const stream = new ReadableStream<Uint8Array>({
        async start(controller) {
            const send = (event: string, data: unknown) => {
                if (closed || cancelled || request.signal.aborted) return;
                try {
                    controller.enqueue(
                        encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`),
                    );
                } catch {
                    closed = true;
                }
            };

            send('thread', { threadId: activeThreadId });

            const seenToolCalls = new Set<string>();
            const seenToolResults = new Set<string>();
            const streamedTextByMsg = new Map<string, string>();
            const recordedSteps: Array<{ name: string; label: string }> = [];
            let fullAnswer = '';
            let hadError = false;

            const emit = (event: string, data: unknown) => {
                if (
                    event === 'tool_call' &&
                    isRecord(data) &&
                    typeof data.name === 'string' &&
                    typeof data.label === 'string'
                ) {
                    recordedSteps.push({ name: data.name, label: data.label });
                } else if (event === 'token' && isRecord(data) && typeof data.text === 'string') {
                    fullAnswer += data.text;
                } else if (event === 'error') {
                    hadError = true;
                }
                send(event, data);
            };

            try {
                const graphStream = await graph.stream(
                    { messages: inputMessages },
                    {
                        streamMode: ['updates', 'messages'],
                        configurable: { tool_token: toolToken },
                        signal: request.signal,
                    },
                );

                for await (const chunk of graphStream) {
                    if (cancelled || request.signal.aborted) break;
                    if (!Array.isArray(chunk) || chunk.length < 2) continue;
                    const [mode, payload] = chunk;
                    if (typeof mode !== 'string') continue;

                    relayLangGraphChunk(
                        mode,
                        payload,
                        seenToolCalls,
                        seenToolResults,
                        streamedTextByMsg,
                        emit,
                    );
                }

                if (!hadError && !cancelled && !request.signal.aborted && fullAnswer.trim()) {
                    await appendCompletedExchange(activeThreadId, threadOwner, [
                        { role: 'user', content: userPrompt },
                        { role: 'assistant', content: fullAnswer },
                    ]).catch(() => {
                        // Thread persistence failure should not break a completed stream.
                    });

                    if (cacheKey) {
                        await writeAskCache({
                            organizationId: orgId,
                            key: cacheKey,
                            answer: fullAnswer,
                            steps: recordedSteps,
                        }).catch(() => {
                            // Cache write failure should never break a completed response.
                        });
                    }
                }

                send('done', {});
            } catch (err) {
                if (!cancelled && !request.signal.aborted) {
                    const raw = err instanceof Error ? err.message : 'Stream interrupted';
                    send('error', { message: friendlyUpstreamError(raw) });
                }
            } finally {
                releaseLock();
                if (!closed) {
                    closed = true;
                    try {
                        controller.close();
                    } catch {
                        // Downstream stream was already closed or cancelled.
                    }
                }
            }
        },
        cancel() {
            cancelled = true;
            closed = true;
            releaseLock();
        },
    });

    return new Response(stream, {
        headers: {
            'content-type': 'text/event-stream; charset=utf-8',
            'cache-control': 'no-cache, no-transform',
            connection: 'keep-alive',
        },
    });
}

async function createAgentThread(
    owner: ThreadOwner,
    initialTurns: StoredTurn[],
): Promise<{ ok: true; threadId: string } | { ok: false; status: number; error: string }> {
    try {
        const admin = createAdminSupabase();
        const { data, error } = await admin
            .from('ask_threads')
            .insert({
                user_id: owner.userId,
                organization_id: owner.organizationId,
                analysis_id: owner.analysisId,
                messages: initialTurns.slice(-MAX_STORED_TURNS) as unknown as NonNullable<Json>,
            })
            .select('id')
            .single();

        if (error || !data?.id) {
            return { ok: false, status: 500, error: 'Could not start conversation session.' };
        }
        return { ok: true, threadId: data.id };
    } catch {
        return { ok: false, status: 503, error: 'Conversation storage is unavailable right now.' };
    }
}

async function loadOwnedThread(
    threadId: string,
    expected: ThreadOwner,
): Promise<{ ok: true; turns: StoredTurn[] } | { ok: false; status: number; error: string }> {
    try {
        const admin = createAdminSupabase();
        const { data, error } = await admin
            .from('ask_threads')
            .select('messages')
            .eq('id', threadId)
            .eq('user_id', expected.userId)
            .eq('organization_id', expected.organizationId)
            .eq('analysis_id', expected.analysisId)
            .maybeSingle();

        if (error) {
            return { ok: false, status: 500, error: 'Could not load conversation thread.' };
        }
        if (!data) {
            return { ok: false, status: 404, error: 'Conversation thread not found' };
        }

        return { ok: true, turns: parseStoredTurns(data.messages) };
    } catch {
        return { ok: false, status: 503, error: 'Conversation storage is unavailable right now.' };
    }
}

async function appendCompletedExchange(
    threadId: string,
    expected: ThreadOwner,
    exchange: [StoredTurn, StoredTurn],
): Promise<void> {
    const admin = createAdminSupabase();
    const maxRetries = 4;

    for (let attempt = 0; attempt < maxRetries; attempt++) {
        const { data, error } = await admin
            .from('ask_threads')
            .select('messages, updated_at')
            .eq('id', threadId)
            .eq('user_id', expected.userId)
            .eq('organization_id', expected.organizationId)
            .eq('analysis_id', expected.analysisId)
            .maybeSingle();

        if (error || !data) {
            return;
        }

        const currentTurns = parseStoredTurns(data.messages);
        const mergedTurns = [...currentTurns, ...exchange].slice(-MAX_STORED_TURNS);
        const nextUpdatedAt = new Date().toISOString();

        // Compare-and-swap on updated_at so a concurrent write across server instances
        // cannot be clobbered without re-reading the latest messages first.
        const { data: updatedRows, error: updateError } = await admin
            .from('ask_threads')
            .update({
                messages: mergedTurns as unknown as NonNullable<Json>,
                updated_at: nextUpdatedAt,
            })
            .eq('id', threadId)
            .eq('user_id', expected.userId)
            .eq('organization_id', expected.organizationId)
            .eq('analysis_id', expected.analysisId)
            .eq('updated_at', data.updated_at)
            .select('id');

        if (!updateError && Array.isArray(updatedRows) && updatedRows.length > 0) {
            return;
        }
    }
}

function parseStoredTurns(raw: unknown): StoredTurn[] {
    if (!Array.isArray(raw)) return [];
    const turns: StoredTurn[] = [];
    for (const item of raw) {
        if (!isRecord(item)) continue;
        if (
            (item.role === 'user' || item.role === 'assistant') &&
            typeof item.content === 'string' &&
            item.content.length > 0
        ) {
            turns.push({ role: item.role, content: item.content });
        }
    }
    return turns;
}

function streamCachedAnswer(
    answer: string,
    steps: Array<{ name: string; label: string }>,
    threadId: string,
): Response {
    const encoder = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>({
        start(controller) {
            const send = (event: string, data: unknown) => {
                controller.enqueue(
                    encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`),
                );
            };

            send('thread', { threadId });
            steps.forEach((step, idx) => {
                const id = `cached-${idx}`;
                send('tool_call', { id, name: step.name, label: step.label });
                send('tool_result', { id, name: step.name, ok: true });
            });
            send('token', { text: answer });
            send('done', {});
            controller.close();
        },
    });

    return new Response(stream, {
        headers: {
            'content-type': 'text/event-stream; charset=utf-8',
            'cache-control': 'no-cache, no-transform',
            connection: 'keep-alive',
        },
    });
}

function relayLangGraphChunk(
    event: string,
    payload: unknown,
    seenToolCalls: Set<string>,
    seenToolResults: Set<string>,
    streamedTextByMsg: Map<string, string>,
    send: (event: string, data: unknown) => void,
): void {
    if (event === 'messages') {
        if (!Array.isArray(payload) || payload.length < 1) return;
        const msg = payload[0];
        const meta = payload[1];
        if (!isRecord(msg)) return;
        if (isRecord(meta) && meta.langgraph_node === 'tools') return;
        if (!isAssistantChunk(msg)) return;

        const text = extractMessageText(msg.content);
        if (!text) return;

        const msgId = typeof msg.id === 'string' && msg.id ? msg.id : 'default';
        const prev = streamedTextByMsg.get(msgId) ?? '';
        if (text === prev) return;

        if (text.startsWith(prev)) {
            const delta = text.slice(prev.length);
            streamedTextByMsg.set(msgId, text);
            if (delta) send('token', { text: delta });
        } else {
            streamedTextByMsg.set(msgId, prev + text);
            send('token', { text });
        }
        return;
    }

    if (event === 'updates' && isRecord(payload)) {
        for (const nodeOutput of Object.values(payload)) {
            if (!isRecord(nodeOutput) || !Array.isArray(nodeOutput.messages)) continue;
            for (const msg of nodeOutput.messages) {
                if (!isRecord(msg)) continue;
                if (Array.isArray(msg.tool_calls)) {
                    for (const tc of msg.tool_calls) {
                        if (!isRecord(tc)) continue;
                        const id = typeof tc.id === 'string' ? tc.id : '';
                        const name = typeof tc.name === 'string' ? tc.name : '';
                        if (!id || !name || seenToolCalls.has(id)) continue;
                        seenToolCalls.add(id);
                        const args = isRecord(tc.args) ? tc.args : {};
                        send('tool_call', {
                            id,
                            name,
                            label: describeToolCall(name, args),
                        });
                    }
                }
                if (isToolResultMessage(msg)) {
                    const id = typeof msg.tool_call_id === 'string' ? msg.tool_call_id : '';
                    const name = typeof msg.name === 'string' ? msg.name : '';
                    if (!id || seenToolResults.has(id)) continue;
                    seenToolResults.add(id);
                    send('tool_result', {
                        id,
                        name,
                        ok: msg.status !== 'error',
                    });
                }
            }
        }
    }
}

function isAssistantChunk(msg: Record<string, unknown>): boolean {
    const type = typeof msg.type === 'string' ? msg.type : '';
    if (type === 'ai' || type === 'AIMessageChunk') return true;
    const getType = msg._getType;
    if (typeof getType === 'function') {
        const resolved = (getType as () => unknown).call(msg);
        return resolved === 'ai';
    }
    return false;
}

function isToolResultMessage(msg: Record<string, unknown>): boolean {
    const type = typeof msg.type === 'string' ? msg.type : '';
    if (type === 'tool') return true;
    const getType = msg._getType;
    if (typeof getType === 'function') {
        const resolved = (getType as () => unknown).call(msg);
        return resolved === 'tool';
    }
    return false;
}

function describeToolCall(name: string, args: Record<string, unknown>): string {
    switch (name) {
        case 'get_analysis_summary':
            return 'Reading repository summary';
        case 'search_files':
            return typeof args.query === 'string'
                ? `Searching files matching "${args.query}"`
                : 'Searching files';
        case 'list_files_by_role':
            return typeof args.role === 'string'
                ? `Listing ${args.role} files`
                : 'Listing files by role';
        case 'get_file_neighbours':
            return typeof args.path === 'string'
                ? `Checking imports & importers of ${args.path}`
                : 'Checking file neighbours';
        case 'walk_dependencies': {
            const dir = args.direction === 'dependents' ? 'blast radius' : 'dependency chain';
            return typeof args.path === 'string'
                ? `Walking ${dir} from ${args.path}`
                : `Walking ${dir}`;
        }
        case 'get_routes':
            return typeof args.pathPrefix === 'string'
                ? `Reading routes under ${args.pathPrefix}`
                : 'Reading route table';
        default:
            return 'Looking up repository graph';
    }
}

function extractMessageText(content: unknown): string {
    if (typeof content === 'string') return content;
    if (!Array.isArray(content)) return '';
    let out = '';
    for (const part of content) {
        if (typeof part === 'string') {
            out += part;
        } else if (isRecord(part) && part.type === 'text' && typeof part.text === 'string') {
            out += part.text;
        }
    }
    return out;
}

function formatPromptWithSelection(message: string, selection: AskSelectionInput): string {
    if (!selection) return message;
    if (selection.kind === 'file') {
        return `[Selected in UI: file \`${selection.path}\`]\n${message}`;
    }
    return `[Selected in UI: folder \`${selection.dir === '.' ? '(root)' : `${selection.dir}/`}\`]\n${message}`;
}

function parseAskBody(raw: unknown): AskBody | null {
    if (!isRecord(raw)) return null;
    const message =
        typeof raw.message === 'string' ? raw.message.trim().slice(0, MAX_MESSAGE_CHARS) : '';
    if (!message) return null;
    const threadId = typeof raw.threadId === 'string' ? raw.threadId.trim() : null;
    let selection: AskSelectionInput = null;
    if (isRecord(raw.selection)) {
        if (raw.selection.kind === 'file' && typeof raw.selection.path === 'string') {
            selection = { kind: 'file', path: raw.selection.path };
        } else if (raw.selection.kind === 'group' && typeof raw.selection.dir === 'string') {
            selection = { kind: 'group', dir: raw.selection.dir };
        }
    }
    return { message, threadId, selection };
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}
