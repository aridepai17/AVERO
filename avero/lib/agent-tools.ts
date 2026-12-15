import { createToolSupabase, type AgentTokenClaims } from './agent-token';
import { loadStoredAnalysis } from './analysis/load';
import { countByCategory } from './graph/categories';
import { neighboursOf, rankRepository } from './graph/detail';
import { findInsights, reachedByConvention } from './graph/insights';
import { adjacency, DEFAULT_DEPTH, reach, type Direction } from './graph/reach';
import { SCHEMA_VERSION, type ParseResult, type Route } from './parser/types';
import type { ModelRole } from './roles';

const MAX_LIST_RESULTS = 40;
const MIN_WALK_DEPTH = 1;
const MAX_WALK_DEPTH = 6;

export const TOOL_NAMES = [
    'summary',
    'search-files',
    'files-by-role',
    'neighbours',
    'walk',
    'routes',
] as const;

export type ToolName = (typeof TOOL_NAMES)[number];

export function isToolName(value: string): value is ToolName {
    return (TOOL_NAMES as readonly string[]).includes(value);
}

type LoadedScope = {
    repository: { owner: string; name: string };
    commitSha: string;
    result: ParseResult;
    modelRoles: Record<string, ModelRole>;
};

async function loadScopedAnalysis(token: string, claims: AgentTokenClaims): Promise<LoadedScope> {
    const db = createToolSupabase(token);
    const { data: analysis, error } = await db
        .from('analyses')
        .select(
            'id, status, commit_sha, schema_version, coverage, detected_projects, project:projects(repo_owner, repo_name)',
        )
        .eq('id', claims.analysisId)
        .maybeSingle();

    if (error) throw new Error(`Reading analysis failed: ${error.message}`);
    if (!analysis?.project) throw new Error('Analysis not found');
    if (analysis.status !== 'complete' || !analysis.commit_sha) {
        throw new Error('Analysis is not complete');
    }
    if (analysis.schema_version !== SCHEMA_VERSION) {
        throw new Error('Analysis schema version is outdated');
    }

    const repository = {
        owner: analysis.project.repo_owner,
        name: analysis.project.repo_name,
    };
    const { result, modelRoles } = await loadStoredAnalysis(db, {
        id: analysis.id,
        label: `${repository.owner}/${repository.name}`,
        coverage: analysis.coverage,
        projects: analysis.detected_projects,
    });

    return { repository, commitSha: analysis.commit_sha, result, modelRoles };
}

export async function executeAgentTool(
    tool: ToolName,
    input: Record<string, unknown>,
    token: string,
    claims: AgentTokenClaims,
): Promise<unknown> {
    const scope = await loadScopedAnalysis(token, claims);
    switch (tool) {
        case 'summary':
            return runSummary(scope);
        case 'search-files':
            return runSearchFiles(scope, input);
        case 'files-by-role':
            return runFilesByRole(scope, input);
        case 'neighbours':
            return runNeighbours(scope, input);
        case 'walk':
            return runWalk(scope, input);
        case 'routes':
            return runRoutes(scope, input);
    }
}

function runSummary({ repository, commitSha, result, modelRoles }: LoadedScope) {
    const ranked = rankRepository(result.files);
    const insights = findInsights(result.files, result.edges, result.projects);
    const byConvention = result.files.filter((f) =>
        reachedByConvention(f.path, result.projects),
    ).length;
    const totalImports = result.files.reduce((n, f) => n + f.fanOut, 0);

    const roleTallies = new Map<string, number>();
    for (const f of result.files) {
        const key = f.role ?? modelRoles[f.path] ?? 'unclassified';
        roleTallies.set(key, (roleTallies.get(key) ?? 0) + 1);
    }
    const roles = [...roleTallies.entries()]
        .map(([role, count]) => ({ role, count }))
        .sort((a, b) => b.count - a.count || a.role.localeCompare(b.role));

    return {
        repository: `${repository.owner}/${repository.name}`,
        commitSha: commitSha.slice(0, 7),
        projects: result.projects,
        counts: {
            parsedFiles: result.files.length,
            skippedFiles: result.coverage.files.skipped,
            resolvedImports: totalImports,
            unresolvedImports: result.coverage.imports.total.unresolved,
            routes: result.routes.length,
            reachedByConvention: byConvention,
            unidentifiedByConvention: result.files.length - byConvention,
        },
        roles,
        fileExtensions: countByCategory(result.files.map((f) => f.path)),
        mostDependedOn: {
            total: ranked.mostDependedOn.total,
            files: ranked.mostDependedOn.files.map((f) => ({
                path: f.path,
                fanIn: f.fanIn,
                conventionRole: f.role,
                modelRole: modelRoles[f.path] ?? null,
            })),
        },
        unimported: {
            total: ranked.unimported.total,
            files: ranked.unimported.files.map((f) => ({
                path: f.path,
                fanOut: f.fanOut,
                conventionRole: f.role,
                modelRole: modelRoles[f.path] ?? null,
            })),
        },
        insights: {
            unimportedNotReachedByConvention: {
                count: insights.unimported.length,
                files: insights.unimported.slice(0, 8).map((f) => f.path),
            },
            heavilyImported: {
                threshold: insights.heavilyImported.threshold,
                count: insights.heavilyImported.files.length,
                files: insights.heavilyImported.files.slice(0, 8).map((f) => ({
                    path: f.path,
                    fanIn: f.fanIn,
                })),
            },
            cycles: {
                count: insights.cycles.length,
                loops: insights.cycles.slice(0, 5),
            },
            longFiles: {
                count: insights.long.length,
                files: insights.long.slice(0, 8).map((f) => ({
                    path: f.path,
                    lines: f.lines,
                })),
            },
        },
    };
}

function runSearchFiles({ result, modelRoles }: LoadedScope, input: Record<string, unknown>) {
    const query = typeof input.query === 'string' ? input.query.trim().toLowerCase() : '';
    if (!query) throw new Error('query is required');

    if (
        input.includeSkipped !== undefined &&
        input.includeSkipped !== null &&
        typeof input.includeSkipped !== 'boolean'
    ) {
        throw new Error('includeSkipped must be a boolean');
    }
    const includeSkipped = input.includeSkipped === true;

    const matches = result.files
        .filter((f) => f.path.toLowerCase().includes(query))
        .map((f) => ({
            path: f.path,
            module: f.module,
            lines: f.lines,
            fanIn: f.fanIn,
            fanOut: f.fanOut,
            conventionRole: f.role,
            modelRole: modelRoles[f.path] ?? null,
            reachedBy: f.reachedBy,
            exports: f.exports.slice(0, 20),
        }));

    const skippedMatches = includeSkipped
        ? (result.coverage.files.skippedFiles ?? [])
              .filter((f) => f.path.toLowerCase().includes(query))
              .map((f) => ({
                  path: f.path,
                  reason: f.reason,
              }))
        : [];

    return {
        query,
        totalMatches: matches.length,
        skippedFilesInRepo: result.coverage.files.skipped,
        truncated: matches.length > MAX_LIST_RESULTS,
        matches: matches.slice(0, MAX_LIST_RESULTS),
        ...(includeSkipped
            ? {
                  totalSkippedMatches: skippedMatches.length,
                  skippedTruncated: skippedMatches.length > MAX_LIST_RESULTS,
                  skippedMatches: skippedMatches.slice(0, MAX_LIST_RESULTS),
              }
            : {}),
    };
}

function runFilesByRole({ result, modelRoles }: LoadedScope, input: Record<string, unknown>) {
    const role = typeof input.role === 'string' ? input.role.trim() : '';
    if (!role) throw new Error('role is required');

    const matches = result.files
        .filter((f) => (f.role ?? modelRoles[f.path] ?? 'unclassified') === role)
        .map((f) => ({
            path: f.path,
            module: f.module,
            lines: f.lines,
            fanIn: f.fanIn,
            fanOut: f.fanOut,
            roleSource: f.role
                ? ('convention' as const)
                : modelRoles[f.path]
                  ? ('model' as const)
                  : null,
            reachedBy: f.reachedBy,
            exports: f.exports.slice(0, 20),
        }));

    return {
        role,
        totalMatches: matches.length,
        truncated: matches.length > MAX_LIST_RESULTS,
        files: matches.slice(0, MAX_LIST_RESULTS),
    };
}

function runNeighbours({ result, modelRoles }: LoadedScope, input: Record<string, unknown>) {
    const path = typeof input.path === 'string' ? input.path.trim() : '';
    if (!path) throw new Error('path is required');

    const byPath = new Map(result.files.map((f) => [f.path, f]));
    const file = byPath.get(path);
    if (!file) {
        return {
            found: false,
            error: `File "${path}" is not a parsed file in this analysis.`,
        };
    }

    const { imports, importedBy } = neighboursOf(result.edges, path);
    const enrich = (n: (typeof imports)[number]) => {
        const target = byPath.get(n.path);
        return {
            path: n.path,
            kinds: n.kinds,
            typeOnly: n.typeOnly,
            conventionRole: target?.role ?? null,
            modelRole: modelRoles[n.path] ?? null,
            exports: (target?.exports ?? []).slice(0, 20),
        };
    };

    return {
        found: true,
        file: {
            path: file.path,
            module: file.module,
            lines: file.lines,
            fanIn: file.fanIn,
            fanOut: file.fanOut,
            conventionRole: file.role,
            modelRole: modelRoles[file.path] ?? null,
            reachedBy: file.reachedBy,
            exports: file.exports.slice(0, 20),
        },
        imports: imports.map(enrich),
        importedBy: importedBy.map(enrich),
    };
}

function runWalk({ result }: LoadedScope, input: Record<string, unknown>) {
    const path = typeof input.path === 'string' ? input.path.trim() : '';
    if (!path) throw new Error('path is required');

    const direction: Direction =
        input.direction === 'dependents' || input.direction === 'dependencies'
            ? input.direction
            : (() => {
                  throw new Error('direction must be "dependents" or "dependencies"');
              })();

    const depth =
        input.depth === undefined || input.depth === null
            ? DEFAULT_DEPTH
            : typeof input.depth === 'number' &&
                Number.isInteger(input.depth) &&
                input.depth >= MIN_WALK_DEPTH &&
                input.depth <= MAX_WALK_DEPTH
              ? input.depth
              : (() => {
                    throw new Error(
                        `depth must be an integer between ${MIN_WALK_DEPTH} and ${MAX_WALK_DEPTH}`,
                    );
                })();

    const exists = result.files.some((f) => f.path === path);
    if (!exists) {
        return {
            found: false,
            error: `File "${path}" is not a parsed file in this analysis.`,
        };
    }

    const walkResult = reach(adjacency(result.edges), path, direction, depth);
    return {
        found: true,
        start: path,
        direction,
        depth,
        steps: walkResult.steps.map((files, index) => ({
            step: index + 1,
            count: files.length,
            files,
        })),
        beyond: walkResult.beyond,
    };
}

function runRoutes({ result }: LoadedScope, input: Record<string, unknown>) {
    const pathPrefix = typeof input.pathPrefix === 'string' ? input.pathPrefix.trim() : '';
    const method = typeof input.method === 'string' ? input.method.trim().toUpperCase() : '';

    const filtered = result.routes.filter((r) => {
        const url = routePattern(r);
        if (pathPrefix && !url.startsWith(pathPrefix)) return false;
        if (method && r.method.toUpperCase() !== method) return false;
        return true;
    });

    return {
        totalRoutes: filtered.length,
        truncated: filtered.length > MAX_LIST_RESULTS,
        routes: filtered.slice(0, MAX_LIST_RESULTS),
        coverage: result.coverage.routes,
    };
}

function routePattern(route: Route): string {
    if ('pattern' in route && typeof route.pattern === 'string') return route.pattern;
    if ('path' in route && typeof route.path === 'string') return route.path;
    return '';
}
