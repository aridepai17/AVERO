import type { ParsedFile } from '@/lib/parser/types';
import { railCategories, railLabel } from '@/lib/roles';
import { CategorySwatch } from './map/swatch';

export function CategoryRail({
    files,
    frameworks,
    active,
    onToggle,
}: {
    files: readonly ParsedFile[];
    frameworks: readonly string[];
    active: string | null;
    onToggle: (category: string) => void;
}) {
    const categories = railCategories(
        frameworks,
        files.map((f) => f.role),
    );

    return (
        <div className="py-2">
            <h2 className="text-fg-muted px-3 pb-1 text-[11px]">
                Categories <span className="tabular-nums">· {files.length} files</span>
            </h2>
            <ul>
                {categories.map(({ key, count }) => {
                    const on = active === key;
                    return (
                        <li key={key}>
                            <button
                                type="button"
                                aria-pressed={on}
                                onClick={() => onToggle(key)}
                                className={`flex h-6 w-full items-center gap-2 px-3 text-left text-xs ${
                                    on
                                        ? 'bg-accent/15 shadow-[inset_2px_0_0_var(--accent)]'
                                        : active
                                          ? 'text-fg-muted hover:bg-raised'
                                          : 'hover:bg-raised'
                                }`}
                            >
                                <CategorySwatch category={key} />
                                <span className="flex-1 truncate text-[11px]">
                                    {railLabel(key)}
                                </span>
                                <span className="text-fg-muted tabular-nums">{count}</span>
                            </button>
                        </li>
                    );
                })}
            </ul>
        </div>
    );
}
