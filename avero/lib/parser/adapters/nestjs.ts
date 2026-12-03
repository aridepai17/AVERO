import {
    Node,
    SyntaxKind,
    type Decorator,
    type Expression,
    type Identifier,
    type SourceFile,
} from 'ts-morph';
import type { Role } from '../../roles.ts';
import { toolConventions, toolRole } from './conventions.ts';
import type { FrameworkAdapter, ProjectFiles, RouteReport } from './types.ts';

// NestJS names a file for what it holds — users.controller.ts,
// users.service.ts — which is the suffix its CLI generates. Routes are
// assembled from the controller's decorator and the method's together, plus a
// global prefix if the bootstrap sets one.

const SUFFIX_ROLES: Record<string, Role> = {
    controller: 'controller',
    resolver: 'resolver',
    gateway: 'gateway',
    service: 'service',
    module: 'module',
    entity: 'entity',
    dto: 'dto',
    repository: 'repository',
    middleware: 'middleware',
    guard: 'guard',
    interceptor: 'interceptor',
    pipe: 'pipe',
    filter: 'filter',
};
const SUFFIX = new RegExp(`\\.(${Object.keys(SUFFIX_ROLES).join('|')})\\.[cm]?[jt]s$`);

// The route decorators @nestjs/common exports, and the method each one maps.
const METHOD_DECORATORS: Record<string, string> = {
    Get: 'GET',
    Post: 'POST',
    Put: 'PUT',
    Delete: 'DELETE',
    Patch: 'PATCH',
    Options: 'OPTIONS',
    Head: 'HEAD',
    Search: 'SEARCH',
    All: 'ALL',
};

export const nestjsAdapter: FrameworkAdapter = {
    name: 'NestJS',
    detect: (project) => project.dependencies.has('@nestjs/core'),
    // Where the Nest CLI compiles to. Some repositories commit it, and walking it
    // would count every controller twice.
    excludeDirectory: (dir) => (dir === 'dist' ? 'NestJS build output' : null),
    reachedBy: toolConventions,
    roleOf(file) {
        const suffix = SUFFIX.exec(file.path.slice(file.path.lastIndexOf('/') + 1));
        return (suffix?.[1] ? SUFFIX_ROLES[suffix[1]] : undefined) ?? toolRole(file.path);
    },
    routes: nestRoutes,
};

function nestRoutes({ files, unparsed }: ProjectFiles): RouteReport {
    const report: RouteReport = { routes: [], omitted: [], withheld: null };
    const withhold = (reason: string): RouteReport => ({ ...report, withheld: reason });

    // Anything that changes every pattern from outside the controllers has to be
    // known before any single pattern is.
    if (unparsed.length > 0) {
        return withhold(
            `${unparsed.length} file${unparsed.length === 1 ? " wasn't" : "s weren't"} parsed, and one could set a global prefix`,
        );
    }
    let bootstraps = 0;
    const prefixes: { path: string; value: string | null; hasOptions: boolean }[] = [];
    for (const { path, source } of files) {
        for (const call of source.getDescendantsOfKind(SyntaxKind.CallExpression)) {
            const callee = call.getExpression();
            if (!Node.isPropertyAccessExpression(callee)) continue;
            const name = callee.getName();
            if (name === 'enableVersioning') {
                return withhold(`${path} enables versioning, which can add a version to any path`);
            }
            if (name === 'create' && callee.getExpression().getText() === 'NestFactory')
                bootstraps++;
            if (name === 'setGlobalPrefix') {
                const [first, ...rest] = call.getArguments();
                prefixes.push({
                    path,
                    value: first ? literalString(first) : null,
                    hasOptions: rest.length > 0,
                });
            }
        }
        if (usesRouterModule(source)) {
            return withhold(`${path} uses RouterModule, which prefixes whole modules`);
        }
    }
    let prefix = '';
    if (prefixes.length > 0) {
        const [only, ...more] = prefixes;
        if (!only || more.length > 0) return withhold('setGlobalPrefix is called more than once');
        if (bootstraps !== 1) {
            return withhold(
                `setGlobalPrefix is called, but there are ${bootstraps} bootstraps it could apply to`,
            );
        }
        if (only.value === null) {
            return withhold(`${only.path} sets the global prefix to a computed value`);
        }
        if (only.hasOptions) {
            return withhold(`${only.path} excludes some routes from the global prefix`);
        }
        prefix = only.value;
    }

    const seenRoutes = new Set<string>();

    for (const { path, source } of files) {
        const common = importsFrom(source, '@nestjs/common');
        const decoratorName = (d: Decorator): string | undefined => {
            const call = d.getCallExpression();
            const callee = call?.getExpression();
            return callee && Node.isIdentifier(callee) ? common.get(callee.getText()) : undefined;
        };

        for (const cls of source.getClasses()) {
            const controller = cls.getDecorators().find((d) => decoratorName(d) === 'Controller');
            if (!controller) continue;
            const bases = controllerPaths(controller);
            if (typeof bases === 'string') {
                report.omitted.push({ path, line: controller.getStartLineNumber(), reason: bases });
                continue;
            }
            for (const method of cls.getMethods()) {
                for (const decorator of method.getDecorators()) {
                    const name = decoratorName(decorator);
                    const verb = name === undefined ? undefined : METHOD_DECORATORS[name];
                    if (!verb) continue;
                    const line = decorator.getStartLineNumber();
                    const own = pathArgument(decorator.getArguments()[0]);
                    if (own === null) {
                        report.omitted.push({
                            path,
                            line,
                            reason: `@${name}() is given a path that isn't a string literal`,
                        });
                        continue;
                    }
                    for (const base of bases) {
                        for (const tail of own) {
                            const pattern = joinPath([prefix, base, tail]);
                            const key = `${path}\0${verb}\0${pattern}`;
                            if (seenRoutes.has(key)) continue;
                            seenRoutes.add(key);
                            report.routes.push({
                                path,
                                method: verb,
                                pattern,
                                line,
                            });
                        }
                    }
                }
            }
        }
    }
    return report;
}

/**
 * True when the file imports RouterModule from @nestjs/core (named, namespace,
 * default, re-exported, or required), or accesses a @nestjs/core namespace in a
 * way that cannot be statically resolved away from RouterModule.
 */
function usesRouterModule(source: SourceFile): boolean {
    if ([...importsFrom(source, '@nestjs/core').values()].includes('RouterModule')) {
        return true;
    }

    for (const declaration of source.getImportDeclarations()) {
        if (declaration.isTypeOnly() || declaration.getModuleSpecifierValue() !== '@nestjs/core') {
            continue;
        }
        const namespaceImport = declaration.getNamespaceImport();
        if (namespaceImport && isRouterModuleBinding(source, namespaceImport)) {
            return true;
        }
        const defaultImport = declaration.getDefaultImport();
        if (defaultImport && isRouterModuleBinding(source, defaultImport)) {
            return true;
        }
    }

    for (const declaration of source.getExportDeclarations()) {
        if (declaration.isTypeOnly() || declaration.getModuleSpecifierValue() !== '@nestjs/core') {
            continue;
        }
        if (declaration.isNamespaceExport()) return true;
        for (const specifier of declaration.getNamedExports()) {
            if (!specifier.isTypeOnly() && specifier.getName() === 'RouterModule') {
                return true;
            }
        }
    }

    for (const call of source.getDescendantsOfKind(SyntaxKind.CallExpression)) {
        const callee = call.getExpression();
        if (!Node.isIdentifier(callee) || callee.getText() !== 'require') continue;
        const [first] = call.getArguments();
        if (!first || literalString(first) !== '@nestjs/core') continue;
        if (isRouterModuleExpression(source, call)) return true;
    }

    return false;
}

function isRouterModuleBinding(source: SourceFile, declarationId: Identifier): boolean {
    const name = declarationId.getText();
    const declSymbol = declarationId.getSymbol();

    for (const id of source.getDescendantsOfKind(SyntaxKind.Identifier)) {
        if (id === declarationId || id.getText() !== name) continue;
        if (declSymbol && id.getSymbol() !== declSymbol) continue;
        const parent = id.getParent();
        if (Node.isPropertyAccessExpression(parent) && parent.getNameNode() === id) continue;
        if (Node.isPropertyAssignment(parent) && parent.getNameNode() === id) continue;
        if (isRouterModuleExpression(source, id)) return true;
    }
    return false;
}

function isRouterModuleExpression(source: SourceFile, expr: Expression): boolean {
    if (isTypeOnlyContext(expr)) return false;

    let current: Expression = expr;
    while (
        current.getParent() &&
        (Node.isParenthesizedExpression(current.getParent()) ||
            Node.isAsExpression(current.getParent()) ||
            Node.isSatisfiesExpression(current.getParent()) ||
            Node.isTypeAssertion(current.getParent()) ||
            Node.isNonNullExpression(current.getParent()))
    ) {
        current = current.getParent() as Expression;
    }

    const parent = current.getParent();
    if (!parent) return true;

    if (Node.isPropertyAccessExpression(parent) && parent.getExpression() === current) {
        return parent.getName() === 'RouterModule';
    }

    if (Node.isElementAccessExpression(parent) && parent.getExpression() === current) {
        const arg = parent.getArgumentExpression();
        if (!arg) return true;
        const key = literalString(arg);
        return key === null || key === 'RouterModule';
    }

    if (Node.isVariableDeclaration(parent) && parent.getInitializer() === current) {
        const nameNode = parent.getNameNode();
        if (Node.isObjectBindingPattern(nameNode)) {
            for (const element of nameNode.getElements()) {
                if (element.getDotDotDotToken()) return true;
                const propName = element.getPropertyNameNode();
                if (!propName) {
                    if (element.getName() === 'RouterModule') return true;
                } else if (Node.isIdentifier(propName)) {
                    if (propName.getText() === 'RouterModule') return true;
                } else if (Node.isStringLiteral(propName)) {
                    if (propName.getLiteralValue() === 'RouterModule') return true;
                } else {
                    return true;
                }
            }
            return false;
        }
        return true;
    }

    // Any unresolved usage (passing the namespace object around, exporting it,
    // spreading it, etc.) prevents ruling out RouterModule statically.
    return true;
}

function isTypeOnlyContext(node: Node): boolean {
    let current: Node | undefined = node.getParent();
    while (current) {
        if (Node.isComputedPropertyName(current)) return false;
        if (
            Node.isTypeNode(current) ||
            Node.isTypeAliasDeclaration(current) ||
            Node.isInterfaceDeclaration(current) ||
            Node.isJSDoc(current)
        ) {
            return true;
        }
        if (Node.isHeritageClause(current) && current.getToken() === SyntaxKind.ImplementsKeyword) {
            return true;
        }
        if (
            (Node.isImportEqualsDeclaration(current) ||
                Node.isExportSpecifier(current) ||
                Node.isExportDeclaration(current) ||
                Node.isImportSpecifier(current) ||
                Node.isImportDeclaration(current)) &&
            current.isTypeOnly()
        ) {
            return true;
        }
        if (Node.isModifierable(current) && current.hasModifier(SyntaxKind.DeclareKeyword)) {
            return true;
        }
        current = current.getParent();
    }
    return false;
}

/** The paths @Controller() puts in front of its methods, or why they aren't known. */
function controllerPaths(decorator: Decorator): string[] | string {
    const [argument] = decorator.getArguments();
    if (argument && Node.isObjectLiteralExpression(argument)) {
        let paths: string[] = [''];
        for (const prop of argument.getProperties()) {
            if (Node.isSpreadAssignment(prop)) {
                return "@Controller() spreads options, so its path isn't known";
            }
            if (Node.isShorthandPropertyAssignment(prop)) {
                const name = prop.getName();
                if (name === 'version') {
                    return '@Controller() sets a version, which changes the path';
                }
                if (name === 'path') {
                    return "@Controller() is given a path that isn't a string literal";
                }
                continue;
            }
            if (Node.isPropertyAssignment(prop)) {
                const nameNode = prop.getNameNode();
                let name: string;
                if (Node.isComputedPropertyName(nameNode)) {
                    const key = literalString(nameNode.getExpression());
                    if (key === null) {
                        return "@Controller() uses computed options, so its path isn't known";
                    }
                    name = key;
                } else {
                    name = prop.getName().replace(/^["']|["']$/g, '');
                }

                if (name === 'version') {
                    return '@Controller() sets a version, which changes the path';
                }
                if (name !== 'path') continue;

                const resolved = pathArgument(prop.getInitializer());
                if (resolved === null) {
                    return "@Controller() is given a path that isn't a string literal";
                }
                paths = resolved;
                continue;
            }
            if (
                Node.isMethodDeclaration(prop) ||
                Node.isGetAccessorDeclaration(prop) ||
                Node.isSetAccessorDeclaration(prop)
            ) {
                const nameNode = prop.getNameNode();
                const name = Node.isComputedPropertyName(nameNode)
                    ? literalString(nameNode.getExpression())
                    : prop.getName().replace(/^["']|["']$/g, '');
                if (name === null) {
                    return "@Controller() uses computed options, so its path isn't known";
                }
                if (name === 'version') {
                    return '@Controller() sets a version, which changes the path';
                }
                if (name === 'path') {
                    return "@Controller() is given a path that isn't a string literal";
                }
            }
        }
        return paths;
    }
    return pathArgument(argument) ?? "@Controller() is given a path that isn't a string literal";
}

/** No argument is the empty path; a literal or an array of literals is those paths; anything else is unknown. */
function pathArgument(argument: Node | undefined): string[] | null {
    if (argument === undefined) return [''];
    if (Node.isArrayLiteralExpression(argument)) {
        const values = argument.getElements().map(literalString);
        return values.length > 0 && values.every((v) => v !== null)
            ? values.filter((v): v is string => v !== null)
            : null;
    }
    const value = literalString(argument);
    return value === null ? null : [value];
}

function literalString(node: Node | Expression): string | null {
    return Node.isStringLiteral(node) || Node.isNoSubstitutionTemplateLiteral(node)
        ? node.getLiteralValue()
        : null;
}

// What Nest does joining the pieces: each gets one leading slash and loses
// its trailing ones, empty pieces drop out, and nothing at all is "/".
function joinPath(pieces: string[]): string {
    const joined = pieces
        .map((p) => p.replace(/\/+$/, ''))
        .filter((p) => p !== '')
        .map((p) => (p.startsWith('/') ? p : `/${p}`))
        .join('');
    return joined === '' ? '/' : joined;
}

/** Local name → exported name, for the named runtime imports from one module. */
function importsFrom(source: SourceFile, module: string): Map<string, string> {
    const names = new Map<string, string>();
    for (const declaration of source.getImportDeclarations()) {
        if (declaration.isTypeOnly() || declaration.getModuleSpecifierValue() !== module) continue;
        for (const specifier of declaration.getNamedImports()) {
            if (specifier.isTypeOnly()) continue;
            names.set(
                specifier.getAliasNode()?.getText() ?? specifier.getName(),
                specifier.getName(),
            );
        }
    }
    return names;
}
