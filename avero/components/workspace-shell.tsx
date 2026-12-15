import { OrganizationSwitcher, UserButton } from '@clerk/nextjs';
import type { ReactNode } from 'react';
import { ThemeControl } from '@/components/theme-control';
import type { Theme } from '@/lib/theme';

export function WorkspaceShell({ theme, children }: { theme: Theme; children: ReactNode }) {
    return (
        <div className="flex min-h-0 flex-1 flex-col">
            <header className="border-line bg-surface flex h-9 shrink-0 items-center gap-3 border-b px-3">
                <span className="font-mono text-xs font-semibold tracking-tight">Avero</span>
                <span className="text-line">/</span>
                <OrganizationSwitcher
                    hidePersonal
                    afterSelectOrganizationUrl="/"
                    afterCreateOrganizationUrl="/"
                    afterLeaveOrganizationUrl="/start"
                />
                <div className="ml-auto flex items-center gap-3">
                    <ThemeControl initial={theme} />
                    <UserButton />
                </div>
            </header>
            <main className="flex min-h-0 flex-1 flex-col">{children}</main>
        </div>
    );
}
