import { tool } from '@langchain/core/tools';
import type { LangGraphRunnableConfig } from '@langchain/langgraph';
import { z } from 'zod';

const AVERO_TOOL_BASE_URL = (process.env.AVERO_TOOL_BASE_URL ?? 'http://localhost:3000').replace(
    /\/$/,
    '',
);

const RAIL_KEYS = [
    'page-route',
    'api-endpoint',
    'server-action',
    'router',
    'controller',
    'resolver',
    'gateway',
    'layout',
    'route-ui',
    'service',
    'module',
    'entity',
    'model',
    'dto',
    'repository',
    'component',
    'hook',
    'util',
    'theme-override',
    'middleware',
    'guard',
    'interceptor',
    'pipe',
    'filter',
    'metadata',
    'instrumentation',
    'config',
    'test',
    'unclassified',
] as const;

async function callGraphTool(
    config: LangGraphRunnableConfig,
    name: string,
    body: Record<string, unknown>,
): Promise<string> {
    const token = config.configurable?.tool_token;
    if (typeof token !== 'string' || token.length === 0) {
        throw new Error('Missing scoped analysis credential in runtime config');
    }

    const res = await fetch(`${AVERO_TOOL_BASE_URL}/api/tools/${name}`, {
        method: 'POST',
        headers: {
            'content-type': 'application/json',
            authorization: `Bearer ${token}`,
        },
        body: JSON.stringify(body),
    });

    const text = await res.text();
    if (!res.ok) {
        throw new Error(`Lookup failed (${res.status}): ${text}`);
    }
    return text;
}

export const getAnalysisSummary = tool(
    async (_input, config) => callGraphTool(config, 'summary', {}),
    {
        name: 'get_analysis_summary',
        description:
            'Get the whole-repository analysis summary: detected frameworks and projects, total parsed and skipped files, resolved and unresolved import counts, route count, most-depended-on files, unimported entry files, structural insights (cycles, long files, unusually heavily imported files), and file counts by role.',
        schema: z.object({}),
    },
);

export const searchFiles = tool(
    async (input, config) => callGraphTool(config, 'search-files', input),
    {
        name: 'search_files',
        description:
            'Search files in this repository by a case-insensitive substring of their path. Returns matching file paths, folders, line counts, fan-in/fan-out, convention role, model-assigned role (if any), and named exports.',
        schema: z.object({
            query: z
                .string()
                .min(1)
                .describe('Substring of a repository-relative file path to match.'),
            includeSkipped: z
                .boolean()
                .optional()
                .describe('Whether to also include files skipped during parsing (default false).'),
        }),
    },
);

export const listFilesByRole = tool(
    async (input, config) => callGraphTool(config, 'files-by-role', input),
    {
        name: 'list_files_by_role',
        description:
            'List every parsed file assigned a specific architectural role (or "unclassified"), noting whether each role was established by framework convention or inferred by a model.',
        schema: z.object({
            role: z
                .enum(RAIL_KEYS)
                .describe(
                    'The role identifier to list (e.g. "api-endpoint", "service", "middleware", "unclassified").',
                ),
        }),
    },
);

export const getFileNeighbours = tool(
    async (input, config) => callGraphTool(config, 'neighbours', input),
    {
        name: 'get_file_neighbours',
        description:
            'Get the direct imports (outgoing edges) and direct importers (incoming edges) of one exact file path, including edge kinds and whether edges are type-only.',
        schema: z.object({
            path: z.string().min(1).describe('Exact repository-relative path of the file.'),
        }),
    },
);

export const walkDependencies = tool(
    async (input, config) => callGraphTool(config, 'walk', input),
    {
        name: 'walk_dependencies',
        description:
            'Run a bounded breadth-first walk from one exact file path: use direction "dependents" for blast radius (what imports this file directly or transitively) or "dependencies" for dependency chain (what this file imports directly or transitively).',
        schema: z.object({
            path: z.string().min(1).describe('Exact repository-relative starting file path.'),
            direction: z
                .enum(['dependents', 'dependencies'])
                .describe(
                    '"dependents" walks incoming edges (blast radius); "dependencies" walks outgoing edges (dependency chain).',
                ),
            depth: z
                .number()
                .int()
                .min(1)
                .max(6)
                .optional()
                .describe(
                    'Maximum hop depth to list (default 2). Files further away are still counted in "beyond".',
                ),
        }),
    },
);

export const getRoutes = tool(async (input, config) => callGraphTool(config, 'routes', input), {
    name: 'get_routes',
    description:
        'Get the recovered HTTP/page route table (HTTP method, URL pattern, handler file path, line number) along with omitted or withheld route coverage.',
    schema: z.object({
        pathPrefix: z
            .string()
            .optional()
            .describe('Optional URL pattern prefix filter, e.g. "/api".'),
        method: z
            .string()
            .optional()
            .describe('Optional HTTP method filter, e.g. "GET" or "POST".'),
    }),
});

export const GRAPH_TOOLS = [
    getAnalysisSummary,
    searchFiles,
    listFilesByRole,
    getFileNeighbours,
    walkDependencies,
    getRoutes,
];
