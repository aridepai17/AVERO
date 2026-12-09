import { realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import './env.ts';
import { Client } from 'langsmith';
import { assertEvalEnv, requireEnv } from './env.ts';

assertEvalEnv({ requireLangSmith: true });

// Matches repo-relative paths like src/app/page.tsx or lib/ai/prompts.ts,
// requiring at least one '/' and a code-like file extension so prose words
// with slashes (e.g. "and/or", "HTTP/1.1") are not flagged.
const FILE_PATH_PATTERN =
    /\b([A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)+\.(?:ts|tsx|js|jsx|mjs|cjs|mts|cts|py|go|rs|java|kt|rb|php|cs|cpp|c|h|hpp|swift|sql|json|yaml|yml|toml|md|css|scss|html))\b/g;

export type GroundedPathResult = {
    mentioned: string[];
    invented: string[];
    score: number;
};

export function extractMentionedPaths(text: string): string[] {
    const found = new Set<string>();
    for (const match of text.matchAll(FILE_PATH_PATTERN)) {
        if (match[1]) found.add(match[1]);
    }
    return [...found];
}

export function checkExplanationPaths(
    explanation: string,
    allowedPaths: Iterable<string>,
): GroundedPathResult {
    const allowed = new Set(allowedPaths);
    const mentioned = extractMentionedPaths(explanation);
    const invented = mentioned.filter((p) => !allowed.has(p));
    return {
        mentioned,
        invented,
        score: invented.length === 0 ? 1 : 0,
    };
}

export function allowedPathsFromInput(inputs: unknown): Set<string> {
    const allowed = new Set<string>();
    if (!inputs || typeof inputs !== 'object') return allowed;

    const record = inputs as Record<string, unknown>;
    const collect = (val: unknown): void => {
        if (typeof val === 'string') {
            allowed.add(val);
            return;
        }
        if (Array.isArray(val)) {
            for (const item of val) {
                if (typeof item === 'string') {
                    allowed.add(item);
                } else if (item && typeof item === 'object') {
                    const p = Reflect.get(item, 'path');
                    if (typeof p === 'string') allowed.add(p);
                }
            }
        }
    };

    collect(record.path);
    collect(record.folderPath);
    collect(record.imports);
    collect(record.importedBy);
    collect(record.files);
    collect(record.children);
    return allowed;
}

function extractExplanationText(outputs: unknown): string {
    if (typeof outputs === 'string') return outputs;
    if (!outputs || typeof outputs !== 'object') return '';
    const record = outputs as Record<string, unknown>;
    for (const key of ['explanation', 'body', 'output', 'text']) {
        const val = record[key];
        if (typeof val === 'string') return val;
    }
    return JSON.stringify(outputs);
}

function runProjectId(run: unknown): string | undefined {
    if (!run || typeof run !== 'object') return undefined;
    const projectId = Reflect.get(run, 'project_id');
    if (typeof projectId === 'string') return projectId;
    const sessionId = Reflect.get(run, 'session_id');
    if (typeof sessionId === 'string') return sessionId;
    return undefined;
}

function runSessionId(run: unknown): string | undefined {
    if (!run || typeof run !== 'object') return undefined;
    const sessionId = Reflect.get(run, 'session_id');
    if (typeof sessionId === 'string') return sessionId;
    const projectId = Reflect.get(run, 'project_id');
    if (typeof projectId === 'string') return projectId;
    return undefined;
}

async function runLiveEvaluator(limit: number, postFeedback: boolean): Promise<void> {
    const apiKey = requireEnv('LANGSMITH_API_KEY');
    const projectName = process.env.LANGSMITH_PROJECT || 'avero';
    const ls = new Client({ apiKey });

    const project = await ls.readProject({ projectName });

    type QueriedRun =
        Awaited<ReturnType<Client['runs']['query']>> extends AsyncIterable<infer T> ? T : never;
    const runs: QueriedRun[] = [];
    for await (const run of ls.runs.query({
        project_ids: [project.id],
        is_root: true,
    })) {
        if (runs.length >= limit) break;
        runs.push(run);
    }

    const targetRuns = runs.filter((r) => r.name === 'explain-file' || r.name === 'explain-folder');
    if (targetRuns.length === 0) {
        console.log(
            `No recent explain-file or explain-folder runs found in project "${projectName}".`,
        );
        return;
    }

    let passed = 0;
    for (const run of targetRuns) {
        if (!run.id) continue;
        const allowed = allowedPathsFromInput(run.inputs);
        const body = extractExplanationText(run.outputs);
        const result = checkExplanationPaths(body, allowed);
        if (result.score === 1) passed += 1;

        console.log(
            `${result.score === 1 ? 'PASS' : 'FAIL'} [${run.name}] id=${run.id} checked=${result.mentioned.length}${result.invented.length ? ` invented=${result.invented.join(',')}` : ''}`,
        );

        if (postFeedback) {
            await ls.createFeedback(run.id, 'invented_paths', {
                score: result.score,
                sessionId: runSessionId(run) ?? runProjectId(run),
                comment:
                    result.invented.length === 0
                        ? `Grounded: ${result.mentioned.length} path(s) verified against prompt inputs`
                        : `Invented path(s): ${result.invented.join(', ')}`,
            });
        }
    }

    console.log(
        `\nInvented-path pass rate: ${passed}/${targetRuns.length} (${((passed / targetRuns.length) * 100).toFixed(1)}%)`,
    );
}

function runSpliceCheck(): void {
    const sampleInputs = {
        path: 'lib/ai/tasks.ts',
        imports: [{ path: 'lib/ai/client.ts' }, { path: 'lib/ai/prompts.ts' }],
        importedBy: [{ path: 'lib/pipeline/analyze.ts' }],
    };
    const splicedExplanation =
        'Coordinates calls from lib/pipeline/analyze.ts using helpers in lib/ai/prompts.ts and lib/ai/nonexistent-hallucinated-file.ts.';
    const res = checkExplanationPaths(splicedExplanation, allowedPathsFromInput(sampleInputs));
    console.log('Spliced synthetic check:', res);
    if (res.score !== 0 || !res.invented.includes('lib/ai/nonexistent-hallucinated-file.ts')) {
        throw new Error('Expected spliced fake filename to be caught with score 0');
    }
    console.log('PASS: Spliced fake filename caught (score=0).');
}

const isMainModule =
    process.argv[1] !== undefined &&
    realpathSync(resolve(process.argv[1])) === realpathSync(fileURLToPath(import.meta.url));

if (isMainModule) {
    const args = process.argv.slice(2);
    if (args.includes('--test-splice')) {
        runSpliceCheck();
    } else {
        const limitIdx = args.indexOf('--limit');
        const limit = limitIdx !== -1 ? Number(args[limitIdx + 1] ?? '20') : 20;
        const postFeedback = !args.includes('--no-feedback');
        await runLiveEvaluator(Number.isFinite(limit) && limit > 0 ? limit : 20, postFeedback);
    }
}
