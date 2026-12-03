import {
    Node,
    SyntaxKind,
    VariableDeclarationKind,
    type ArrowFunction,
    type CallExpression,
    type Expression,
    type FunctionDeclaration,
    type FunctionExpression,
    type Identifier,
    type ObjectLiteralExpression,
    type ReturnStatement,
    type SourceFile,
} from 'ts-morph';
import type { Role } from '../../roles.ts';
import { toolConventions, toolRole } from './conventions.ts';
import { reactRole } from './react.ts';
import type { AdapterFile, FrameworkAdapter, ProjectFiles, RouteReport } from './types.ts';

// Next.js reaches files by where they sit: app/ and pages/ routing, and a few
// files at the project root. Either may live under src/.

const CODE = /\.(js|jsx|ts|tsx)$/;
type Convention = { role: Role; reachedBy: string };

// The file names the app router treats specially. Anything else under app/ is
// an ordinary module that something has to import.
const APP_FILES: Record<string, Convention> = {
    page: { role: 'page-route', reachedBy: 'Next.js page' },
    route: { role: 'api-endpoint', reachedBy: 'Next.js route handler' },
    layout: { role: 'layout', reachedBy: 'Next.js layout' },
    template: { role: 'layout', reachedBy: 'Next.js template' },
    default: { role: 'layout', reachedBy: 'Next.js parallel route default' },
    loading: { role: 'route-ui', reachedBy: 'Next.js loading UI' },
    error: { role: 'route-ui', reachedBy: 'Next.js error boundary' },
    'global-error': { role: 'route-ui', reachedBy: 'Next.js error boundary' },
    'not-found': { role: 'route-ui', reachedBy: 'Next.js not-found page' },
    forbidden: { role: 'route-ui', reachedBy: 'Next.js forbidden page' },
    unauthorized: { role: 'route-ui', reachedBy: 'Next.js unauthorized page' },
    sitemap: { role: 'metadata', reachedBy: 'Next.js metadata file' },
    robots: { role: 'metadata', reachedBy: 'Next.js metadata file' },
    manifest: { role: 'metadata', reachedBy: 'Next.js metadata file' },
    icon: { role: 'metadata', reachedBy: 'Next.js metadata file' },
    'apple-icon': { role: 'metadata', reachedBy: 'Next.js metadata file' },
    'opengraph-image': { role: 'metadata', reachedBy: 'Next.js metadata file' },
    'twitter-image': { role: 'metadata', reachedBy: 'Next.js metadata file' },
};
// The pages router's own files at the top of pages/. Every other file there is a page.
const PAGES_FILES: Record<string, Convention> = {
    _app: { role: 'layout', reachedBy: 'Next.js custom App' },
    _document: { role: 'layout', reachedBy: 'Next.js custom Document' },
    _error: { role: 'route-ui', reachedBy: 'Next.js error page' },
    '404': { role: 'route-ui', reachedBy: 'Next.js not-found page' },
    '500': { role: 'route-ui', reachedBy: 'Next.js error page' },
};
const ROOT_FILES: Record<string, Convention> = {
    middleware: { role: 'middleware', reachedBy: 'Next.js middleware' },
    proxy: { role: 'middleware', reachedBy: 'Next.js proxy' },
    instrumentation: { role: 'instrumentation', reachedBy: 'Next.js instrumentation' },
    'instrumentation-client': { role: 'instrumentation', reachedBy: 'Next.js instrumentation' },
};

// The methods a route handler can export, by name.
const HTTP_METHODS = new Set(['GET', 'HEAD', 'POST', 'PUT', 'DELETE', 'PATCH', 'OPTIONS']);
const CONFIG = /^next\.config\.[cm]?[jt]s$/;
const MODULE_EXTENSIONS = ['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs'] as const;
const TS_EXTENSION_FOR_JS: Record<string, readonly string[]> = {
    '.js': ['.ts', '.tsx'],
    '.jsx': ['.tsx'],
    '.mjs': ['.mts'],
    '.cjs': ['.cts'],
};
const ASSIGNMENT_OPERATORS = new Set([
    '=',
    '+=',
    '-=',
    '*=',
    '/=',
    '%=',
    '**=',
    '<<=',
    '>>=',
    '>>>=',
    '&=',
    '^=',
    '|=',
    '&&=',
    '||=',
    '??=',
]);

export const nextjsAdapter: FrameworkAdapter = {
    name: 'Next.js',
    detect: (project) => project.dependencies.has('next'),
    // Build output is dot-prefixed, so the generic rule already skips it.
    excludeDirectory: () => null,
    reachedBy: (path) => nextConvention(path)?.reachedBy ?? toolConventions(path),
    roleOf(file) {
        return (
            nextConvention(file.path)?.role ??
            toolRole(file.path) ??
            (usesServer(file.source) ? 'server-action' : reactRole(file))
        );
    },
    routes: nextRoutes,
};

function withoutSrc(path: string): string {
    return path.startsWith('src/') ? path.slice(4) : path;
}

function nextConvention(path: string): Convention | null {
    if (!CODE.test(path)) return null;
    const p = withoutSrc(path);
    const name = p.slice(p.lastIndexOf('/') + 1).replace(CODE, '');

    if (p.startsWith('app/')) {
        // A folder starting with "_" is private: nothing inside it is routed.
        if (appSegments(p).some((s) => s.startsWith('_'))) return null;
        return APP_FILES[name] ?? null;
    }
    if (p.startsWith('pages/api/')) return { role: 'api-endpoint', reachedBy: 'Next.js API route' };
    if (p.startsWith('pages/')) {
        const top = p.slice('pages/'.length).includes('/') ? undefined : PAGES_FILES[name];
        return top ?? { role: 'page-route', reachedBy: 'Next.js page' };
    }
    if (!p.includes('/')) return ROOT_FILES[name] ?? null;
    return null;
}

/** The folders between app/ and the file. */
function appSegments(p: string): string[] {
    return p.split('/').slice(1, -1);
}

// A module whose directive prologue says "use server": every export is a
// server action. An inline directive inside one function doesn't make the
// file one.
function usesServer(source: SourceFile): boolean {
    for (const statement of source.getStatements()) {
        if (!Node.isExpressionStatement(statement)) return false;
        const expression = statement.getExpression();
        if (!Node.isStringLiteral(expression)) return false;
        if (expression.getLiteralValue() === 'use server') return true;
    }
    return false;
}

// Route handlers only. The pattern is the folder path, which Next.js defines
// exactly; the method is the name of an export. A page has no method written
// anywhere, and a pages/api handler picks its method at runtime, so neither is
// listed.
function nextRoutes({ files, unparsed }: ProjectFiles): RouteReport {
    const report: RouteReport = { routes: [], omitted: [], withheld: null };

    // basePath prefixes every route, so the config has to be resolved before any
    // pattern is known.
    const configs = files.filter((f) => CONFIG.test(f.path));
    const unreadConfig = unparsed.find((p) => CONFIG.test(p));
    if (unreadConfig) {
        return {
            ...report,
            withheld: `${unreadConfig} couldn't be parsed, so basePath is unknown`,
        };
    }
    const ctx: ConfigContext = {
        fileByPath: new Map(files.map((f) => [f.path, f])),
        unparsedSet: new Set(unparsed),
    };
    let resolvedBasePath: string | null = null;
    for (const config of configs) {
        const read = readConfig(config, ctx);
        if ('withheld' in read) return { ...report, withheld: `${config.path} ${read.withheld}` };
        if (read.basePath !== null) {
            if (resolvedBasePath !== null && resolvedBasePath !== read.basePath) {
                return { ...report, withheld: 'more than one next.config sets basePath' };
            }
            resolvedBasePath = read.basePath;
        }
    }
    const basePath = (resolvedBasePath ?? '').replace(/\/+$/, '');

    for (const file of files) {
        const p = withoutSrc(file.path);
        if (nextConvention(file.path)?.role !== 'api-endpoint') continue;

        if (p.startsWith('pages/api/')) {
            report.omitted.push({
                path: file.path,
                line: 1,
                reason: 'a pages/api handler chooses its method at runtime',
            });
            continue;
        }

        const segments = appSegments(p);
        const intercepting = segments.find((s) => s.startsWith('(.'));
        if (intercepting) {
            report.omitted.push({
                path: file.path,
                line: 1,
                reason: `${intercepting} is an intercepting segment, which matches by navigation, not by path`,
            });
            continue;
        }
        if (segments.some((s) => s.includes('%'))) {
            report.omitted.push({
                path: file.path,
                line: 1,
                reason: 'a folder name is URL-encoded',
            });
            continue;
        }
        // Route groups and parallel-route slots are left out of the URL by definition.
        const kept = segments.filter((s) => !/^\(.*\)$/.test(s) && !s.startsWith('@'));
        const pattern = `${basePath}/${kept.join('/')}`.replace(/\/$/, '') || '/';

        const { methods, starExport } = exportedMethods(file.source);
        for (const { method, line } of methods) {
            report.routes.push({ path: file.path, method, pattern, line });
        }
        if (starExport !== null) {
            report.omitted.push({
                path: file.path,
                line: starExport,
                reason: 'export * hides which methods come from the other module',
            });
        } else if (methods.length === 0) {
            report.omitted.push({
                path: file.path,
                line: 1,
                reason: 'no exported HTTP method was found',
            });
        }
    }
    return report;
}

type ConfigRead = { basePath: string | null } | { withheld: string };

type ConfigContext = {
    fileByPath: ReadonlyMap<string, AdapterFile>;
    unparsedSet: ReadonlySet<string>;
};

// Resolves the configuration exported by next.config.* across local bindings,
// functions, spreads, and relative project imports. Withholds whenever the
// effective configuration cannot be determined statically.
function readConfig(file: AdapterFile, ctx: ConfigContext): ConfigRead {
    return resolveDefaultExport(file, ctx, new Set(), true);
}

function resolveDefaultExport(
    file: AdapterFile,
    ctx: ConfigContext,
    seen: Set<string>,
    allowMissingExport: boolean,
): ConfigRead {
    const visitKey = `${file.path}#default`;
    if (seen.has(visitKey)) {
        return { withheld: 'has a circular reference in Next.js config' };
    }
    const nextSeen = new Set(seen);
    nextSeen.add(visitKey);

    const targets: (() => ConfigRead)[] = [];

    for (const assignment of file.source.getExportAssignments()) {
        targets.push(() =>
            resolveConfigExpression(assignment.getExpression(), file, ctx, nextSeen),
        );
    }

    for (const decl of file.source.getExportDeclarations()) {
        const moduleSpecifier = decl.getModuleSpecifierValue();
        for (const specifier of decl.getNamedExports()) {
            const exportedName = specifier.getAliasNode()?.getText() ?? specifier.getName();
            if (exportedName !== 'default') continue;
            const localName = specifier.getName();
            if (moduleSpecifier !== undefined) {
                targets.push(() =>
                    resolveImportedExport(file.path, moduleSpecifier, localName, ctx, nextSeen),
                );
            } else {
                targets.push(() => resolveIdentifier(localName, specifier, file, ctx, nextSeen));
            }
        }
    }

    const cjs = readCommonJsDefault(file, ctx, nextSeen);
    if (cjs !== null) {
        targets.push(() => cjs);
    }

    if (targets.length > 1) {
        return { withheld: 'exports Next.js config more than once' };
    }
    const [only] = targets;
    if (only) {
        return only();
    }

    if (referencesCommonJsExports(file.source)) {
        return { withheld: 'configures module.exports dynamically' };
    }

    return allowMissingExport
        ? { basePath: null }
        : { withheld: `exports no default binding in ${file.path}` };
}

function readCommonJsDefault(
    file: AdapterFile,
    ctx: ConfigContext,
    seen: Set<string>,
): ConfigRead | null {
    const rootAssignments: Expression[] = [];
    const propAssignments: { prop: string; value: Expression; topLevel: boolean }[] = [];
    let hasUnknownMemberWrite = false;

    for (const binary of file.source.getDescendantsOfKind(SyntaxKind.BinaryExpression)) {
        const op = binary.getOperatorToken().getText();
        if (op !== '=' && op !== '??=' && op !== '||=' && op !== '&&=') continue;
        const left = binary.getLeft();
        const right = binary.getRight();
        const topLevel = binary.getParent()?.getParent() === file.source;

        if (left.getText() === 'module.exports') {
            if (op !== '=' || !topLevel) {
                return { withheld: 'configures module.exports conditionally' };
            }
            rootAssignments.push(right);
            continue;
        }

        if (Node.isPropertyAccessExpression(left)) {
            const target = left.getExpression().getText();
            if (target === 'module.exports' || target === 'exports') {
                propAssignments.push({ prop: left.getName(), value: right, topLevel });
                continue;
            }
        }

        if (Node.isElementAccessExpression(left)) {
            const target = left.getExpression().getText();
            if (target === 'module.exports' || target === 'exports') {
                hasUnknownMemberWrite = true;
            }
        }
    }

    if (rootAssignments.length === 0 && propAssignments.length === 0 && !hasUnknownMemberWrite) {
        return null;
    }
    if (hasUnknownMemberWrite) {
        return { withheld: 'assigns dynamic properties to module.exports' };
    }
    if (rootAssignments.length > 1 || (rootAssignments.length > 0 && propAssignments.length > 0)) {
        return { withheld: 'configures module.exports more than once' };
    }

    const [rootExpr] = rootAssignments;
    if (rootExpr) {
        return resolveConfigExpression(rootExpr, file, ctx, seen);
    }

    if (propAssignments.some((p) => !p.topLevel)) {
        return { withheld: 'configures exports conditionally' };
    }

    if (propAssignments.length === 1 && propAssignments[0]?.prop === 'default') {
        return resolveConfigExpression(propAssignments[0].value, file, ctx, seen);
    }

    let basePath: string | null = null;
    for (const { prop, value } of propAssignments) {
        if (prop === 'pageExtensions') {
            return {
                withheld: 'sets pageExtensions, so which files are route handlers is uncertain',
            };
        }
        if (prop !== 'basePath') continue;
        const resolved = resolveStringValue(value, file, ctx, seen);
        if (resolved === 'withheld') {
            return { withheld: 'sets basePath to a computed value' };
        }
        if (basePath !== null && basePath !== resolved) {
            return { withheld: 'sets basePath more than once' };
        }
        basePath = resolved;
    }
    return { basePath };
}

function referencesCommonJsExports(source: SourceFile): boolean {
    for (const id of source.getDescendantsOfKind(SyntaxKind.Identifier)) {
        const text = id.getText();
        if (text !== 'module' && text !== 'exports') continue;
        const parent = id.getParent();
        if (Node.isPropertyAccessExpression(parent) && parent.getNameNode() === id) continue;
        return true;
    }
    return false;
}

function resolveNamedExport(
    file: AdapterFile,
    exportName: string,
    ctx: ConfigContext,
    seen: Set<string>,
): ConfigRead {
    if (exportName === 'default') {
        return resolveDefaultExport(file, ctx, seen, false);
    }

    const visitKey = `${file.path}#export:${exportName}`;
    if (seen.has(visitKey)) {
        return { withheld: 'has a circular reference in Next.js config' };
    }
    const nextSeen = new Set(seen);
    nextSeen.add(visitKey);

    for (const stmt of file.source.getStatements()) {
        if (Node.isVariableStatement(stmt) && stmt.hasExportKeyword()) {
            for (const decl of stmt.getDeclarations()) {
                if (decl.getName() !== exportName) continue;
                if (isMutated(exportName, decl.getNameNode(), file.source)) {
                    return { withheld: 'mutates Next.js config after declaration' };
                }
                const init = decl.getInitializer();
                if (!init) {
                    return { withheld: `leaves "${exportName}" uninitialized in Next.js config` };
                }
                return resolveConfigExpression(init, file, ctx, nextSeen);
            }
        }
        if (Node.isFunctionDeclaration(stmt) && stmt.hasExportKeyword()) {
            if (stmt.getName() === exportName) {
                const nameNode = stmt.getNameNode();
                if (nameNode && isMutated(exportName, nameNode, file.source)) {
                    return { withheld: 'mutates Next.js config after declaration' };
                }
                return resolveFunctionConfig(stmt, file, ctx, nextSeen);
            }
        }
    }

    for (const decl of file.source.getExportDeclarations()) {
        const moduleSpecifier = decl.getModuleSpecifierValue();
        for (const specifier of decl.getNamedExports()) {
            const exportedName = specifier.getAliasNode()?.getText() ?? specifier.getName();
            if (exportedName !== exportName) continue;
            const localName = specifier.getName();
            if (moduleSpecifier !== undefined) {
                return resolveImportedExport(file.path, moduleSpecifier, localName, ctx, nextSeen);
            }
            return resolveIdentifier(localName, specifier, file, ctx, nextSeen);
        }
    }

    for (const decl of file.source.getExportDeclarations()) {
        const moduleSpecifier = decl.getModuleSpecifierValue();
        if (moduleSpecifier && decl.isNamespaceExport() && !decl.getNamespaceExport()) {
            const reexported = resolveImportedExport(
                file.path,
                moduleSpecifier,
                exportName,
                ctx,
                nextSeen,
            );
            if (!('withheld' in reexported)) return reexported;
        }
    }

    const cjs = readCommonJsDefault(file, ctx, nextSeen);
    if (cjs !== null && 'withheld' in cjs) {
        return cjs;
    }

    return { withheld: `exports no "${exportName}" binding in ${file.path}` };
}

function resolveConfigExpression(
    rawExpr: Expression,
    file: AdapterFile,
    ctx: ConfigContext,
    seen: Set<string>,
): ConfigRead {
    const expr = unwrapExpression(rawExpr);

    if (Node.isObjectLiteralExpression(expr)) {
        return readObjectLiteral(expr, file, ctx, seen);
    }

    if (Node.isIdentifier(expr)) {
        return resolveIdentifier(expr.getText(), expr, file, ctx, seen);
    }

    if (Node.isArrowFunction(expr) || Node.isFunctionExpression(expr)) {
        return resolveFunctionConfig(expr, file, ctx, seen);
    }

    if (Node.isPropertyAccessExpression(expr)) {
        return resolvePropertyAccess(expr.getExpression(), expr.getName(), file, ctx, seen);
    }

    if (Node.isCallExpression(expr)) {
        return resolveCallConfig(expr, file, ctx, seen);
    }

    if (Node.isConditionalExpression(expr)) {
        return mergeAlternativeConfigs(
            [
                resolveConfigExpression(expr.getWhenTrue(), file, ctx, seen),
                resolveConfigExpression(expr.getWhenFalse(), file, ctx, seen),
            ],
            'returns different basePath values conditionally',
        );
    }

    if (Node.isBinaryExpression(expr)) {
        const op = expr.getOperatorToken().getText();
        if (op === '??' || op === '||') {
            return mergeAlternativeConfigs(
                [
                    resolveConfigExpression(expr.getLeft(), file, ctx, seen),
                    resolveConfigExpression(expr.getRight(), file, ctx, seen),
                ],
                'returns different basePath values conditionally',
            );
        }
    }

    return { withheld: 'exports an unsupported Next.js config expression' };
}

function readObjectLiteral(
    obj: ObjectLiteralExpression,
    file: AdapterFile,
    ctx: ConfigContext,
    seen: Set<string>,
): ConfigRead {
    let basePath: string | null = null;
    let explicitBasePathCount = 0;

    for (const prop of obj.getProperties()) {
        if (Node.isSpreadAssignment(prop)) {
            const spread = resolveConfigExpression(prop.getExpression(), file, ctx, seen);
            if ('withheld' in spread) {
                return { withheld: 'spreads an unknown object into Next.js config' };
            }
            if (spread.basePath !== null) {
                basePath = spread.basePath;
            }
            continue;
        }

        if (Node.isShorthandPropertyAssignment(prop)) {
            const name = prop.getName();
            if (name === 'pageExtensions') {
                return {
                    withheld: 'sets pageExtensions, so which files are route handlers is uncertain',
                };
            }
            if (name === 'basePath') {
                explicitBasePathCount++;
                if (explicitBasePathCount > 1) {
                    return { withheld: 'sets basePath more than once' };
                }
                const resolved = resolveStringValue(prop.getNameNode(), file, ctx, seen);
                if (resolved === 'withheld') {
                    return { withheld: 'sets basePath from a variable' };
                }
                basePath = resolved;
            }
            continue;
        }

        if (Node.isPropertyAssignment(prop)) {
            const nameNode = prop.getNameNode();
            let name: string;
            if (Node.isComputedPropertyName(nameNode)) {
                const key = resolveStringValue(nameNode.getExpression(), file, ctx, seen);
                if (key === 'withheld' || key === null) {
                    return { withheld: 'uses a computed property in Next.js config' };
                }
                name = key;
            } else {
                name = prop.getName().replace(/^["']|["']$/g, '');
            }

            if (name === 'pageExtensions') {
                return {
                    withheld: 'sets pageExtensions, so which files are route handlers is uncertain',
                };
            }
            if (name !== 'basePath') continue;

            explicitBasePathCount++;
            if (explicitBasePathCount > 1) {
                return { withheld: 'sets basePath more than once' };
            }
            const init = prop.getInitializer();
            if (!init) {
                return { withheld: 'sets basePath to a computed value' };
            }
            const resolved = resolveStringValue(init, file, ctx, seen);
            if (resolved === 'withheld') {
                return { withheld: 'sets basePath to a computed value' };
            }
            basePath = resolved;
            continue;
        }

        if (
            Node.isMethodDeclaration(prop) ||
            Node.isGetAccessorDeclaration(prop) ||
            Node.isSetAccessorDeclaration(prop)
        ) {
            const name = prop.getName().replace(/^["']|["']$/g, '');
            if (name === 'pageExtensions') {
                return {
                    withheld: 'sets pageExtensions, so which files are route handlers is uncertain',
                };
            }
            if (name === 'basePath') {
                return { withheld: 'sets basePath to a computed value' };
            }
        }
    }

    return { basePath };
}

function resolveIdentifier(
    name: string,
    fromNode: Node,
    file: AdapterFile,
    ctx: ConfigContext,
    seen: Set<string>,
): ConfigRead {
    if (name === 'undefined') {
        return { basePath: null };
    }

    const visitKey = `${file.path}#id:${name}@${fromNode.getStart()}`;
    if (seen.has(visitKey)) {
        return { withheld: 'has a circular reference in Next.js config' };
    }
    const nextSeen = new Set(seen);
    nextSeen.add(visitKey);

    // Search enclosing lexical blocks before top-level statements and imports.
    let block = fromNode.getFirstAncestorByKind(SyntaxKind.Block);
    while (block) {
        const local = lookupInStatements(block.getStatements(), name, file, ctx, nextSeen);
        if (local !== null) return local;
        block = block.getFirstAncestorByKind(SyntaxKind.Block);
    }

    const topLevel = lookupInStatements(file.source.getStatements(), name, file, ctx, nextSeen);
    if (topLevel !== null) return topLevel;

    for (const decl of file.source.getImportDeclarations()) {
        const moduleSpecifier = decl.getModuleSpecifierValue();
        const defaultImport = decl.getDefaultImport();
        if (defaultImport && defaultImport.getText() === name) {
            return resolveImportedExport(file.path, moduleSpecifier, 'default', ctx, nextSeen);
        }
        for (const specifier of decl.getNamedImports()) {
            const localName = specifier.getAliasNode()?.getText() ?? specifier.getName();
            if (localName === name) {
                return resolveImportedExport(
                    file.path,
                    moduleSpecifier,
                    specifier.getName(),
                    ctx,
                    nextSeen,
                );
            }
        }
        const namespaceImport = decl.getNamespaceImport();
        if (namespaceImport && namespaceImport.getText() === name) {
            return resolveImportedExport(file.path, moduleSpecifier, 'default', ctx, nextSeen);
        }
    }

    return { withheld: `references unknown identifier "${name}" in Next.js config` };
}

function lookupInStatements(
    statements: readonly Node[],
    name: string,
    file: AdapterFile,
    ctx: ConfigContext,
    seen: Set<string>,
): ConfigRead | null {
    for (const stmt of statements) {
        if (Node.isVariableStatement(stmt)) {
            for (const decl of stmt.getDeclarations()) {
                if (decl.getName() !== name) continue;
                if (isMutated(name, decl.getNameNode(), file.source)) {
                    return { withheld: 'mutates Next.js config after declaration' };
                }
                const init = decl.getInitializer();
                if (!init) {
                    return { withheld: `leaves "${name}" uninitialized in Next.js config` };
                }
                return resolveConfigExpression(init, file, ctx, seen);
            }
        }
        if (Node.isFunctionDeclaration(stmt) && stmt.getName() === name) {
            const nameNode = stmt.getNameNode();
            if (nameNode && isMutated(name, nameNode, file.source)) {
                return { withheld: 'mutates Next.js config after declaration' };
            }
            return resolveFunctionConfig(stmt, file, ctx, seen);
        }
    }
    return null;
}

function resolvePropertyAccess(
    targetExpr: Expression,
    propertyName: string,
    file: AdapterFile,
    ctx: ConfigContext,
    seen: Set<string>,
): ConfigRead {
    const target = unwrapExpression(targetExpr);
    if (Node.isIdentifier(target)) {
        const nsName = target.getText();
        for (const decl of file.source.getImportDeclarations()) {
            const ns = decl.getNamespaceImport();
            if (ns && ns.getText() === nsName) {
                return resolveImportedExport(
                    file.path,
                    decl.getModuleSpecifierValue(),
                    propertyName,
                    ctx,
                    seen,
                );
            }
        }
    }

    const resolvedTarget = resolveObjectNode(target, file, ctx, seen);
    if (resolvedTarget) {
        const prop = resolvedTarget.obj.getProperty(propertyName);
        if (prop && Node.isPropertyAssignment(prop) && prop.getInitializer()) {
            return resolveConfigExpression(prop.getInitializer()!, resolvedTarget.file, ctx, seen);
        }
    }

    return { withheld: 'reads Next.js config from a dynamic property' };
}

function resolveObjectNode(
    rawExpr: Expression,
    file: AdapterFile,
    ctx: ConfigContext,
    seen: Set<string>,
): { obj: ObjectLiteralExpression; file: AdapterFile } | null {
    const expr = unwrapExpression(rawExpr);
    if (Node.isObjectLiteralExpression(expr)) {
        return { obj: expr, file };
    }
    if (Node.isIdentifier(expr)) {
        const name = expr.getText();
        for (const stmt of file.source.getStatements()) {
            if (!Node.isVariableStatement(stmt)) continue;
            for (const decl of stmt.getDeclarations()) {
                if (decl.getName() !== name) continue;
                if (isMutated(name, decl.getNameNode(), file.source)) return null;
                const init = decl.getInitializer();
                if (!init) return null;
                const unwrapped = unwrapExpression(init);
                if (Node.isObjectLiteralExpression(unwrapped)) {
                    return { obj: unwrapped, file };
                }
            }
        }
    }
    return null;
}

function resolveCallConfig(
    call: CallExpression,
    file: AdapterFile,
    ctx: ConfigContext,
    seen: Set<string>,
): ConfigRead {
    const callee = unwrapExpression(call.getExpression());
    const args = call.getArguments();

    if (Node.isIdentifier(callee) && callee.getText() === 'require') {
        const [first] = args;
        if (
            args.length === 1 &&
            first &&
            (Node.isStringLiteral(first) || Node.isNoSubstitutionTemplateLiteral(first))
        ) {
            return resolveImportedExport(file.path, first.getLiteralValue(), 'default', ctx, seen);
        }
        return { withheld: 'loads Next.js config with a dynamic require()' };
    }

    if (
        Node.isPropertyAccessExpression(callee) &&
        callee.getExpression().getText() === 'Object' &&
        callee.getName() === 'assign'
    ) {
        if (args.length === 0) {
            return { withheld: 'builds Next.js config with empty Object.assign()' };
        }
        let basePath: string | null = null;
        for (const arg of args) {
            if (!Node.isExpression(arg)) {
                return { withheld: 'builds Next.js config with spread in Object.assign()' };
            }
            const part = resolveConfigExpression(arg, file, ctx, seen);
            if ('withheld' in part) {
                return {
                    withheld:
                        'builds Next.js config with Object.assign(), whose settings are unknown',
                };
            }
            if (part.basePath !== null) {
                basePath = part.basePath;
            }
        }
        return { basePath };
    }

    // Zero-argument local factory functions (e.g., `export default createConfig()`).
    if (args.length === 0 && Node.isIdentifier(callee)) {
        const resolved = findLocalFunction(callee.getText(), call, file.source);
        if (resolved) {
            if ('withheld' in resolved) return resolved;
            return resolveFunctionConfig(resolved.fn, file, ctx, seen);
        }
    }

    const calleeName = callee.getText();
    return {
        withheld: `builds Next.js config with ${calleeName}(), whose resulting settings are unknown`,
    };
}

type LocalFunctionLookup =
    { fn: FunctionDeclaration | ArrowFunction | FunctionExpression } | { withheld: string };

function findLocalFunction(
    name: string,
    fromNode: Node,
    source: SourceFile,
): LocalFunctionLookup | null {
    const unknownBinding = {
        withheld: `builds Next.js config with ${name}(), whose resulting settings are unknown`,
    };

    let current: Node | undefined = fromNode.getParent();
    while (current) {
        if (Node.isBlock(current)) {
            const local = lookupFunctionInStatements(current.getStatements(), name, source);
            if (local) return local;
        } else if (Node.isCaseClause(current) || Node.isDefaultClause(current)) {
            const local = lookupFunctionInStatements(current.getStatements(), name, source);
            if (local) return local;
        } else if (
            Node.isFunctionDeclaration(current) ||
            Node.isFunctionExpression(current) ||
            Node.isArrowFunction(current) ||
            Node.isMethodDeclaration(current) ||
            Node.isGetAccessorDeclaration(current) ||
            Node.isSetAccessorDeclaration(current) ||
            Node.isConstructorDeclaration(current)
        ) {
            for (const param of current.getParameters()) {
                if (bindingHasName(param.getNameNode(), name, fromNode)) {
                    return unknownBinding;
                }
            }
            if (Node.isFunctionExpression(current) && current.getName() === name) {
                const nameNode = current.getNameNode();
                if (nameNode && isMutated(name, nameNode, source)) {
                    return {
                        withheld: `reassigns Next.js config factory "${name}" after declaration`,
                    };
                }
                return { fn: current };
            }
            if (Node.isClassExpression(current) && current.getName() === name) {
                return unknownBinding;
            }
        } else if (Node.isCatchClause(current)) {
            const varDecl = current.getVariableDeclaration();
            if (varDecl && bindingHasName(varDecl.getNameNode(), name, fromNode)) {
                return unknownBinding;
            }
        } else if (
            Node.isForStatement(current) ||
            Node.isForInStatement(current) ||
            Node.isForOfStatement(current)
        ) {
            const init = current.getInitializer();
            if (init && Node.isVariableDeclarationList(init)) {
                for (const decl of init.getDeclarations()) {
                    if (bindingHasName(decl.getNameNode(), name, fromNode)) {
                        return unknownBinding;
                    }
                }
            }
        }
        current = current.getParent();
    }

    return lookupFunctionInStatements(source.getStatements(), name, source);
}

function lookupFunctionInStatements(
    statements: readonly Node[],
    name: string,
    source: SourceFile,
): LocalFunctionLookup | null {
    for (const stmt of statements) {
        if (Node.isFunctionDeclaration(stmt) && stmt.getName() === name) {
            const nameNode = stmt.getNameNode();
            if (nameNode && isMutated(name, nameNode, source)) {
                return {
                    withheld: `reassigns Next.js config factory "${name}" after declaration`,
                };
            }
            return { fn: stmt };
        }
        if (Node.isVariableStatement(stmt)) {
            for (const decl of stmt.getDeclarations()) {
                if (decl.getName() !== name) continue;
                if (isMutated(name, decl.getNameNode(), source)) {
                    return {
                        withheld: `reassigns Next.js config factory "${name}" after declaration`,
                    };
                }
                const init = decl.getInitializer();
                if (!init) {
                    return {
                        withheld: `builds Next.js config with ${name}(), whose resulting settings are unknown`,
                    };
                }
                const unwrapped = unwrapExpression(init);
                if (Node.isArrowFunction(unwrapped) || Node.isFunctionExpression(unwrapped)) {
                    return { fn: unwrapped };
                }
                return {
                    withheld: `builds Next.js config with ${name}(), whose resulting settings are unknown`,
                };
            }
        }
    }
    return null;
}

function resolveFunctionConfig(
    fn: ArrowFunction | FunctionExpression | FunctionDeclaration,
    file: AdapterFile,
    ctx: ConfigContext,
    seen: Set<string>,
): ConfigRead {
    const visitKey = `${file.path}#fn:${fn.getStart()}`;
    if (seen.has(visitKey)) {
        return { withheld: 'has a circular function call in Next.js config' };
    }
    const nextSeen = new Set(seen);
    nextSeen.add(visitKey);

    const body = fn.getBody();
    if (!body) {
        return { withheld: 'config function has no body' };
    }
    if (!Node.isBlock(body)) {
        if (!Node.isExpression(body)) {
            return { withheld: 'config function has unsupported body' };
        }
        return resolveConfigExpression(body, file, ctx, nextSeen);
    }

    const returns = directReturnStatements(fn);
    if (returns.length === 0) {
        return { withheld: 'config function has no return value' };
    }

    const outcomes: ConfigRead[] = [];
    for (const ret of returns) {
        const expr = ret.getExpression();
        if (!expr) {
            return { withheld: 'config function returns undefined' };
        }
        outcomes.push(resolveConfigExpression(expr, file, ctx, nextSeen));
    }

    return mergeAlternativeConfigs(outcomes, 'returns different basePath values conditionally');
}

function directReturnStatements(
    fn: ArrowFunction | FunctionExpression | FunctionDeclaration,
): ReturnStatement[] {
    const body = fn.getBody();
    if (!body || !Node.isBlock(body)) return [];
    return body.getDescendantsOfKind(SyntaxKind.ReturnStatement).filter((ret) => {
        const owner = ret.getFirstAncestor(
            (a) =>
                Node.isFunctionDeclaration(a) ||
                Node.isFunctionExpression(a) ||
                Node.isArrowFunction(a) ||
                Node.isMethodDeclaration(a) ||
                Node.isGetAccessorDeclaration(a),
        );
        return owner === fn;
    });
}

function mergeAlternativeConfigs(
    outcomes: readonly ConfigRead[],
    conflictReason: string,
): ConfigRead {
    const [first, ...rest] = outcomes;
    if (!first) return { withheld: conflictReason };
    if ('withheld' in first) return first;
    for (const next of rest) {
        if ('withheld' in next) return next;
        if (next.basePath !== first.basePath) {
            return { withheld: conflictReason };
        }
    }
    return first;
}

function resolveStringValue(
    rawExpr: Expression,
    file: AdapterFile,
    ctx: ConfigContext,
    seen: Set<string>,
): string | null | 'withheld' {
    const expr = unwrapExpression(rawExpr);
    if (Node.isStringLiteral(expr) || Node.isNoSubstitutionTemplateLiteral(expr)) {
        return expr.getLiteralValue();
    }
    if (Node.isIdentifier(expr)) {
        const name = expr.getText();
        if (name === 'undefined') return null;

        const visitKey = `${file.path}#str:${name}@${expr.getStart()}`;
        if (seen.has(visitKey)) return 'withheld';
        const nextSeen = new Set(seen);
        nextSeen.add(visitKey);

        for (const stmt of file.source.getStatements()) {
            if (!Node.isVariableStatement(stmt)) continue;
            for (const decl of stmt.getDeclarations()) {
                if (decl.getName() !== name) continue;
                if (isMutated(name, decl.getNameNode(), file.source)) return 'withheld';
                const init = decl.getInitializer();
                if (!init) return 'withheld';
                return resolveStringValue(init, file, ctx, nextSeen);
            }
        }

        for (const decl of file.source.getImportDeclarations()) {
            const moduleSpecifier = decl.getModuleSpecifierValue();
            for (const specifier of decl.getNamedImports()) {
                const localName = specifier.getAliasNode()?.getText() ?? specifier.getName();
                if (localName !== name) continue;
                const target = resolveRelativeModule(file.path, moduleSpecifier, ctx);
                if (target.status !== 'found') return 'withheld';
                return resolveImportedString(target.file, specifier.getName(), ctx, nextSeen);
            }
        }
    }
    return 'withheld';
}

function resolveImportedString(
    file: AdapterFile,
    exportName: string,
    ctx: ConfigContext,
    seen: Set<string>,
): string | null | 'withheld' {
    for (const stmt of file.source.getStatements()) {
        if (!Node.isVariableStatement(stmt) || !stmt.hasExportKeyword()) continue;
        for (const decl of stmt.getDeclarations()) {
            if (decl.getName() !== exportName) continue;
            if (isMutated(exportName, decl.getNameNode(), file.source)) return 'withheld';
            const init = decl.getInitializer();
            if (!init) return 'withheld';
            return resolveStringValue(init, file, ctx, seen);
        }
    }
    return 'withheld';
}

function resolveImportedExport(
    fromPath: string,
    specifier: string,
    exportName: string,
    ctx: ConfigContext,
    seen: Set<string>,
): ConfigRead {
    if (!specifier.startsWith('./') && !specifier.startsWith('../')) {
        return {
            withheld: `imports Next.js config from "${specifier}", which cannot be resolved`,
        };
    }

    const target = resolveRelativeModule(fromPath, specifier, ctx);
    if (target.status === 'outside') {
        return {
            withheld: `imports Next.js config from "${specifier}", which is outside the project`,
        };
    }
    if (target.status === 'unparsed') {
        return {
            withheld: `imports Next.js config from ${target.path}, which couldn't be parsed`,
        };
    }
    if (target.status === 'missing') {
        return {
            withheld: `imports Next.js config from "${specifier}", which cannot be read`,
        };
    }

    return resolveNamedExport(target.file, exportName, ctx, seen);
}

type ModuleResolution =
    | { status: 'found'; file: AdapterFile }
    | { status: 'unparsed'; path: string }
    | { status: 'missing' }
    | { status: 'outside' };

function resolveRelativeModule(
    fromPath: string,
    specifier: string,
    ctx: ConfigContext,
): ModuleResolution {
    const baseDir = fromPath.includes('/') ? fromPath.slice(0, fromPath.lastIndexOf('/')) : '';
    const raw = baseDir ? `${baseDir}/${specifier}` : specifier;
    const stack: string[] = [];

    for (const segment of raw.split('/')) {
        if (segment === '' || segment === '.') continue;
        if (segment === '..') {
            if (stack.length === 0) return { status: 'outside' };
            stack.pop();
        } else {
            stack.push(segment);
        }
    }

    const normalized = stack.join('/');
    if (normalized === '') return { status: 'missing' };

    const candidates: string[] = [normalized];
    for (const [jsExt, tsExts] of Object.entries(TS_EXTENSION_FOR_JS)) {
        if (normalized.endsWith(jsExt)) {
            const stem = normalized.slice(0, -jsExt.length);
            for (const tsExt of tsExts) candidates.push(`${stem}${tsExt}`);
        }
    }
    for (const ext of MODULE_EXTENSIONS) {
        candidates.push(`${normalized}${ext}`);
    }
    for (const ext of MODULE_EXTENSIONS) {
        candidates.push(`${normalized}/index${ext}`);
    }

    for (const candidate of candidates) {
        const found = ctx.fileByPath.get(candidate);
        if (found) return { status: 'found', file: found };
        if (ctx.unparsedSet.has(candidate)) return { status: 'unparsed', path: candidate };
    }

    return { status: 'missing' };
}

function isMutated(name: string, declarationNode: Node, source: SourceFile): boolean {
    const declSymbol = declarationNode.getSymbol();

    for (const id of source.getDescendantsOfKind(SyntaxKind.Identifier)) {
        if (id === declarationNode || id.getText() !== name) continue;
        if (declSymbol) {
            if (id.getSymbol() !== declSymbol) continue;
        } else if (!refersToDeclaration(id, declarationNode, name)) {
            continue;
        }

        if (isDestructuringAssignmentTarget(id)) return true;

        let current: Node = id;
        let parent = current.getParent();

        while (parent) {
            if (
                (Node.isPropertyAccessExpression(parent) && parent.getExpression() === current) ||
                (Node.isElementAccessExpression(parent) && parent.getExpression() === current) ||
                Node.isParenthesizedExpression(parent) ||
                Node.isAsExpression(parent) ||
                Node.isSatisfiesExpression(parent) ||
                Node.isTypeAssertion(parent) ||
                Node.isNonNullExpression(parent)
            ) {
                current = parent;
                parent = current.getParent();
                continue;
            }
            break;
        }

        if (!parent) continue;
        if (Node.isDeleteExpression(parent)) return true;
        if (
            (Node.isPrefixUnaryExpression(parent) || Node.isPostfixUnaryExpression(parent)) &&
            (parent.getOperatorToken() === SyntaxKind.PlusPlusToken ||
                parent.getOperatorToken() === SyntaxKind.MinusMinusToken)
        ) {
            return true;
        }
        if (
            Node.isVariableDeclaration(parent) &&
            parent.getNameNode() === current &&
            parent.getInitializer() !== undefined
        ) {
            return true;
        }
        if (Node.isBinaryExpression(parent) && parent.getLeft() === current) {
            const op = parent.getOperatorToken().getText();
            if (ASSIGNMENT_OPERATORS.has(op)) return true;
        }
        if (
            current === id &&
            Node.isCallExpression(parent) &&
            parent.getArguments()[0] === id &&
            (parent.getExpression().getText() === 'Object.assign' ||
                parent.getExpression().getText() === 'Object.defineProperty' ||
                parent.getExpression().getText() === 'Object.defineProperties')
        ) {
            return true;
        }
    }
    return false;
}

function isDestructuringAssignmentTarget(id: Identifier): boolean {
    let current: Node = id;
    let parent = current.getParent();
    let inPattern = false;

    while (parent) {
        if (
            Node.isParenthesizedExpression(parent) ||
            Node.isAsExpression(parent) ||
            Node.isSatisfiesExpression(parent) ||
            Node.isTypeAssertion(parent) ||
            Node.isNonNullExpression(parent)
        ) {
            current = parent;
            parent = current.getParent();
            continue;
        }
        if (Node.isShorthandPropertyAssignment(parent) && parent.getNameNode() === current) {
            inPattern = true;
            current = parent;
            parent = current.getParent();
            continue;
        }
        if (Node.isPropertyAssignment(parent) && parent.getInitializer() === current) {
            inPattern = true;
            current = parent;
            parent = current.getParent();
            continue;
        }
        if (Node.isSpreadAssignment(parent) && parent.getExpression() === current) {
            inPattern = true;
            current = parent;
            parent = current.getParent();
            continue;
        }
        if (Node.isSpreadElement(parent) && parent.getExpression() === current) {
            inPattern = true;
            current = parent;
            parent = current.getParent();
            continue;
        }
        if (Node.isObjectLiteralExpression(parent) || Node.isArrayLiteralExpression(parent)) {
            inPattern = true;
            current = parent;
            parent = current.getParent();
            continue;
        }
        break;
    }

    return (
        inPattern &&
        parent !== undefined &&
        Node.isBinaryExpression(parent) &&
        parent.getLeft() === current &&
        parent.getOperatorToken().getText() === '='
    );
}

function refersToDeclaration(id: Identifier, declarationNode: Node, name: string): boolean {
    const parent = id.getParent();
    if (!parent) return false;
    if (Node.isPropertyAccessExpression(parent) && parent.getNameNode() === id) return false;
    if (Node.isPropertyAssignment(parent) && parent.getNameNode() === id) return false;
    if (
        (Node.isMethodDeclaration(parent) ||
            Node.isGetAccessorDeclaration(parent) ||
            Node.isSetAccessorDeclaration(parent) ||
            Node.isFunctionDeclaration(parent) ||
            Node.isClassDeclaration(parent) ||
            Node.isParameterDeclaration(parent) ||
            Node.isBindingElement(parent) ||
            Node.isVariableDeclaration(parent)) &&
        parent.getNameNode() === id
    ) {
        return false;
    }

    const targetScope = declarationScope(declarationNode);
    if (!targetScope) return false;

    let current: Node | undefined = id.getParent();
    while (current) {
        if (declaresLocalBinding(current, name, declarationNode)) {
            return current === targetScope;
        }
        if (current === targetScope) {
            return true;
        }
        current = current.getParent();
    }
    return false;
}

function declarationScope(declarationNode: Node): Node | undefined {
    const declList = declarationNode.getFirstAncestorByKind(SyntaxKind.VariableDeclarationList);
    const isVar = declList?.getDeclarationKind() === VariableDeclarationKind.Var;
    return declarationNode.getFirstAncestor((node) =>
        isVar ? isFunctionLikeScope(node) : isLexicalScope(node),
    );
}

function isFunctionLikeScope(node: Node): boolean {
    return (
        Node.isSourceFile(node) ||
        Node.isFunctionDeclaration(node) ||
        Node.isFunctionExpression(node) ||
        Node.isArrowFunction(node) ||
        Node.isMethodDeclaration(node) ||
        Node.isGetAccessorDeclaration(node) ||
        Node.isSetAccessorDeclaration(node) ||
        Node.isConstructorDeclaration(node) ||
        Node.isModuleBlock(node)
    );
}

function isLexicalScope(node: Node): boolean {
    return (
        isFunctionLikeScope(node) ||
        Node.isBlock(node) ||
        Node.isCaseBlock(node) ||
        Node.isForStatement(node) ||
        Node.isForInStatement(node) ||
        Node.isForOfStatement(node)
    );
}

function declaresLocalBinding(scope: Node, name: string, excludeNode: Node): boolean {
    if (
        Node.isFunctionDeclaration(scope) ||
        Node.isFunctionExpression(scope) ||
        Node.isArrowFunction(scope) ||
        Node.isMethodDeclaration(scope) ||
        Node.isGetAccessorDeclaration(scope) ||
        Node.isSetAccessorDeclaration(scope) ||
        Node.isConstructorDeclaration(scope)
    ) {
        for (const param of scope.getParameters()) {
            if (bindingHasName(param.getNameNode(), name, excludeNode)) return true;
        }
        if (
            (Node.isFunctionExpression(scope) || Node.isClassExpression(scope)) &&
            scope.getNameNode() !== excludeNode &&
            scope.getName() === name
        ) {
            return true;
        }
    }

    if (Node.isCatchClause(scope)) {
        const varDecl = scope.getVariableDeclaration();
        if (varDecl && bindingHasName(varDecl.getNameNode(), name, excludeNode)) return true;
    }

    if (
        Node.isForStatement(scope) ||
        Node.isForInStatement(scope) ||
        Node.isForOfStatement(scope)
    ) {
        const init = scope.getInitializer();
        if (init && Node.isVariableDeclarationList(init)) {
            for (const decl of init.getDeclarations()) {
                if (bindingHasName(decl.getNameNode(), name, excludeNode)) return true;
            }
        }
    }

    if (Node.isCaseBlock(scope)) {
        for (const clause of scope.getClauses()) {
            if (statementsDeclareBinding(clause.getStatements(), name, excludeNode)) {
                return true;
            }
        }
    }

    if (Node.isBlock(scope) || Node.isModuleBlock(scope) || Node.isSourceFile(scope)) {
        if (statementsDeclareBinding(scope.getStatements(), name, excludeNode)) {
            return true;
        }
    }

    return false;
}

function statementsDeclareBinding(
    statements: readonly Node[],
    name: string,
    excludeNode: Node,
): boolean {
    for (const stmt of statements) {
        if (Node.isVariableStatement(stmt)) {
            for (const decl of stmt.getDeclarations()) {
                if (bindingHasName(decl.getNameNode(), name, excludeNode)) return true;
            }
        } else if (
            (Node.isFunctionDeclaration(stmt) ||
                Node.isClassDeclaration(stmt) ||
                Node.isEnumDeclaration(stmt)) &&
            stmt.getNameNode() !== excludeNode &&
            stmt.getName() === name
        ) {
            return true;
        }
    }
    return false;
}

function bindingHasName(nameNode: Node, name: string, excludeNode: Node): boolean {
    if (Node.isIdentifier(nameNode)) {
        return nameNode !== excludeNode && nameNode.getText() === name;
    }
    if (Node.isObjectBindingPattern(nameNode) || Node.isArrayBindingPattern(nameNode)) {
        for (const element of nameNode.getElements()) {
            if (
                Node.isBindingElement(element) &&
                bindingHasName(element.getNameNode(), name, excludeNode)
            ) {
                return true;
            }
        }
    }
    return false;
}

function unwrapExpression(expr: Expression): Expression {
    let current = expr;
    while (true) {
        if (
            Node.isParenthesizedExpression(current) ||
            Node.isAsExpression(current) ||
            Node.isSatisfiesExpression(current) ||
            Node.isTypeAssertion(current) ||
            Node.isNonNullExpression(current)
        ) {
            current = current.getExpression();
            continue;
        }
        return current;
    }
}

function exportedMethods(source: SourceFile): {
    methods: { method: string; line: number }[];
    starExport: number | null;
} {
    const methods = new Map<string, number>();
    const add = (name: string, line: number) => {
        if (HTTP_METHODS.has(name) && !methods.has(name)) methods.set(name, line);
    };
    let starExport: number | null = null;

    for (const statement of source.getStatements()) {
        // A default export named GET is still the default export, not GET.
        const exported =
            Node.isExportable(statement) &&
            statement.hasExportKeyword() &&
            !statement.hasDefaultKeyword();
        if (Node.isFunctionDeclaration(statement) && exported) {
            const name = statement.getName();
            if (name) add(name, statement.getStartLineNumber());
        } else if (Node.isVariableStatement(statement) && exported) {
            // `export const GET = …` and `export const { GET, POST } = handlers`.
            for (const declaration of statement.getDeclarations()) {
                const binding = declaration.getNameNode();
                if (Node.isIdentifier(binding)) {
                    add(binding.getText(), declaration.getStartLineNumber());
                } else if (Node.isObjectBindingPattern(binding)) {
                    for (const element of binding.getElements()) {
                        add(element.getName(), element.getStartLineNumber());
                    }
                }
            }
        } else if (Node.isExportDeclaration(statement)) {
            // `export { handler as GET }`, with or without a module specifier.
            if (statement.isNamespaceExport() && !statement.getNamespaceExport()) {
                starExport ??= statement.getStartLineNumber();
                continue;
            }
            for (const specifier of statement.getNamedExports()) {
                add(
                    specifier.getAliasNode()?.getText() ?? specifier.getName(),
                    specifier.getStartLineNumber(),
                );
            }
        }
    }
    return { methods: [...methods].map(([method, line]) => ({ method, line })), starExport };
}
