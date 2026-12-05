'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { RerunButton } from './progress/rerun-button';

// Above the shell, not in it: the map's columns stay where they are. Re-running
// hands the page back to the progress view, which the server renders once the
// row says running.
export function AnalysisHeader({
    analysisId,
    repository,
    commitSha,
}: {
    analysisId: string;
    repository: { owner: string; name: string };
    commitSha: string;
}) {
    const router = useRouter();
    return (
        <div className="border-line flex h-9 shrink-0 items-center gap-3 border-b px-3 text-xs">
            <Link
                href="/"
                aria-label="Back to repositories"
                title="Back to repositories"
                className="text-fg-muted hover:text-fg flex h-full items-center pr-1"
            >
                ←
            </Link>
            <h1 className="font-mono text-[13px]">
                <span className="text-fg-muted">{repository.owner}/</span>
                {repository.name}
            </h1>
            <span className="text-fg-muted font-mono" title={commitSha}>
                {commitSha.slice(0, 7)}
            </span>
            <span className="ml-auto">
                <RerunButton analysisId={analysisId} onStarted={() => router.refresh()} />
            </span>
        </div>
    );
}
