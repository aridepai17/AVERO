import Link from 'next/link';
import { HeroForm } from '@/components/landing/hero-form';
import {
    HeroGraphIllustration,
    HowItWorksIllustration,
    WhatItDoesIllustration,
} from '@/components/landing/illustrations';
import { ThemeControl } from '@/components/theme-control';
import type { Theme } from '@/lib/theme';

const FRAMEWORKS = [
    {
        name: 'Next.js',
        detail: 'App Router and Pages Router files, layouts, route handlers, and proxy or middleware entry points.',
    },
    {
        name: 'NestJS',
        detail: 'Modules, controllers, injectable services, and HTTP route decorators.',
    },
    {
        name: 'Express',
        detail: 'Router instances, mounted sub-apps, route handlers, and middleware chains.',
    },
    {
        name: 'Docusaurus',
        detail: 'Documentation pages, blog entries, custom pages, and site configuration modules.',
    },
    {
        name: 'React',
        detail: 'Component trees, custom hooks, context providers, and client entry files.',
    },
    {
        name: 'TypeScript & JavaScript',
        detail: 'Generic packages, libraries, CLI tools, and Node services without a web framework.',
    },
] as const;

const NON_GOALS = [
    {
        title: 'No private repositories or GitHub OAuth scopes',
        detail: 'Archives are fetched unauthenticated over public GitHub endpoints. Avero never asks for read or write access to your account.',
    },
    {
        title: 'No guessed edges or silent gaps',
        detail: 'An edge exists only when static analysis resolves an import to an actual file. Skipped files and unresolved imports are counted and shown.',
    },
    {
        title: 'No code execution or repository edits',
        detail: 'It inspects one immutable snapshot at HEAD. It does not run tests, execute build scripts, modify files, or open pull requests.',
    },
    {
        title: 'No code quality scores or automated grading',
        detail: 'It maps structure and answers questions about how files connect rather than assigning letter grades or pass-fail judgments.',
    },
] as const;

export function LandingPage({ theme }: { theme: Theme }) {
    return (
        <div className="flex min-h-full flex-1 flex-col">
            <header className="border-line bg-surface sticky top-0 z-10 border-b">
                <div className="mx-auto flex h-11 w-full max-w-[1140px] items-center justify-between px-[24px]">
                    <Link href="/" className="font-mono text-xs font-semibold tracking-tight">
                        Avero
                    </Link>
                    <div className="flex items-center gap-3">
                        <ThemeControl initial={theme} />
                        <Link
                            href="/sign-in"
                            className="border-line bg-canvas text-fg hover:bg-raised inline-flex h-6 items-center rounded border px-2.5 text-[0.6875rem]"
                        >
                            Sign in
                        </Link>
                    </div>
                </div>
            </header>

            <main className="flex-1">
                {/* Hero */}
                <section className="mx-auto flex min-h-[calc(100svh-2.75rem)] w-full max-w-[1140px] flex-col justify-center px-[24px] py-16">
                    <div className="grid grid-cols-1 items-center gap-12 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.05fr)] lg:gap-20">
                        <div className="min-w-0">
                            <p className="text-fg-muted font-mono text-xs">
                                Static dependency maps for GitHub repositories
                            </p>
                            <h1 className="mt-4 text-[clamp(1.85rem,3.5vw,2.85rem)] leading-[1.08] font-semibold tracking-[-0.03em]">
                                See how a codebase is wired before you touch it.
                            </h1>
                            <p className="text-fg-muted mt-5 max-w-[46ch] text-sm leading-relaxed">
                                Paste a public GitHub repository to parse its imports, routes, and
                                file roles into an interactive map you can inspect and question.
                            </p>
                            <div className="mt-8">
                                <HeroForm />
                            </div>
                        </div>
                        <div className="min-w-0">
                            <HeroGraphIllustration />
                        </div>
                    </div>
                </section>

                {/* What it does */}
                <section className="border-line border-t py-28 md:py-32">
                    <div className="mx-auto w-full max-w-[1140px] px-[24px]">
                        <div className="grid grid-cols-1 items-center gap-12 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.05fr)] lg:gap-20">
                            <div className="min-w-0">
                                <p className="text-fg-muted font-mono text-xs">What it does</p>
                                <h2 className="mt-3 text-[clamp(1.4rem,2.5vw,2.1rem)] leading-[1.1] font-semibold tracking-[-0.025em]">
                                    Every import, importer, and route in one view.
                                </h2>
                                <p className="text-fg-muted mt-5 max-w-[46ch] text-sm leading-relaxed">
                                    Select any file or directory to isolate what imports it and what
                                    it depends on. Walk multi-step blast radiuses up to six hops
                                    deep, inspect the extracted HTTP route table, and spot circular
                                    dependencies or unreferenced modules.
                                </p>
                                <p className="text-fg-muted mt-4 max-w-[46ch] text-sm leading-relaxed">
                                    Ask questions directly against the parsed graph. Answers come
                                    from structured lookups over real edges and exports, never from
                                    guesses about files the parser has not seen.
                                </p>
                            </div>
                            <div className="min-w-0">
                                <WhatItDoesIllustration />
                            </div>
                        </div>
                    </div>
                </section>

                {/* How it works */}
                <section className="border-line border-t py-28 md:py-32">
                    <div className="mx-auto w-full max-w-[1140px] px-[24px]">
                        <div className="grid grid-cols-1 items-center gap-12 lg:grid-cols-[minmax(0,1.05fr)_minmax(0,1fr)] lg:gap-20">
                            <div className="order-2 min-w-0 lg:order-1">
                                <HowItWorksIllustration />
                            </div>
                            <div className="order-1 min-w-0 lg:order-2">
                                <p className="text-fg-muted font-mono text-xs">How it works</p>
                                <h2 className="mt-3 text-[clamp(1.4rem,2.5vw,2.1rem)] leading-[1.1] font-semibold tracking-[-0.025em]">
                                    Parsed from the AST at a pinned commit.
                                </h2>
                                <p className="text-fg-muted mt-5 max-w-[46ch] text-sm leading-relaxed">
                                    Avero resolves HEAD on GitHub and streams that exact commit
                                    archive. Static TypeScript and JavaScript parsing resolves
                                    relative imports, tsconfig path aliases, and barrel re-exports
                                    into concrete file-to-file edges.
                                </p>
                                <p className="text-fg-muted mt-4 max-w-[46ch] text-sm leading-relaxed">
                                    Framework conventions classify entry points, routes, and
                                    controllers during the build. Unclassified modules are labeled
                                    on demand when you request a file explanation, and those labels
                                    are cached. The resulting graph is stored in Postgres and
                                    streamed live as each stage finishes.
                                </p>
                            </div>
                        </div>
                    </div>
                </section>

                {/* Which frameworks it understands */}
                <section className="border-line border-t py-28 md:py-32">
                    <div className="mx-auto w-full max-w-[1140px] px-[24px]">
                        <p className="text-fg-muted font-mono text-xs">
                            Which frameworks it understands
                        </p>
                        <h2 className="mt-3 max-w-[32ch] text-[clamp(1.4rem,2.5vw,2.1rem)] leading-[1.1] font-semibold tracking-[-0.025em]">
                            Convention adapters for common TypeScript and JavaScript stacks.
                        </h2>
                        <p className="text-fg-muted mt-5 max-w-[64ch] text-sm leading-relaxed">
                            Avero detects stack conventions from repository manifests and file
                            layout, assigning architectural roles and extracting HTTP routes
                            automatically. Repositories without a recognized framework still map
                            cleanly through the generic TypeScript and JavaScript adapter.
                        </p>

                        <dl className="border-line mt-12 grid grid-cols-1 border-t border-l sm:grid-cols-2 lg:grid-cols-3">
                            {FRAMEWORKS.map((item) => (
                                <div key={item.name} className="border-line border-r border-b p-6">
                                    <dt className="font-mono text-xs font-semibold">{item.name}</dt>
                                    <dd className="text-fg-muted mt-2 max-w-[46ch] text-xs leading-relaxed">
                                        {item.detail}
                                    </dd>
                                </div>
                            ))}
                        </dl>
                    </div>
                </section>

                {/* What it deliberately doesn't do */}
                <section className="border-line border-t py-28 md:py-32">
                    <div className="mx-auto w-full max-w-[1140px] px-[24px]">
                        <p className="text-fg-muted font-mono text-xs">
                            What it deliberately doesn&apos;t do
                        </p>
                        <h2 className="mt-3 max-w-[32ch] text-[clamp(1.4rem,2.5vw,2.1rem)] leading-[1.1] font-semibold tracking-[-0.025em]">
                            Explicit boundaries over approximate answers.
                        </h2>
                        <p className="text-fg-muted mt-5 max-w-[64ch] text-sm leading-relaxed">
                            A dependency map is only useful when you can trust why an edge is on
                            screen. Everything outside static repository structure is left out on
                            purpose.
                        </p>

                        <dl className="mt-12 grid grid-cols-1 gap-x-20 gap-y-10 md:grid-cols-2">
                            {NON_GOALS.map((item) => (
                                <div key={item.title} className="border-line border-t pt-5">
                                    <dt className="text-xs font-semibold">{item.title}</dt>
                                    <dd className="text-fg-muted mt-2 max-w-[46ch] text-xs leading-relaxed">
                                        {item.detail}
                                    </dd>
                                </div>
                            ))}
                        </dl>
                    </div>
                </section>
            </main>

            <footer className="border-line border-t">
                <div className="mx-auto flex h-14 w-full max-w-[1140px] items-center justify-between px-[24px] text-xs">
                    <span className="text-fg-muted font-mono">Avero</span>
                    <Link href="/sign-in" className="text-fg-muted hover:text-fg">
                        Open workspace →
                    </Link>
                </div>
            </footer>
        </div>
    );
}
