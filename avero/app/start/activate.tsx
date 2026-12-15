'use client';

import { useClerk } from '@clerk/nextjs';
import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { resolveOrganization } from './actions';

export function Activate({ repo }: { repo?: string }) {
    const { setActive } = useClerk();
    const router = useRouter();
    const [error, setError] = useState<string | null>(null);
    const started = useRef(false);

    useEffect(() => {
        if (started.current) return;
        started.current = true;
        resolveOrganization()
            .then((organization) => setActive({ organization }))
            .then(() => router.replace(repo ? `/?repo=${encodeURIComponent(repo)}` : '/'))
            .catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)));
    }, [setActive, router, repo]);

    return error ? (
        <p className="text-fg text-xs">Couldn&apos;t set up an organization: {error}</p>
    ) : (
        <p className="text-fg-muted text-xs">Setting up your organization…</p>
    );
}
