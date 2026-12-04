import { stat } from 'node:fs/promises';
import path from 'node:path';
import { Project, ts } from 'ts-morph';
import { fallbackAdapter } from './adapters/fallback.ts';
import { extractExports, extractImports } from './extract.ts';
import { dedupeEdges, fanCounts } from './graph.ts';
import { createResolver } from './resolve.ts';
import {
    SCHEMA_VERSION,
    type Coverage,
    type Edge,
    type ImportStatus,
    type OmittedRoute,
    type ParseResult,
    type ParsedFile,
    type Route,
    type SkippedFile,
    type StatusCounts,
    type WithheldRoutes,
} from './types.ts';
import { fromProject, walkRepository, withinProject, type WalkResult } from './walk.ts';

export type Selection = { root: string; walk: WalkResult };

export async function parseRepository(directory: string): Promise<ParseResult> {
    return parseSelection(await selectFiles(directory));
}

// Selecting and parsing are separate calls so a caller can report which one
// it's in; together they are exactly parseRepository.
export async function selectFiles(directory: string): Promise<Selection> {
    const root = path.resolve(directory);
    const info = await stat(root).catch(() => null);
    if (!info?.isDirectory()) {
        throw new Error(`Not a directory: ${root}`);
    }
    return { root, walk: await walkRepository(root) };
}

export function parseSelection({ root, walk }: Selection): ParseResult {
    // Parsing only: no lib, no type resolution. Imports are resolved separately
    // so every outcome can be classified rather than left to the compiler.
    const project = new Project({
        skipAddingFilesFromTsConfig: true,
        skipFileDependencyResolution: true,
        compilerOptions: { allowJs: true, noLib: true, noResolve: true, types: [] },
    });
    const sourceFiles = walk.candidates.map((candidate) => ({
        candidate,
        sourceFile: project.createSourceFile(candidate.absolutePath, candidate.content, {
            overwrite: true,
        }),
    }));
    const program = project.getProgram();

    const skipped: SkippedFile[] = [...walk.skipped];
    const parsed: typeof sourceFiles = [];
    for (const entry of sourceFiles) {
        const [first, ...rest] = program.getSyntacticDiagnostics(entry.sourceFile);
        if (!first) {
            parsed.push(entry);
            continue;
        }
        // A file that doesn't parse cleanly would give a partial import list. Absent beats approximate.
        const message = ts.flattenDiagnosticMessageText(first.compilerObject.messageText, ' ');
        skipped.push({
            path: entry.candidate.path,
            reason: 'syntax-error',
            detail: `line ${first.getLineNumber() ?? '?'}: ${message}${rest.length ? ` (+${rest.length} more)` : ''}`,
        });
    }
    skipped.sort((a, b) => a.path.localeCompare(b.path));

    const resolver = createResolver({
        root,
        nodes: new Set(parsed.map((entry) => entry.candidate.path)),
        skipped: new Map(skipped.map((file) => [file.path, file])),
        excludedDirectories: walk.excludedDirectories,
        workspacePackages: walk.workspacePackages,
    });

    const coverage: Coverage['imports'] = {
        total: emptyCounts(),
        byKind: {
            import: emptyCounts(),
            're-export': emptyCounts(),
            'dynamic-import': emptyCounts(),
            require: emptyCounts(),
        },
        external: { package: 0, builtin: 0, 'outside-root': 0 },
        excluded: {},
        unresolvedByReason: {},
        unresolved: [],
    };
    const rawEdges: Edge[] = [];
    const exportsOf = new Map<string, string[]>();

    for (const { candidate, sourceFile } of parsed) {
        exportsOf.set(candidate.path, extractExports(sourceFile));
        for (const found of extractImports(sourceFile, candidate.path)) {
            const specifier = found.literal ? found.specifier : found.expression;
            const outcome: ImportStatus = found.literal
                ? resolver.resolve(
                      found.fromPath ? path.resolve(root, found.fromPath) : candidate.absolutePath,
                      found.specifier,
                      found.kind,
                      found.isRequire,
                  )
                : {
                      status: 'unresolved',
                      reason:
                          found.kind === 'require'
                              ? 'non-literal-require'
                              : 'non-literal-dynamic-import',
                      detail: found.detail ?? 'the path is computed at runtime',
                  };

            coverage.total.seen++;
            coverage.byKind[found.kind].seen++;
            coverage.total[outcome.status]++;
            coverage.byKind[found.kind][outcome.status]++;

            switch (outcome.status) {
                case 'internal':
                    rawEdges.push({
                        source: candidate.path,
                        target: outcome.target,
                        kind: found.kind,
                        typeOnly: found.typeOnly,
                        specifier,
                        line: found.line,
                    });
                    break;
                case 'external':
                    coverage.external[outcome.external]++;
                    break;
                case 'excluded':
                    coverage.excluded[outcome.reason] =
                        (coverage.excluded[outcome.reason] ?? 0) + 1;
                    break;
                case 'unresolved':
                    coverage.unresolvedByReason[outcome.reason] =
                        (coverage.unresolvedByReason[outcome.reason] ?? 0) + 1;
                    coverage.unresolved.push({
                        from: candidate.path,
                        specifier,
                        kind: found.kind,
                        line: found.line,
                        reason: outcome.reason,
                        detail: outcome.detail,
                    });
                    break;
            }
        }
    }

    const edges = dedupeEdges(rawEdges);
    const paths = parsed.map((entry) => entry.candidate.path);
    const fan = fanCounts(paths, edges);
    const files: ParsedFile[] = parsed
        .map(({ candidate, sourceFile }) => {
            const adapter = walk.adapters.get(candidate.project) ?? fallbackAdapter;
            const projectRelativePath = withinProject(candidate.project, candidate.path);
            return {
                path: candidate.path,
                module: candidate.module,
                lines: candidate.lines,
                bytes: candidate.bytes,
                hash: candidate.hash,
                fanIn: fan.get(candidate.path)?.fanIn ?? 0,
                fanOut: fan.get(candidate.path)?.fanOut ?? 0,
                reachedBy: adapter.reachedBy(projectRelativePath),
                role: adapter.roleOf({ path: projectRelativePath, source: sourceFile }),
                exports: exportsOf.get(candidate.path) ?? [],
            };
        })
        .sort((a, b) => a.path.localeCompare(b.path));

    const rawRoutes: Route[] = [];
    const omitted: OmittedRoute[] = [];
    const withheld: WithheldRoutes[] = [];

    for (const proj of walk.projects) {
        const adapter = walk.adapters.get(proj.path) ?? fallbackAdapter;
        const projectFiles = parsed
            .filter((entry) => entry.candidate.project === proj.path)
            .map((entry) => ({
                path: withinProject(proj.path, entry.candidate.path),
                source: entry.sourceFile,
            }));
        const projectUnparsed = skipped
            .filter((file) => walk.projectOf.get(file.path) === proj.path)
            .map((file) => withinProject(proj.path, file.path));

        const report = adapter.routes({ files: projectFiles, unparsed: projectUnparsed });
        for (const r of report.routes) {
            rawRoutes.push({
                file: fromProject(proj.path, r.path),
                method: r.method,
                pattern: r.pattern,
                line: r.line,
            });
        }
        for (const o of report.omitted) {
            omitted.push({
                file: fromProject(proj.path, o.path),
                line: o.line,
                reason: o.reason,
            });
        }
        if (report.withheld !== null) {
            withheld.push({ project: proj.path, reason: report.withheld });
        }
    }

    rawRoutes.sort(
        (a, b) =>
            a.file.localeCompare(b.file) ||
            a.line - b.line ||
            a.method.localeCompare(b.method) ||
            a.pattern.localeCompare(b.pattern),
    );
    const routes = dedupeRoutes(rawRoutes);

    omitted.sort(
        (a, b) =>
            a.file.localeCompare(b.file) || a.line - b.line || a.reason.localeCompare(b.reason),
    );

    if (files.length + skipped.length !== walk.found) {
        throw new Error(
            `Coverage doesn't add up: found ${walk.found}, parsed ${files.length}, skipped ${skipped.length}`,
        );
    }

    return {
        schemaVersion: SCHEMA_VERSION,
        root,
        projects: walk.projects,
        files,
        edges,
        routes,
        coverage: {
            files: {
                found: walk.found,
                parsed: files.length,
                skipped: skipped.length,
                skippedFiles: skipped,
                excludedDirectories: walk.excludedDirectories,
            },
            imports: coverage,
            routes: { omitted, withheld },
        },
        configs: resolver.configs(),
    };
}

function dedupeRoutes(raw: readonly Route[]): Route[] {
    const seen = new Set<string>();
    const unique: Route[] = [];
    for (const route of raw) {
        const key = `${route.file}\0${route.method}\0${route.pattern}`;
        if (seen.has(key)) continue;
        seen.add(key);
        unique.push(route);
    }
    return unique;
}

function emptyCounts(): StatusCounts {
    return { seen: 0, internal: 0, external: 0, excluded: 0, unresolved: 0 };
}

export type * from './types.ts';
