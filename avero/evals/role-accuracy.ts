import './env.ts';
import { loadFileInput } from '../lib/analysis/context.ts';
import { readAll } from '../lib/analysis/load.ts';
import { classifyFile, type Cache } from '../lib/ai/tasks.ts';
import { fetchFileAt, parseRepositoryUrl } from '../lib/pipeline/github.ts';
import { isModelRole, MODEL_ROLES, type ModelRole } from '../lib/roles.ts';
import { createAdminSupabase } from '../lib/supabase/admin.ts';
import { assertEvalEnv } from './env.ts';

assertEvalEnv();

const MIN_DATASET_SIZE = 30;

type CandidateRow = {
    analysis_id: string;
    path: string;
    file_roles: { role: string; source: string }[] | { role: string; source: string } | null;
};

function extractConventionModelRole(row: CandidateRow): ModelRole | null {
    const roleEntry = Array.isArray(row.file_roles) ? row.file_roles[0] : row.file_roles;
    if (!roleEntry || roleEntry.source !== 'convention') return null;
    if (!isModelRole(roleEntry.role)) return null;
    return roleEntry.role;
}

async function main(): Promise<void> {
    const args = process.argv.slice(2);
    const allowSmall = args.includes('--allow-small');
    const limitArgIdx = args.indexOf('--limit');
    const maxSamples = limitArgIdx !== -1 ? Number(args[limitArgIdx + 1]) : undefined;

    const db = createAdminSupabase();
    console.log('Querying convention-labelled files in MODEL_ROLES...');

    const rows = await readAll<CandidateRow>((from, to) =>
        db
            .from('files')
            .select('analysis_id, path, file_roles!inner(role, source)')
            .is('skip_reason', null)
            .in('file_roles.role', [...MODEL_ROLES])
            .eq('file_roles.source', 'convention')
            .order('id')
            .range(from, to),
    );

    const eligible: { analysisId: string; path: string; expectedRole: ModelRole }[] = [];
    for (const r of rows) {
        const expectedRole = extractConventionModelRole(r);
        if (expectedRole) {
            eligible.push({ analysisId: r.analysis_id, path: r.path, expectedRole });
        }
    }

    const sample =
        typeof maxSamples === 'number' && Number.isFinite(maxSamples) && maxSamples > 0
            ? eligible.slice(0, maxSamples)
            : eligible;

    console.log(`Found ${eligible.length} eligible files; evaluating ${sample.length}.`);

    if (sample.length < MIN_DATASET_SIZE && !allowSmall) {
        throw new Error(
            `Role accuracy dataset has ${sample.length} eligible files (convention role in [${MODEL_ROLES.join(', ')}]); need at least ${MIN_DATASET_SIZE} (or pass --allow-small for a smoke run).`,
        );
    }

    const bypassCache: Cache = {
        async read() {
            return null;
        },
        async write() {
            // no-op in eval
        },
    };

    const analysisMetaCache = new Map<
        string,
        { commitSha: string; repo: { owner: string; name: string } }
    >();

    let correct = 0;
    let evaluated = 0;

    for (let i = 0; i < sample.length; i++) {
        const item = sample[i];
        console.log(`[${i + 1}/${sample.length}] ${item.path} (expected: ${item.expectedRole})`);

        let meta = analysisMetaCache.get(item.analysisId);
        if (!meta) {
            const { data: analysis, error } = await db
                .from('analyses')
                .select('commit_sha, project:projects(repo_owner, repo_name)')
                .eq('id', item.analysisId)
                .maybeSingle();
            if (error || !analysis?.commit_sha || !analysis.project) {
                console.log(`  Skipping ${item.path}: missing analysis or commit_sha`);
                continue;
            }
            const parsedRepo = parseRepositoryUrl(
                `${analysis.project.repo_owner}/${analysis.project.repo_name}`,
            );
            meta = { commitSha: analysis.commit_sha, repo: parsedRepo };
            analysisMetaCache.set(item.analysisId, meta);
        }

        const loaded = await loadFileInput(db, item.analysisId, item.path);
        if (!loaded) {
            console.log(`  Skipping ${item.path}: loadFileInput returned null`);
            continue;
        }

        const hiddenInput = {
            ...loaded.classify,
            imports: loaded.classify.imports.map((n) => ({ ...n })),
            importedBy: loaded.classify.importedBy.map((n) => ({ ...n })),
        };

        const { role: predicted } = await classifyFile(hiddenInput, {
            cache: bypassCache,
            source: async () => {
                const bytes = await fetchFileAt(meta.repo, meta.commitSha, item.path);
                if (!bytes) throw new Error(`Missing source for ${item.path} at ${meta.commitSha}`);
                return bytes.toString('utf8');
            },
        });

        evaluated += 1;
        if (predicted === item.expectedRole) {
            correct += 1;
        } else {
            console.log(
                `  Mismatch ${item.path}: expected=${item.expectedRole} predicted=${predicted ?? 'none'}`,
            );
        }
    }

    const accuracy = evaluated > 0 ? (correct / evaluated) * 100 : 0;
    console.log(`\nRole accuracy: ${correct}/${evaluated} (${accuracy.toFixed(1)}%)`);

    if (evaluated < MIN_DATASET_SIZE && !allowSmall) {
        throw new Error(
            `Only ${evaluated} files were evaluated; need at least ${MIN_DATASET_SIZE} (or pass --allow-small for a smoke run).`,
        );
    }
}

await main();
