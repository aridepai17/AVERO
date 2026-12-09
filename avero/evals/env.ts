import { existsSync } from 'node:fs';
import { resolve } from 'node:path';

// Load .env.local first (matching Next.js), then .env, without clobbering
// variables already passed in the process environment.
for (const file of ['.env.local', '.env']) {
    const fullPath = resolve(process.cwd(), file);
    if (existsSync(fullPath)) {
        process.loadEnvFile(fullPath);
    }
}

export function requireEnv(name: string): string {
    const value = process.env[name]?.trim();
    if (!value) {
        throw new Error(`Missing required environment variable ${name}`);
    }
    return value;
}

export function assertEvalEnv(options: { requireLangSmith?: boolean } = {}): void {
    requireEnv('NEXT_PUBLIC_SUPABASE_URL');
    requireEnv('SUPABASE_SECRET_KEY');
    requireEnv('GROQ_API_KEY');
    if (options.requireLangSmith) {
        requireEnv('LANGSMITH_API_KEY');
    }
}
