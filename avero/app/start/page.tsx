import { auth } from '@clerk/nextjs/server';
import { redirect } from 'next/navigation';
import { Activate } from './activate';

export default async function StartPage({
    searchParams,
}: {
    searchParams: Promise<{ repo?: string | string[] }>;
}) {
    const resolvedParams = await searchParams;
    const repo = typeof resolvedParams.repo === 'string' ? resolvedParams.repo.trim() : '';

    const { orgId } = await auth();
    if (orgId) {
        redirect(repo ? `/?repo=${encodeURIComponent(repo)}` : '/');
    }

    return (
        <div className="flex flex-1 items-center justify-center">
            <Activate repo={repo || undefined} />
        </div>
    );
}
