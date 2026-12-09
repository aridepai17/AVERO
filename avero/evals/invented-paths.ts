import { realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import './env.ts';
import { Client } from 'langsmith';
import { assertEvalEnv, requireEnv } from './env.ts';

const SEGMENT_CORE =
    '(?:\\[{1,2}(?:\\.\\.\\.)?[A-Za-z0-9_.-]+\\]{1,2}|\\.?[A-Za-z0-9_-])(?:\\[{1,2}(?:\\.\\.\\.)?[A-Za-z0-9_.-]+\\]{1,2}|[A-Za-z0-9_.-])*';
const DIR_SEGMENT = `(?:\\([A-Za-z0-9_.-]+\\)|${SEGMENT_CORE})`;
const FILE_EXT =
    '(?:ts|tsx|js|jsx|mjs|cjs|mts|cts|py|go|rs|java|kt|rb|php|cs|cpp|c|h|hpp|swift|sql|json|yaml|yml|toml|md|css|scss|html)';
const FILE_SEGMENT = `${SEGMENT_CORE}\\.${FILE_EXT}`;

// Matches root files (e.g. missing.ts, .eslintrc.js) and nested/Next.js paths
// (e.g. app/(workspace)/analyses/[id]/actions.ts, pages/[slug].tsx), allowing
// trailing sentence punctuation while avoiding partial trailing path matches.
const FILE_PATH_PATTERN = new RegExp(
    `(?<![A-Za-z0-9_./\\[\\]-])((?:${DIR_SEGMENT}\\/)*${FILE_SEGMENT})(?![A-Za-z0-9_/-]|\\.[A-Za-z0-9_-])`,
    'g',
);

const KNOWN_JS_FRAMEWORKS = new Set([
    'alpine.js',
    'angular.js',
    'babylon.js',
    'backbone.js',
    'bun.js',
    'chart.js',
    'd3.js',
    'day.js',
    'deno.js',
    'electron.js',
    'ember.js',
    'express.js',
    'fabric.js',
    'gatsby.js',
    'handlebars.js',
    'highlight.js',
    'impress.js',
    'lodash.js',
    'moment.js',
    'mustache.js',
    'nest.js',
    'next.js',
    'node.js',
    'nuxt.js',
    'p5.js',
    'pdf.js',
    'pixi.js',
    'prism.js',
    'react.js',
    'remix.js',
    'require.js',
    'reveal.js',
    'solid.js',
    'svelte.js',
    'system.js',
    'three.js',
    'tone.js',
    'underscore.js',
    'vue.js',
]);

function isFrameworkName(candidate: string): boolean {
    return !candidate.includes('/') && KNOWN_JS_FRAMEWORKS.has(candidate.toLowerCase());
}

export type GroundedPathResult = {
    mentioned: string[];
    invented: string[];
    score: number;
};

export function extractMentionedPaths(text: string): string[] {
    const found = new Set<string>();
    for (const match of text.matchAll(FILE_PATH_PATTERN)) {
        const candidate = match[1];
        if (candidate && !isFrameworkName(candidate)) {
            found.add(candidate);
        }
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
                    for (const prop of ['path', 'from', 'to']) {
                        const p = Reflect.get(item, prop);
                        if (typeof p === 'string') allowed.add(p);
                    }
                }
            }
        }
    };

    collect(record.path);
    collect(record.folderPath);
    collect(record.imports);
    collect(record.importedBy);
    collect(record.incoming);
    collect(record.outgoing);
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
    assertEvalEnv({ requireLangSmith: true });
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
        folderPath: 'app/(workspace)/analyses/[id]',
        imports: [{ path: 'lib/ai/client.ts' }, { path: 'lib/ai/prompts.ts' }],
        importedBy: [{ path: 'lib/pipeline/analyze.ts' }],
        incoming: [
            { from: 'app/(workspace)/analyses/[id]/actions.ts', to: 'lib/pipeline/analyze.ts' },
        ],
        outgoing: [{ from: 'lib/ai/tasks.ts', to: 'app/sign-in/[[...sign-in]]/page.tsx' }],
        files: ['root-helper.ts'],
    };

    const splicedExplanation =
        'Coordinates calls from lib/pipeline/analyze.ts and app/(workspace)/analyses/[id]/actions.ts, plus missing.ts and lib/ai/nonexistent-hallucinated-file.ts, using and/or and HTTP/1.1 notes.';
    const res = checkExplanationPaths(splicedExplanation, allowedPathsFromInput(sampleInputs));
    console.log('Spliced synthetic check:', res);
    if (
        res.score !== 0 ||
        !res.invented.includes('lib/ai/nonexistent-hallucinated-file.ts') ||
        !res.invented.includes('missing.ts') ||
        res.mentioned.includes('actions.ts')
    ) {
        throw new Error(
            'Expected spliced fake filenames and full Next.js path handling to match check',
        );
    }

    const sentenceEndExplanation =
        'This Next.js page uses lib/missing.ts, pages/[slug].tsx, and .eslintrc.js. Also see (lib/missing-paren.ts) and root-missing.ts.';
    const sentenceEndRes = checkExplanationPaths(
        sentenceEndExplanation,
        allowedPathsFromInput(sampleInputs),
    );
    console.log('Sentence-ending, bracketed & dotfile check:', sentenceEndRes);
    if (
        sentenceEndRes.score !== 0 ||
        !sentenceEndRes.invented.includes('lib/missing.ts') ||
        !sentenceEndRes.invented.includes('pages/[slug].tsx') ||
        !sentenceEndRes.invented.includes('.eslintrc.js') ||
        !sentenceEndRes.invented.includes('lib/missing-paren.ts') ||
        !sentenceEndRes.invented.includes('root-missing.ts')
    ) {
        throw new Error(
            'Expected sentence-ending, bracketed, and dotfile invented paths to be caught',
        );
    }

    const validExplanation =
        'This is a Next.js page running on Node.js with React.js; uses root-helper.ts, app/(workspace)/analyses/[id]/actions.ts, and app/sign-in/[[...sign-in]]/page.tsx.';
    const validRes = checkExplanationPaths(validExplanation, allowedPathsFromInput(sampleInputs));
    console.log('Valid root, framework & Next.js path check:', validRes);
    if (
        validRes.score !== 1 ||
        validRes.mentioned.includes('Next.js') ||
        validRes.mentioned.includes('Node.js') ||
        validRes.mentioned.includes('React.js') ||
        !validRes.mentioned.includes('root-helper.ts') ||
        !validRes.mentioned.includes('app/(workspace)/analyses/[id]/actions.ts') ||
        !validRes.mentioned.includes('app/sign-in/[[...sign-in]]/page.tsx')
    ) {
        throw new Error(
            'Expected framework names to be ignored and valid root/Next.js paths to pass with score 1',
        );
    }

    console.log(
        'PASS: Bracketed filenames, dotfiles, framework names, and Next.js paths verified.',
    );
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
