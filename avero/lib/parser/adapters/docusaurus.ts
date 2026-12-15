import type { Role } from '../../roles.ts';
import { toolConventions, toolRole } from './conventions.ts';
import { reactRole } from './react.ts';
import { NO_ROUTES, type FrameworkAdapter } from './types.ts';

const CODE = /\.(js|jsx|ts|tsx)$/;
const DOCUSAURUS_CONFIG = /^docusaurus\.config\.[cm]?[jt]s$/;
const SIDEBARS_CONFIG = /^sidebars\.[cm]?[jt]s$/;

type Convention = { role: Role; reachedBy: string };

export const docusaurusAdapter: FrameworkAdapter = {
    name: 'Docusaurus',
    detect: (project) => project.dependencies.has('@docusaurus/core'),
    // .docusaurus is already skipped by genericExclusion; build/ is Docusaurus's
    // static webpack output at the project root.
    excludeDirectory: (relativePath) =>
        relativePath === 'build' ? 'Docusaurus build output' : null,
    reachedBy: (path) =>
        toolRole(path) === 'test'
            ? toolConventions(path)
            : (docusaurusConvention(path)?.reachedBy ?? toolConventions(path)),
    roleOf(file) {
        return toolRole(file.path) ?? docusaurusConvention(file.path)?.role ?? reactRole(file);
    },
    routes: () => NO_ROUTES,
};

function docusaurusConvention(path: string): Convention | null {
    if (!path.includes('/')) {
        if (DOCUSAURUS_CONFIG.test(path)) {
            return { role: 'config', reachedBy: 'Docusaurus config' };
        }
        if (SIDEBARS_CONFIG.test(path)) {
            return { role: 'config', reachedBy: 'Docusaurus sidebar config' };
        }
        return null;
    }

    if (!CODE.test(path)) return null;

    if (path.startsWith('src/pages/')) {
        // Docusaurus ignores files and folders prefixed with "_" inside src/pages/
        // (e.g., src/pages/_components/Hero.tsx), leaving them to reactRole().
        const relativeToPages = path.slice('src/pages/'.length);
        if (relativeToPages.split('/').some((segment) => segment.startsWith('_'))) {
            return null;
        }
        return { role: 'page-route', reachedBy: 'Docusaurus page' };
    }

    if (path.startsWith('src/theme/')) {
        return { role: 'theme-override', reachedBy: 'Docusaurus theme swizzle' };
    }

    return null;
}
