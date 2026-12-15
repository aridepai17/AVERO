import { expressAdapter } from './express.ts';
import { fallbackAdapter } from './fallback.ts';
import { nestjsAdapter } from './nestjs.ts';
import { nextjsAdapter } from './nextjs.ts';
import { reactAdapter } from './react.ts';
import { docusaurusAdapter } from './docusaurus.ts';
import type { FrameworkAdapter, ProjectInfo } from './types.ts';

// Specific frameworks before general ones: a Next.js project also depends on
// react, so Next.js must be tried first. Express comes after frameworks that
// can run on it (a Next.js custom server, NestJS's Express platform).
const ADAPTERS: readonly FrameworkAdapter[] = [
    nextjsAdapter,
    nestjsAdapter,
    expressAdapter,
    docusaurusAdapter,
    reactAdapter,
    fallbackAdapter,
];

export function pickAdapter(project: ProjectInfo): FrameworkAdapter {
    return ADAPTERS.find((adapter) => adapter.detect(project)) ?? fallbackAdapter;
}

export * from './types.ts';
