import { createHmac, timingSafeEqual } from 'node:crypto';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { env } from './env';
import type { Database } from './supabase/database.types';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DEFAULT_TTL_SECONDS = 300;

export type AgentTokenClaims = {
    orgId: string;
    analysisId: string;
};

// Short-lived HS256 JWT carrying org_id and analysis_id so Postgres RLS
// enforces single-analysis isolation without touching SUPABASE_SECRET_KEY.
export function mintAgentToken(claims: AgentTokenClaims, ttlSeconds = DEFAULT_TTL_SECONDS): string {
    const now = Math.floor(Date.now() / 1000);
    const header = base64UrlEncode(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
    const payload = base64UrlEncode(
        JSON.stringify({
            aud: 'authenticated',
            role: 'authenticated',
            sub: 'avero-agent-tools',
            org_id: claims.orgId,
            analysis_id: claims.analysisId,
            iat: now,
            exp: now + ttlSeconds,
        }),
    );
    const unsigned = `${header}.${payload}`;
    const signature = signHs256(unsigned, env('SUPABASE_JWT_SECRET'));
    return `${unsigned}.${signature}`;
}

export function verifyAgentToken(token: string): AgentTokenClaims | null {
    const parts = token.split('.');
    if (parts.length !== 3) return null;
    const [encodedHeader, encodedPayload, encodedSig] = parts;
    if (!encodedHeader || !encodedPayload || !encodedSig) return null;

    const expectedSig = signHs256(`${encodedHeader}.${encodedPayload}`, env('SUPABASE_JWT_SECRET'));
    const actualBuf = Buffer.from(encodedSig);
    const expectedBuf = Buffer.from(expectedSig);
    if (actualBuf.length !== expectedBuf.length || !timingSafeEqual(actualBuf, expectedBuf)) {
        return null;
    }

    const header = parseJsonObject(base64UrlDecode(encodedHeader));
    const payload = parseJsonObject(base64UrlDecode(encodedPayload));
    if (!header || !payload) return null;
    if (header.alg !== 'HS256') return null;
    if (payload.role !== 'authenticated' || payload.aud !== 'authenticated') return null;

    const now = Math.floor(Date.now() / 1000);
    if (typeof payload.exp !== 'number' || payload.exp <= now) return null;

    const orgId = typeof payload.org_id === 'string' ? payload.org_id : '';
    const analysisId = typeof payload.analysis_id === 'string' ? payload.analysis_id : '';
    if (!orgId || !UUID.test(analysisId)) return null;

    return { orgId, analysisId };
}

export function createToolSupabase(token: string): SupabaseClient<Database> {
    return createClient<Database>(
        env('NEXT_PUBLIC_SUPABASE_URL'),
        env('NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY'),
        {
            accessToken: async () => token,
            auth: { persistSession: false, autoRefreshToken: false },
        },
    );
}

function signHs256(input: string, secret: string): string {
    return createHmac('sha256', secret).update(input).digest('base64url');
}

function base64UrlEncode(text: string): string {
    return Buffer.from(text, 'utf8').toString('base64url');
}

function base64UrlDecode(encoded: string): string {
    return Buffer.from(encoded, 'base64url').toString('utf8');
}

function parseJsonObject(text: string): Record<string, unknown> | null {
    try {
        const value: unknown = JSON.parse(text);
        return typeof value === 'object' && value !== null && !Array.isArray(value)
            ? (value as Record<string, unknown>)
            : null;
    } catch {
        return null;
    }
}
