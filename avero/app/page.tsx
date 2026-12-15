import { auth } from '@clerk/nextjs/server';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { after } from 'next/server';
import { LandingPage } from '@/components/landing/landing-page';
import { WorkspaceDashboard } from '@/components/workspace-dashboard';
import { WorkspaceShell } from '@/components/workspace-shell';
import { PipelineError } from '@/lib/pipeline/github';
import { claimAnalysis, continueRun } from '@/lib/pipeline/run';
import { submitRepository } from '@/lib/pipeline/submit';
import { createAdminSupabase } from '@/lib/supabase/admin';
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
    const repo = typeof resolvedParams.repo === 'string' ? resolvedParams.repo.trim() : '';

    if (!orgId) {
        redirect(repo ? `/start?repo=${encodeURIComponent(repo)}` : '/start');
    }

    if (repo) {
        const admin = createAdminSupabase();
        let analysisId: string | null = null;
        try {
            const submission = await submitRepository(admin, orgId, repo);
            analysisId = submission.analysisId;
            if (submission.created) {
                const claimed = await claimAnalysis(admin, analysisId);
                after(async () => {
                    try {
                        await continueRun(createAdminSupabase(), claimed);
                    } catch (error) {
                        console.error(`Analysis ${claimed.analysisId} failed:`, error);
                    }
                });
            }
        } catch (error) {
            if (!(error instanceof PipelineError)) throw error;
        }
        if (analysisId) {
            redirect(`/analyses/${analysisId}`);
        }
        redirect('/');
    }

    return (
        <WorkspaceShell theme={theme}>
            <WorkspaceDashboard />
        </WorkspaceShell>
    );
}
