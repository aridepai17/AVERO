import type { SupabaseClient } from '@supabase/supabase-js';
import type { Coverage, ParseResult } from '../parser/index.ts';
import type { Database, Json } from '../supabase/database.types.ts';
import { SupersededError } from './run.ts';

type Db = SupabaseClient<Database>;

// Each request stays well inside PostgREST's statement timeout. Chunks aren't
// one transaction, but each write locks the analysis row and verifies
// started_at atomically, nothing reads as complete until the final update, and
// a failure part-way is caught by continueRun to mark the run failed.
const FILE_CHUNK = 1000;
const EDGE_CHUNK = 2000;
const ROLE_CHUNK = 2000;
const ROUTE_CHUNK = 2000;

// The skipped-file list lives in the files table; storing it twice would let
// the two disagree.
export type StoredCoverage = Omit<Coverage, 'files'> & {
    files: Omit<Coverage['files'], 'skippedFiles'>;
};

function isSupersededError(error: { code?: string; message?: string }): boolean {
    return error.code === 'P0002' || Boolean(error.message?.includes('SUPERSEDED:'));
}

export async function storeResult(
    db: Db,
    analysis: { id: string; organizationId: string; claimedStartedAt: string },
    result: ParseResult,
): Promise<void> {
    // A re-run replaces what the last run stored; edges, roles, and routes go with their files.
    // The RPC locks the analysis row and verifies started_at atomically.
    const cleared = await db.rpc('clear_analysis_files_for_run', {
        p_analysis_id: analysis.id,
        p_claimed_started_at: analysis.claimedStartedAt,
    });
    if (cleared.error) {
        if (isSupersededError(cleared.error)) {
            throw new SupersededError(`Analysis ${analysis.id} was taken over by a newer run`);
        }
        throw new Error(`Clearing the previous run's files failed: ${cleared.error.message}`);
    }

    const rows: Database['public']['Tables']['files']['Insert'][] = [
        ...result.files.map((f) => ({
            organization_id: analysis.organizationId,
            analysis_id: analysis.id,
            path: f.path,
            module: f.module,
            lines: f.lines,
            bytes: f.bytes,
            hash: f.hash,
            fan_in: f.fanIn,
            fan_out: f.fanOut,
            reached_by: f.reachedBy,
            exports: f.exports,
        })),
        ...result.coverage.files.skippedFiles.map((f) => ({
            organization_id: analysis.organizationId,
            analysis_id: analysis.id,
            path: f.path,
            skip_reason: f.reason,
            skip_detail: f.detail,
        })),
    ];

    for (let i = 0; i < rows.length; i += FILE_CHUNK) {
        const { error } = await db.rpc('insert_analysis_files_for_run', {
            p_analysis_id: analysis.id,
            p_claimed_started_at: analysis.claimedStartedAt,
            p_rows: rows.slice(i, i + FILE_CHUNK) as unknown as Json,
        });
        if (error) {
            if (isSupersededError(error)) {
                throw new SupersededError(`Analysis ${analysis.id} was taken over by a newer run`);
            }
            throw new Error(`Storing files failed: ${error.message}`);
        }
    }

    // Ends are matched to stored files by path in the database, which refuses
    // the whole chunk if any edge doesn't match.
    const edges = result.edges.map((e) => ({
        source: e.source,
        target: e.target,
        kind: e.kind,
        specifier: e.specifier,
        type_only: e.typeOnly,
        line: e.line,
    }));

    for (let i = 0; i < edges.length; i += EDGE_CHUNK) {
        const { error } = await db.rpc('insert_edges', {
            p_analysis_id: analysis.id,
            p_claimed_started_at: analysis.claimedStartedAt,
            p_edges: edges.slice(i, i + EDGE_CHUNK),
        });
        if (error) {
            if (isSupersededError(error)) {
                throw new SupersededError(`Analysis ${analysis.id} was taken over by a newer run`);
            }
            throw new Error(`Storing edges failed: ${error.message}`);
        }
    }

    const roles = result.files
        .filter((f): f is typeof f & { role: NonNullable<typeof f.role> } => f.role !== null)
        .map((f) => ({ path: f.path, role: f.role }));

    for (let i = 0; i < roles.length; i += ROLE_CHUNK) {
        const { error } = await db.rpc('insert_file_roles', {
            p_analysis_id: analysis.id,
            p_claimed_started_at: analysis.claimedStartedAt,
            p_roles: roles.slice(i, i + ROLE_CHUNK),
        });
        if (error) {
            if (isSupersededError(error)) {
                throw new SupersededError(`Analysis ${analysis.id} was taken over by a newer run`);
            }
            throw new Error(`Storing file roles failed: ${error.message}`);
        }
    }

    // Deduplicate on the database unique key (file, method, pattern) before chunking.
    const uniqueRoutes = new Map<
        string,
        { file: string; method: string; pattern: string; line: number }
    >();
    for (const r of result.routes) {
        const key = `${r.file}\0${r.method}\0${r.pattern}`;
        const existing = uniqueRoutes.get(key);
        if (!existing) {
            uniqueRoutes.set(key, {
                file: r.file,
                method: r.method,
                pattern: r.pattern,
                line: r.line,
            });
        } else if (r.line < existing.line) {
            existing.line = r.line;
        }
    }
    const routes = [...uniqueRoutes.values()];

    for (let i = 0; i < routes.length; i += ROUTE_CHUNK) {
        const { error } = await db.rpc('insert_routes', {
            p_analysis_id: analysis.id,
            p_claimed_started_at: analysis.claimedStartedAt,
            p_routes: routes.slice(i, i + ROUTE_CHUNK),
        });
        if (error) {
            if (isSupersededError(error)) {
                throw new SupersededError(`Analysis ${analysis.id} was taken over by a newer run`);
            }
            throw new Error(`Storing routes failed: ${error.message}`);
        }
    }
}

export function storedCoverage(coverage: Coverage): Json {
    const { found, parsed, skipped, excludedDirectories } = coverage.files;
    const stored: StoredCoverage = {
        ...coverage,
        files: { found, parsed, skipped, excludedDirectories },
    };
    return stored;
}
