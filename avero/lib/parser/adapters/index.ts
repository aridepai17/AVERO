import { fallbackAdapter } from './fallback.ts';
import { nestjsAdapter } from './nestjs.ts';
import { nextjsAdapter } from './nextjs.ts';
import { reactAdapter } from './react.ts';
import type { FrameworkAdapter, ProjectInfo } from './types.ts';

// Specific frameworks before general ones: a Next.js project also depends on
// react, so Next.js must be tried first.
const ADAPTERS: readonly FrameworkAdapter[] = [
    nextjsAdapter,
    nestjsAdapter,
    reactAdapter,
    fallbackAdapter,
];

export function pickAdapter(project: ProjectInfo): FrameworkAdapter {
    return ADAPTERS.find((adapter) => adapter.detect(project)) ?? fallbackAdapter;
}

export * from './types.ts';
