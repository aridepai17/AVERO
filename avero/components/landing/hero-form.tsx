'use client';

import { useActionState } from 'react';
import { submitHeroRepository, type HeroFormState } from '@/app/landing-actions';

const INITIAL: HeroFormState = { error: null };

export function HeroForm() {
    const [state, action, pending] = useActionState(submitHeroRepository, INITIAL);

    return (
        <form action={action} className="w-full max-w-[30rem]">
            <div className="flex flex-col gap-2 sm:flex-row">
                <input
                    name="url"
                    required
                    autoComplete="off"
                    spellCheck={false}
                    placeholder="github.com/owner/repo"
                    aria-label="Public GitHub repository URL"
                    aria-invalid={state.error ? true : undefined}
                    className="border-line bg-surface placeholder:text-fg-muted focus:border-accent h-9 min-w-0 flex-1 rounded border px-3 font-mono text-xs outline-none"
                />
                <button
                    type="submit"
                    disabled={pending}
                    className="bg-accent text-accent-fg h-9 shrink-0 rounded px-4 text-xs font-medium disabled:opacity-60"
                >
                    {pending ? 'Starting…' : 'Analyse'}
                </button>
            </div>
            {state.error ? (
                <p role="alert" className="text-fg mt-2 text-xs">
                    {state.error}
                </p>
            ) : (
                <p className="text-fg-muted mt-2 text-xs">
                    Accepts a github.com URL or <span className="font-mono">owner/repo</span>.
                    Public repositories only.
                </p>
            )}
        </form>
    );
}
