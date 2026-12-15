import { auth } from '@clerk/nextjs/server';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { WorkspaceShell } from '@/components/workspace-shell';
import { parseTheme, THEME_COOKIE } from '@/lib/theme';

export default async function WorkspaceLayout({ children }: LayoutProps<'/'>) {
    const { orgId } = await auth();
    if (!orgId) redirect('/start');

    const theme = parseTheme((await cookies()).get(THEME_COOKIE)?.value);

    return <WorkspaceShell theme={theme}>{children}</WorkspaceShell>;
}
