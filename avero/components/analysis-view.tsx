'use client';

import { useCallback, useMemo, useState } from 'react';
import { CategoryRail } from '@/components/category-rail';
import { CoverageBanner } from '@/components/coverage-banner';
import { DetailPane, type RepositoryFacts, type Tab } from '@/components/detail-pane';
import { DependencyMap } from '@/components/map/dependency-map';
import { RoutesTable } from '@/components/routes-table';
import { Shell } from '@/components/shell';
import { foldDirectories } from '@/lib/graph/fold';
import type { Selection } from '@/lib/graph/highlight';
import type { Direction } from '@/lib/graph/reach';
import { clampOffset, groupId, MAX_ROWS, rankGroupFiles } from '@/lib/graph/view';
import type { Coverage, Edge, ParsedFile, Route } from '@/lib/parser/types';
import type { ModelRole } from '@/lib/roles';

type CenterTab = 'map' | 'routes';

export function AnalysisView({
    analysisId,
    files,
    edges,
    routes,
    coverage,
    modelRoles = {},
    repository,
}: {
    analysisId?: string;
    files: ParsedFile[];
    edges: Edge[];
    routes: Route[];
    coverage: Coverage;
    modelRoles?: Record<string, ModelRole>;
    repository: RepositoryFacts;
}) {
    const folding = useMemo(() => foldDirectories(files), [files]);
    const byPath = useMemo(() => new Map(files.map((f) => [f.path, f])), [files]);
    const frameworks = useMemo(
        () => repository.projects.map((p) => p.adapter),
        [repository.projects],
    );
    const [liveModelRoles, setLiveModelRoles] = useState<Record<string, ModelRole>>({});
    const effectiveModelRoles = useMemo(
        () => ({ ...modelRoles, ...liveModelRoles }),
        [modelRoles, liveModelRoles],
    );

    const handleLabelled = useCallback((path: string, role: ModelRole | null) => {
        if (!role) return;
        setLiveModelRoles((prev) => (prev[path] === role ? prev : { ...prev, [path]: role }));
    }, []);

    const [centerTab, setCenterTab] = useState<CenterTab>('map');
    const [open, setOpen] = useState<ReadonlyMap<string, number>>(() => new Map());
    const [selection, setSelection] = useState<Selection>(null);
    const [hover, setHover] = useState<Selection>(null);
    const [tab, setTab] = useState<Tab>('structure');
    const [walk, setWalk] = useState<Direction | null>(null);
    const [insightsOpen, setInsightsOpen] = useState(false);
    const [category, setCategory] = useState<string | null>(null);
    const [refit, setRefit] = useState(0);

    const handleToggleCategory = useCallback((c: string) => {
        setCategory((prev) => (prev === c ? null : c));
        setSelection(null);
        setCenterTab('map');
    }, []);

    const handleOpen = useCallback((id: string) => {
        setOpen((prev) => new Map(prev).set(id, 0));
        setSelection({ kind: 'group', id });
        setRefit((r) => r + 1);
    }, []);

    const handleClose = useCallback(
        (id: string) => {
            setOpen((prev) => {
                const next = new Map(prev);
                next.delete(id);
                return next;
            });
            setSelection((prev) => {
                if (prev?.kind === 'group') return prev.id === id ? null : prev;
                if (prev?.kind === 'file') {
                    const dir = folding.groupOf.get(prev.path);
                    return dir !== undefined && groupId(dir) === id ? null : prev;
                }
                return prev;
            });
        },
        [folding],
    );

    const handleSelectFile = useCallback((path: string) => {
        setCategory(null);
        setSelection((prev) =>
            prev?.kind === 'file' && prev.path === path ? null : { kind: 'file', path },
        );
    }, []);

    const revealFile = useCallback(
        (path: string) => {
            setSelection({ kind: 'file', path });
            setCategory(null);
            setHover(null);

            const dir = folding.groupOf.get(path);
            if (dir === undefined) return;
            const group = folding.groups.find((g) => g.dir === dir);
            if (!group) return;

            const id = groupId(dir);
            const ranked = rankGroupFiles(group, byPath);
            const index = ranked.indexOf(path);
            const targetOffset =
                index === -1 ? 0 : clampOffset(index - Math.floor(MAX_ROWS / 2), ranked.length);

            setOpen((prev) => {
                const current = prev.get(id);
                if (current === undefined) {
                    setRefit((r) => r + 1);
                    return new Map(prev).set(id, targetOffset);
                }
                if (index !== -1 && (index < current || index >= current + MAX_ROWS)) {
                    return new Map(prev).set(id, targetOffset);
                }
                return prev;
            });
        },
        [folding, byPath],
    );

    const handleReveal = useCallback(
        (path: string) => {
            setCenterTab('map');
            revealFile(path);
        },
        [revealFile],
    );

    const handleScroll = useCallback((id: string, offset: number) => {
        setOpen((prev) => (prev.has(id) ? new Map(prev).set(id, offset) : prev));
    }, []);

    const handleDeselect = useCallback(() => setSelection(null), []);

    return (
        <Shell
            rail={
                <CategoryRail
                    files={files}
                    modelRoles={effectiveModelRoles}
                    frameworks={frameworks}
                    active={category}
                    onToggle={handleToggleCategory}
                />
            }
            map={
                <div className="absolute inset-0 flex flex-col">
                    <div className="flex h-8 shrink-0 items-center gap-4 border-b px-4 text-xs">
                        <button
                            type="button"
                            aria-pressed={centerTab === 'map'}
                            onClick={() => setCenterTab('map')}
                            className={`flex h-full items-center ${
                                centerTab === 'map'
                                    ? 'shadow-[inset_0_-2px_0_var(--accent)]'
                                    : 'text-fg-muted hover:text-fg'
                            }`}
                        >
                            Map
                        </button>
                        <button
                            type="button"
                            aria-pressed={centerTab === 'routes'}
                            onClick={() => setCenterTab('routes')}
                            className={`flex h-full items-center gap-1.5 ${
                                centerTab === 'routes'
                                    ? 'shadow-[inset_0_-2px_0_var(--accent)]'
                                    : 'text-fg-muted hover:text-fg'
                            }`}
                        >
                            <span>Routes</span>
                            <span className="text-fg-muted tabular-nums">{routes.length}</span>
                        </button>
                    </div>

                    <div className="relative min-h-0 flex-1">
                        <div
                            aria-hidden={centerTab !== 'map'}
                            inert={centerTab !== 'map'}
                            className={
                                centerTab === 'map'
                                    ? 'flex h-full flex-col'
                                    : 'pointer-events-none absolute inset-0 flex flex-col opacity-0'
                            }
                        >
                            <CoverageBanner coverage={coverage} />
                            <div className="relative min-h-0 flex-1">
                                <DependencyMap
                                    files={files}
                                    edges={edges}
                                    folding={folding}
                                    open={open}
                                    selection={selection}
                                    hover={hover}
                                    refit={refit}
                                    category={category}
                                    modelRoles={effectiveModelRoles}
                                    onOpen={handleOpen}
                                    onClose={handleClose}
                                    onSelectFile={handleSelectFile}
                                    onScroll={handleScroll}
                                    onHover={setHover}
                                    onDeselect={handleDeselect}
                                />
                            </div>
                        </div>

                        {centerTab === 'routes' && (
                            <div className="flex h-full flex-col">
                                <RoutesTable
                                    routes={routes}
                                    coverage={coverage.routes}
                                    selectedPath={
                                        selection?.kind === 'file' ? selection.path : null
                                    }
                                    onSelectFile={revealFile}
                                    onHover={setHover}
                                />
                            </div>
                        )}
                    </div>
                </div>
            }
            detail={
                <DetailPane
                    analysisId={analysisId}
                    files={files}
                    byPath={byPath}
                    edges={edges}
                    folding={folding}
                    modelRoles={effectiveModelRoles}
                    onLabelled={handleLabelled}
                    repository={repository}
                    selection={selection}
                    hover={hover}
                    tab={tab}
                    onTab={setTab}
                    walk={walk}
                    onWalk={setWalk}
                    insightsOpen={insightsOpen}
                    onInsightsOpen={setInsightsOpen}
                    onReveal={handleReveal}
                    onHover={setHover}
                />
            }
        />
    );
}
