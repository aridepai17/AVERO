'use client';

import { useState } from 'react';
import type { Selection } from '@/lib/graph/highlight';
import type { Coverage, Route } from '@/lib/parser/types';

export function RoutesTable({
    routes,
    coverage,
    selectedPath,
    onSelectFile,
    onHover,
}: {
    routes: readonly Route[];
    coverage: Coverage['routes'];
    selectedPath: string | null;
    onSelectFile: (path: string) => void;
    onHover: (hover: Selection) => void;
}) {
    const [activeRoute, setActiveRoute] = useState<{ file: string; key: string } | null>(null);
    const [prevSelectedPath, setPrevSelectedPath] = useState(selectedPath);

    if (selectedPath !== prevSelectedPath) {
        setPrevSelectedPath(selectedPath);
        setActiveRoute(null);
    }

    return (
        <div className="min-h-0 flex-1 overflow-auto text-xs">
            <div className="text-fg-muted border-b px-4 py-2 text-[11px]">
                Listed only where the method and the full path are both written in the code.
            </div>

            {coverage.withheld.length > 0 && (
                <div className="border-b px-4 py-2 text-[11px]">
                    {coverage.withheld.map((w) => (
                        <p key={`${w.project}:${w.reason}`} className="text-fg-muted">
                            <span className="font-mono">{w.project}</span>: {w.reason}
                        </p>
                    ))}
                </div>
            )}

            {routes.length === 0 ? (
                <p className="text-fg-muted px-4 py-6 text-[11px]">
                    No static routes detected in this repository.
                </p>
            ) : (
                <table className="w-full border-collapse text-left">
                    <thead>
                        <tr className="text-fg-muted border-b text-[11px]">
                            <th className="w-24 px-4 py-2 font-normal">Method</th>
                            <th className="px-4 py-2 font-normal">Pattern</th>
                            <th className="px-4 py-2 font-normal">Declared in</th>
                        </tr>
                    </thead>
                    <tbody className="divide-y">
                        {routes.map((route) => {
                            const routeKey = `${route.file}:${route.line}:${route.method}:${route.pattern}`;
                            const selected =
                                selectedPath === route.file &&
                                (activeRoute?.file === route.file
                                    ? activeRoute.key === routeKey
                                    : true);
                            return (
                                <tr
                                    key={routeKey}
                                    onMouseEnter={() => onHover({ kind: 'file', path: route.file })}
                                    onMouseLeave={() => onHover(null)}
                                    className={selected ? 'bg-accent/15' : 'hover:bg-raised'}
                                >
                                    <td className="px-4 py-2 font-mono text-[11px]">
                                        {route.method}
                                    </td>
                                    <td className="px-4 py-2 font-mono text-[11px]">
                                        <button
                                            type="button"
                                            aria-pressed={selected}
                                            onClick={() => {
                                                setActiveRoute({
                                                    file: route.file,
                                                    key: routeKey,
                                                });
                                                setPrevSelectedPath(route.file);
                                                onSelectFile(route.file);
                                            }}
                                            onFocus={() =>
                                                onHover({ kind: 'file', path: route.file })
                                            }
                                            onBlur={() => onHover(null)}
                                            className="w-full cursor-pointer text-left hover:underline focus-visible:underline focus-visible:outline-none"
                                        >
                                            {route.pattern}
                                        </button>
                                    </td>
                                    <td className="text-fg-muted px-4 py-2 font-mono text-[11px] tabular-nums">
                                        {route.file}:{route.line}
                                    </td>
                                </tr>
                            );
                        })}
                    </tbody>
                </table>
            )}
        </div>
    );
}
