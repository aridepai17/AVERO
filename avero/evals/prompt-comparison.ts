import './env.ts';
import { Client } from 'langsmith';
import { evaluate } from 'langsmith/evaluation';
import { ai, MODELS } from '../lib/ai/client.ts';
import { EXPLAIN_FILE_SYSTEM, explainFileMessage, type FileInput } from '../lib/ai/prompts.ts';
import { loadFileInput } from '../lib/analysis/context.ts';
import { readAll } from '../lib/analysis/load.ts';
import { fetchFileAt, parseRepositoryUrl } from '../lib/pipeline/github.ts';
import { createAdminSupabase } from '../lib/supabase/admin.ts';
import { assertEvalEnv, requireEnv } from './env.ts';
import { allowedPathsFromInput, checkExplanationPaths } from './invented-paths.ts';
import { RETIRED_EXPLAIN_FILE_SYSTEM, retiredExplainFileMessage } from './retired-prompts.ts';

assertEvalEnv({ requireLangSmith: true });

type EvalExampleInput = {
    input: FileInput;
    source: string;
};

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function retryDelayMs(error: unknown, attempt: number): number | null {
    if (!error || typeof error !== 'object') return null;
    const status = Reflect.get(error, 'status');
    if (status !== 429) return null;
    const message = String(Reflect.get(error, 'message') ?? '');
    const match = message.match(/try again in ([0-9.]+)s/i);
    if (match) {
        return Math.ceil(Number(match[1]) * 1000) + 1000;
    }
    return Math.min(30_000, 4000 * attempt);
}

async function withRateLimitRetry<T>(fn: () => Promise<T>, maxRetries = 6): Promise<T> {
    for (let attempt = 1; ; attempt++) {
        try {
            return await fn();
        } catch (error) {
            const delay = retryDelayMs(error, attempt);
            if (delay === null || attempt > maxRetries) throw error;
            console.log(
                `  Groq TPM limit hit; waiting ${(delay / 1000).toFixed(1)}s before retry ${attempt}/${maxRetries}...`,
            );
            await sleep(delay);
        }
    }
}

async function buildExamples(analysisId: string, limit: number): Promise<EvalExampleInput[]> {
    const db = createAdminSupabase();
    const { data: analysis, error } = await db
        .from('analyses')
        .select('id, commit_sha, project:projects(repo_owner, repo_name)')
        .eq('id', analysisId)
        .maybeSingle();
    if (error || !analysis?.commit_sha || !analysis.project) {
        throw new Error(`Analysis ${analysisId} not found or incomplete`);
    }
    const repo = parseRepositoryUrl(`${analysis.project.repo_owner}/${analysis.project.repo_name}`);

    const files = await readAll<{ path: string }>((from, to) =>
        db
            .from('files')
            .select('path')
            .eq('analysis_id', analysis.id)
            .is('skip_reason', null)
            .order('path')
            .range(from, to),
    );

    const examples: EvalExampleInput[] = [];
    for (const f of files.slice(0, limit)) {
        const loaded = await loadFileInput(db, analysis.id, f.path);
        if (!loaded) continue;
        const bytes = await fetchFileAt(repo, analysis.commit_sha, f.path);
        if (!bytes) continue;
        examples.push({
            input: loaded.input,
            source: bytes.toString('utf8').slice(0, 12_000),
        });
    }
    return examples;
}

async function completePrompt(system: string, user: string): Promise<string> {
    return withRateLimitRetry(async () => {
        const res = await ai().chat.completions.create({
            model: MODELS.explain,
            messages: [
                { role: 'system', content: system },
                { role: 'user', content: user },
            ],
            reasoning_effort: 'low',
        });
        return res.choices[0]?.message.content?.trim() ?? '';
    });
}

// Note: specificity/usefulness uses a model judge because "is this specific
// enough to be useful" has no exact ground truth; treat it as a subjective
// model-graded score rather than a deterministic fact.
async function specificityJudge(
    input: FileInput,
    body: string,
): Promise<{ score: number; comment: string }> {
    if (!body) {
        return { score: 0, comment: '[LLM judge - subjective] Empty explanation' };
    }
    return withRateLimitRetry(async () => {
        const judgeRes = await ai().chat.completions.create({
            model: MODELS.classify,
            messages: [
                {
                    role: 'system',
                    content:
                        'Score from 0.0 to 1.0 (one decimal) how specific and useful this file explanation is for a developer onboarding to the repository, given its actual imports, importers, and exports. Return JSON only: {"score": number, "reason": string}.',
                },
                {
                    role: 'user',
                    content: JSON.stringify({
                        file: input.path,
                        exports: input.exports,
                        imports: input.imports.map((n) => n.path),
                        importedBy: input.importedBy.map((n) => n.path),
                        explanation: body,
                    }),
                },
            ],
            reasoning_effort: 'low',
            response_format: { type: 'json_object' },
        });
        const raw = judgeRes.choices[0]?.message.content ?? '{}';
        const parsed: unknown = JSON.parse(raw);
        const scoreVal =
            typeof parsed === 'object' && parsed !== null ? Reflect.get(parsed, 'score') : 0;
        const reasonVal =
            typeof parsed === 'object' && parsed !== null ? Reflect.get(parsed, 'reason') : '';
        const score =
            typeof scoreVal === 'number' && Number.isFinite(scoreVal)
                ? Math.max(0, Math.min(1, scoreVal))
                : 0;
        return {
            score,
            comment: `[LLM judge - subjective] ${typeof reasonVal === 'string' ? reasonVal : ''}`,
        };
    });
}

async function fetchSessionFeedbackAverages(
    ls: Client,
    sessionId: string,
): Promise<Record<string, number>> {
    const runs: { id?: string }[] = [];
    for await (const run of ls.runs.query({ project_ids: [sessionId] })) {
        runs.push(run);
    }
    const runIds = runs.map((r) => r.id).filter((id): id is string => Boolean(id));
    const byKey = new Map<string, number[]>();
    if (runIds.length > 0) {
        for await (const fb of ls.listFeedback({ runIds })) {
            if (typeof fb.score === 'number' && Number.isFinite(fb.score)) {
                const list = byKey.get(fb.key) ?? [];
                list.push(fb.score);
                byKey.set(fb.key, list);
            }
        }
    }
    const avgs: Record<string, number> = {};
    for (const [key, vals] of byKey.entries()) {
        avgs[key] = vals.length > 0 ? vals.reduce((a, b) => a + b, 0) / vals.length : 0;
    }
    return avgs;
}

async function main(): Promise<void> {
    const args = process.argv.slice(2);
    const analysisIdx = args.indexOf('--analysis');
    const analysisId = analysisIdx !== -1 ? args[analysisIdx + 1] : undefined;
    if (!analysisId) {
        throw new Error(
            'usage: node evals/prompt-comparison.ts --analysis <analysis-id> [--limit 6]',
        );
    }
    const limitIdx = args.indexOf('--limit');
    const limit = limitIdx !== -1 ? Number(args[limitIdx + 1] ?? '6') : 6;
    const count = Number.isFinite(limit) && limit > 0 ? limit : 6;

    const apiKey = requireEnv('LANGSMITH_API_KEY');
    const ls = new Client({ apiKey });
    const datasetName = `avero-explain-file-${analysisId.slice(0, 8)}-n${count}`;

    let hasDataset = false;
    try {
        await ls.readDataset({ datasetName });
        hasDataset = true;
    } catch {
        hasDataset = false;
    }

    if (!hasDataset) {
        const items = await buildExamples(analysisId, count);
        const dataset = await ls.createDataset(datasetName, {
            description: `Phase 11 prompt comparison dataset for analysis ${analysisId}`,
        });
        await ls.createExamples(
            items.map((item) => ({
                dataset_id: dataset.id,
                inputs: { fileInput: item.input, source: item.source },
            })),
        );
    }

    const inventedPathEvaluator = (
        run: { outputs?: Record<string, unknown> },
        example?: { inputs?: Record<string, unknown> },
    ) => {
        const body = typeof run.outputs?.body === 'string' ? run.outputs.body : '';
        const fileInput = example?.inputs?.fileInput;
        const res = checkExplanationPaths(body, allowedPathsFromInput(fileInput));
        return { key: 'invented_paths', score: res.score };
    };

    const usefulnessJudgeEvaluator = async (
        run: { outputs?: Record<string, unknown> },
        example?: { inputs?: Record<string, unknown> },
    ) => {
        const body = typeof run.outputs?.body === 'string' ? run.outputs.body : '';
        const fileInput = example?.inputs?.fileInput as FileInput | undefined;
        if (!fileInput) return { key: 'usefulness_llm_judge', score: 0 };
        const judged = await specificityJudge(fileInput, body);
        return {
            key: 'usefulness_llm_judge',
            score: judged.score,
            comment: judged.comment,
        };
    };

    const retiredResult = await evaluate(
        async (inputs: Record<string, unknown>) => {
            const fileInput = inputs.fileInput as FileInput;
            const source = typeof inputs.source === 'string' ? inputs.source : '';
            const body = await completePrompt(
                RETIRED_EXPLAIN_FILE_SYSTEM,
                retiredExplainFileMessage(fileInput, source),
            );
            return { body };
        },
        {
            data: datasetName,
            experimentPrefix: 'retired-explain-file',
            evaluators: [inventedPathEvaluator, usefulnessJudgeEvaluator],
            maxConcurrency: 1,
        },
    );

    const currentResult = await evaluate(
        async (inputs: Record<string, unknown>) => {
            const fileInput = inputs.fileInput as FileInput;
            const source = typeof inputs.source === 'string' ? inputs.source : '';
            const body = await completePrompt(
                EXPLAIN_FILE_SYSTEM,
                explainFileMessage(fileInput, source),
            );
            return { body };
        },
        {
            data: datasetName,
            experimentPrefix: 'current-explain-file',
            evaluators: [inventedPathEvaluator, usefulnessJudgeEvaluator],
            maxConcurrency: 1,
        },
    );

    for await (const _ of retiredResult) {
        // drain experiment iterator
    }
    for await (const _ of currentResult) {
        // drain experiment iterator
    }

    const retiredSessionId = retiredResult.experimentName
        ? (await ls.readProject({ projectName: retiredResult.experimentName })).id
        : undefined;
    const currentSessionId = currentResult.experimentName
        ? (await ls.readProject({ projectName: currentResult.experimentName })).id
        : undefined;

    const retiredAvgs = retiredSessionId
        ? await fetchSessionFeedbackAverages(ls, retiredSessionId)
        : {};
    const currentAvgs = currentSessionId
        ? await fetchSessionFeedbackAverages(ls, currentSessionId)
        : {};

    const retiredGrounded = retiredAvgs.invented_paths ?? 0;
    const currentGrounded = currentAvgs.invented_paths ?? 0;
    const retiredJudge = retiredAvgs.usefulness_llm_judge ?? 0;
    const currentJudge = currentAvgs.usefulness_llm_judge ?? 0;

    console.log('\nSide-by-side comparison (LLM judge score is subjective):');
    console.log(
        `  invented_paths (deterministic): retired=${retiredGrounded.toFixed(3)} | current=${currentGrounded.toFixed(3)} | delta=${currentGrounded - retiredGrounded >= 0 ? '+' : ''}${(currentGrounded - retiredGrounded).toFixed(3)}`,
    );
    console.log(
        `  usefulness_llm_judge (model):   retired=${retiredJudge.toFixed(3)} | current=${currentJudge.toFixed(3)} | delta=${currentJudge - retiredJudge >= 0 ? '+' : ''}${(currentJudge - retiredJudge).toFixed(3)}`,
    );
}

await main();
