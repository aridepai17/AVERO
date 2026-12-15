import { auth } from '@clerk/nextjs/server';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { LandingPage } from '@/components/landing/landing-page';
import { WorkspaceDashboard } from '@/components/workspace-dashboard';
import { WorkspaceShell } from '@/components/workspace-shell';
import { parseRepositoryUrl, PipelineError } from '@/lib/pipeline/github';
import { parseTheme, THEME_COOKIE } from '@/lib/theme';

export default async function RootPage({
    searchParams,
}: {
    searchParams: Promise<{ repo?: string | string[] }>;
}) {
    const { userId, orgId } = await auth();
    const theme = parseTheme((await cookies()).get(THEME_COOKIE)?.value);

    if (!userId) {
        return <LandingPage theme={theme} />;
    }

    const resolvedParams = await searchParams;
    const rawRepo = typeof resolvedParams.repo === 'string' ? resolvedParams.repo.trim() : '';

    if (!orgId) {
        redirect(rawRepo ? `/start?repo=${encodeURIComponent(rawRepo)}` : '/start');
    }

    let pendingRepo: string | undefined;
    if (rawRepo) {
        try {
            const { owner, name } = parseRepositoryUrl(rawRepo);
            pendingRepo = `${owner}/${name}`;
        } catch (error) {
            if (!(error instanceof PipelineError)) throw error;
        }
    }

    return (
        <WorkspaceShell theme={theme}>
            <WorkspaceDashboard pendingRepo={pendingRepo} />
        </WorkspaceShell>
    );
}
