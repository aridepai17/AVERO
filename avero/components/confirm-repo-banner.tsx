'use client';

import Link from 'next/link';
import { useActionState } from 'react';
import { submitAnalysis, type FormState } from '@/app/(workspace)/actions';

const INITIAL: FormState = { error: null };

export function ConfirmRepoBanner({ repo, orgName }: { repo: string; orgName: string }) {
    const [state, action, pending] = useActionState(submitAnalysis, INITIAL);

    return (
        <div className="border-line bg-surface flex min-h-9 shrink-0 flex-wrap items-center gap-3 border-b px-3 py-1.5 text-xs">
            <span>
                Start analysis for <span className="font-mono font-medium">{repo}</span> in{' '}
                <span className="font-medium">{orgName}</span>?
            </span>
            <form action={action} className="flex items-center gap-2">
                <input type="hidden" name="url" value={repo} />
                <button
                    type="submit"
                    disabled={pending}
                    className="bg-accent text-accent-fg h-6 shrink-0 rounded px-2.5 text-xs font-medium disabled:opacity-60"
                >
                    {pending ? 'Starting…' : 'Start analysis'}
                </button>
                <Link
                    href="/"
                    className="border-line bg-canvas text-fg-muted hover:text-fg inline-flex h-6 items-center rounded border px-2 text-xs"
                >
                    Dismiss
                </Link>
            </form>
            {state.error && (
                <span role="alert" className="text-fg truncate text-xs">
                    {state.error}
                </span>
            )}
        </div>
    );
}
