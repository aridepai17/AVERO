import { createHash } from 'node:crypto';
import { open, readdir, readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { fallbackAdapter } from './adapters/fallback.ts';
import { pickAdapter, type FrameworkAdapter } from './adapters/index.ts';
import type { ExcludedDirectory, Project, SkippedFile } from './types.ts';

export const CODE_EXTENSIONS = ['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs'];
const DECLARATION = /\.d\.(ts|mts|cts)$|\.d\.[^/.]+\.ts$/;

// Generated bundles and vendored blobs run past this; hand-written modules don't.
// A file over it is skipped and counted, never partially read.
export const MAX_FILE_BYTES = 1024 * 1024;
const READ_CONCURRENCY = 24;

export type CandidateFile = {
    path: string;
    absolutePath: string;
    module: string;
    content: string;
    bytes: number;
    lines: number;
    hash: string;
    /** Path of the project the file belongs to ("." for the repository root). */
    project: string;
};

export type WalkResult = {
    candidates: CandidateFile[];
    skipped: SkippedFile[];
    excludedDirectories: ExcludedDirectory[];
    /** Every code file seen, parsed or skipped. */
    found: number;
    /** Package names declared by package.json files inside the repository. */
    workspacePackages: Set<string>;
    projects: Project[];
    /** Each project's adapter, by project path. */
    adapters: Map<string, FrameworkAdapter>;
    /** The project of every file found, parsed or skipped. */
    projectOf: Map<string, string>;
};

type CurrentProject = { path: string; adapter: FrameworkAdapter };

type PendingRead = {
    absolutePath: string;
    relativePath: string;
    project: string;
};

// Paths handed to an adapter are relative to its project.
export function withinProject(project: string, relativePath: string): string {
    return project === '.' ? relativePath : relativePath.slice(project.length + 1);
}

// Converts a project-relative path returned by an adapter back to repository-relative.
export function fromProject(project: string, projectRelativePath: string): string {
    return project === '.' ? projectRelativePath : `${project}/${projectRelativePath}`;
}

export function toPosix(p: string): string {
    return p.split(path.sep).join('/');
}

export function isCodeFile(p: string): boolean {
    return CODE_EXTENSIONS.includes(path.extname(p));
}

export function isDeclarationFile(p: string): boolean {
    return DECLARATION.test(p);
}

// The module is the containing folder: the finest grouping that is a fact
// about the repository rather than a judgement about it.
export function moduleOf(relativePath: string): string {
    const dir = path.posix.dirname(relativePath);
    return dir === '' ? '.' : dir;
}

function countLines(content: string): number {
    if (content.length === 0) return 0;
    const breaks = content.split('\n').length;
    return content.endsWith('\n') ? breaks - 1 : breaks;
}

function genericExclusion(name: string): string | null {
    if (name === 'node_modules') return 'dependency directory';
    if (name.startsWith('.')) return 'dot-directory';
    return null;
}

export async function walkRepository(root: string): Promise<WalkResult> {
    const result: WalkResult = {
        candidates: [],
        skipped: [],
        excludedDirectories: [],
        found: 0,
        workspacePackages: new Set(),
        projects: [],
        adapters: new Map(),
        projectOf: new Map(),
    };
    const pendingReads: PendingRead[] = [];

    const within = (project: CurrentProject, relativePath: string) =>
        withinProject(project.path, relativePath);

    const visit = async (absoluteDir: string, parent: CurrentProject | null): Promise<void> => {
        const rawEntries = await readdir(absoluteDir, { withFileTypes: true });
        const entries = rawEntries.sort((a, b) => a.name.localeCompare(b.name));

        // The root is always a project. Below it, a package.json starts one only
        // when a framework is detected there; otherwise the folder stays in its
        // parent's project and keeps its conventions.
        let project = parent;
        const manifest = entries.find((entry) => entry.isFile() && entry.name === 'package.json');
        if (!parent || manifest) {
            const pkg = manifest ? await readPackage(path.join(absoluteDir, manifest.name)) : null;
            if (pkg?.name) result.workspacePackages.add(pkg.name);
            const adapter = pickAdapter({
                dir: absoluteDir,
                dependencies: pkg?.dependencies ?? new Set(),
            });
            if (!parent || adapter !== fallbackAdapter) {
                project = { path: toPosix(path.relative(root, absoluteDir)) || '.', adapter };
                result.projects.push({ path: project.path, adapter: adapter.name });
                result.adapters.set(project.path, adapter);
            }
        }
        if (!project) throw new Error(`No project for ${absoluteDir}`);

        for (const entry of entries) {
            const absolutePath = path.join(absoluteDir, entry.name);
            const relativePath = toPosix(path.relative(root, absolutePath));

            if (entry.isDirectory()) {
                const reason =
                    genericExclusion(entry.name) ??
                    project.adapter.excludeDirectory(within(project, relativePath));
                if (reason) {
                    result.excludedDirectories.push({ path: relativePath, reason });
                    continue;
                }
                await visit(absolutePath, project);
                continue;
            }

            if (entry.isSymbolicLink()) {
                // Following links can leave the repository or loop; neither is walked.
                const target = await safeStat(absolutePath);
                if (target === 'directory') {
                    result.excludedDirectories.push({
                        path: relativePath,
                        reason: 'symbolic link',
                    });
                } else if (isCodeFile(entry.name)) {
                    result.found++;
                    result.projectOf.set(relativePath, project.path);
                    result.skipped.push({
                        path: relativePath,
                        reason: 'symlink',
                        detail: 'symbolic link not followed',
                    });
                }
                continue;
            }

            if (!entry.isFile() || !isCodeFile(entry.name)) continue;
            result.found++;
            result.projectOf.set(relativePath, project.path);

            if (isDeclarationFile(entry.name)) {
                result.skipped.push({
                    path: relativePath,
                    reason: 'declaration-file',
                    detail: 'types only, no runtime imports',
                });
                continue;
            }

            pendingReads.push({ absolutePath, relativePath, project: project.path });
        }
    };

    await visit(root, null);

    const outcomes = await mapWithConcurrency(pendingReads, READ_CONCURRENCY, readCandidate);
    for (const outcome of outcomes) {
        if ('reason' in outcome) result.skipped.push(outcome);
        else result.candidates.push(outcome);
    }

    return result;
}

async function safeStat(absolutePath: string): Promise<'directory' | 'file' | 'missing'> {
    try {
        const s = await stat(absolutePath);
        return s.isDirectory() ? 'directory' : 'file';
    } catch {
        return 'missing';
    }
}

async function readPackage(absolutePath: string): Promise<{
    name: string | null;
    dependencies: Set<string>;
} | null> {
    let parsed: unknown;
    try {
        parsed = JSON.parse(await readFile(absolutePath, 'utf8'));
    } catch {
        // An unreadable package.json declares nothing; it isn't a code file, so it isn't counted.
        return null;
    }
    if (typeof parsed !== 'object' || parsed === null) return null;
    const dependencies = new Set<string>();
    for (const field of ['dependencies', 'devDependencies']) {
        const block: unknown = field in parsed ? Reflect.get(parsed, field) : undefined;
        if (typeof block === 'object' && block !== null) {
            for (const name of Object.keys(block)) dependencies.add(name);
        }
    }
    const name = 'name' in parsed && typeof parsed.name === 'string' ? parsed.name : null;
    return { name, dependencies };
}

async function readCandidate({
    absolutePath,
    relativePath,
    project,
}: PendingRead): Promise<CandidateFile | SkippedFile> {
    let buffer: Buffer;
    try {
        const fh = await open(absolutePath, 'r');
        try {
            const fileStat = await fh.stat();
            if (!fileStat.isFile()) {
                return {
                    path: relativePath,
                    reason: 'unreadable',
                    detail: 'not a regular file',
                };
            }
            if (fileStat.size > MAX_FILE_BYTES) {
                return {
                    path: relativePath,
                    reason: 'too-large',
                    detail: `${fileStat.size} bytes, limit ${MAX_FILE_BYTES}`,
                };
            }

            const cap = MAX_FILE_BYTES + 1;
            const scratch = Buffer.allocUnsafe(cap);
            let offset = 0;
            while (offset < cap) {
                const { bytesRead } = await fh.read(scratch, offset, cap - offset, null);
                if (bytesRead === 0) break;
                offset += bytesRead;
            }
            if (offset > MAX_FILE_BYTES) {
                return {
                    path: relativePath,
                    reason: 'too-large',
                    detail: `at least ${offset} bytes, limit ${MAX_FILE_BYTES}`,
                };
            }
            buffer = scratch.subarray(0, offset);
        } finally {
            await fh.close();
        }
    } catch (error) {
        return {
            path: relativePath,
            reason: 'unreadable',
            detail: error instanceof Error ? error.message : String(error),
        };
    }

    if (buffer.includes(0)) {
        return { path: relativePath, reason: 'binary', detail: 'contains NUL bytes' };
    }
    const content = buffer.toString('utf8');
    return {
        path: relativePath,
        absolutePath,
        module: moduleOf(relativePath),
        content,
        bytes: buffer.byteLength,
        lines: countLines(content),
        hash: createHash('sha256').update(buffer).digest('hex'),
        project,
    };
}

async function mapWithConcurrency<T, R>(
    items: readonly T[],
    limit: number,
    fn: (item: T) => Promise<R>,
): Promise<R[]> {
    const results = new Array<R>(items.length);
    let cursor = 0;

    async function worker(): Promise<void> {
        while (cursor < items.length) {
            const index = cursor++;
            const item = items[index];
            if (item !== undefined) {
                results[index] = await fn(item);
            }
        }
    }

    const workerCount = Math.min(limit, items.length);
    await Promise.all(Array.from({ length: workerCount }, () => worker()));
    return results;
}
