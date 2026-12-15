'use server';

import { auth } from '@clerk/nextjs/server';
import { redirect } from 'next/navigation';
import { after } from 'next/server';
import { parseRepositoryUrl, PipelineError } from '@/lib/pipeline/github';
import { claimAnalysis, continueRun } from '@/lib/pipeline/run';
import { submitRepository } from '@/lib/pipeline/submit';
import { createAdminSupabase } from '@/lib/supabase/admin';

export type HeroFormState = { error: string | null };

export async function submitHeroRepository(
    _previous: HeroFormState,
    form: FormData,
): Promise<HeroFormState> {
    const rawUrl = form.get('url');
    if (typeof rawUrl !== 'string' || !rawUrl.trim()) {
        return { error: 'Paste a public GitHub repository URL' };
    }

    let slug: string;
    try {
        const { owner, name } = parseRepositoryUrl(rawUrl);
        slug = `${owner}/${name}`;
    } catch (error) {
        if (error instanceof PipelineError) return { error: error.message };
        throw error;
    }

    const { userId, orgId } = await auth();

    if (userId && orgId) {
        const admin = createAdminSupabase();
        const submission = await submitRepository(admin, orgId, slug);
        if (submission.created) {
            const claimed = await claimAnalysis(admin, submission.analysisId);
            after(async () => {
                try {
                    await continueRun(createAdminSupabase(), claimed);
                } catch (error) {
                    console.error(`Analysis ${claimed.analysisId} failed:`, error);
                }
            });
        }
        redirect(`/analyses/${submission.analysisId}`);
    }

    const startTarget = `/start?repo=${encodeURIComponent(slug)}`;
    if (userId) {
        redirect(startTarget);
    }

    redirect(`/sign-in?redirect_url=${encodeURIComponent(startTarget)}`);
}
