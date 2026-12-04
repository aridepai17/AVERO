import path from 'node:path';
import {
    type ExportDeclaration,
    type Identifier,
    type ImportClause,
    Node,
    type SourceFile,
    SyntaxKind,
    type Symbol as TsSymbol,
    type VariableDeclaration,
    VariableDeclarationKind,
} from 'ts-morph';
import type { EdgeKind } from './types.ts';

export type RawImport = {
    kind: EdgeKind;
    line: number;
    typeOnly: boolean;
    isRequire: boolean;
} & (
    | { literal: true; specifier: string; fromPath?: string }
    // import(someVariable), require(someVariable): seen and reported, but there is no path to resolve.
    | { literal: false; expression: string; detail?: string }
);

export function extractImports(
    sourceFile: SourceFile,
    filePath: string = sourceFile.getFilePath(),
): RawImport[] {
    const found: RawImport[] = [];
    const bindingCache = new Map<VariableDeclaration, RequireCallee | null>();

    for (const decl of sourceFile.getImportDeclarations()) {
        const clause = decl.getImportClause();
        found.push({
            kind: 'import',
            literal: true,
            specifier: decl.getModuleSpecifierValue(),
            line: decl.getStartLineNumber(),
            typeOnly: clause ? isTypeOnlyClause(clause) : false,
            isRequire: false,
        });
    }

    for (const decl of sourceFile.getExportDeclarations()) {
        const specifier = decl.getModuleSpecifierValue();
        if (!specifier) continue;
        found.push({
            kind: 're-export',
            literal: true,
            specifier,
            line: decl.getStartLineNumber(),
            typeOnly: isTypeOnlyExport(decl),
            isRequire: false,
        });
    }

    for (const decl of sourceFile.getDescendantsOfKind(SyntaxKind.ImportEqualsDeclaration)) {
        const ref = decl.getModuleReference();
        if (!Node.isExternalModuleReference(ref)) continue;
        const expr = ref.getExpression();
        if (expr && (Node.isStringLiteral(expr) || Node.isNoSubstitutionTemplateLiteral(expr))) {
            found.push({
                kind: 'import',
                literal: true,
                specifier: expr.getLiteralValue(),
                line: decl.getStartLineNumber(),
                typeOnly: decl.isTypeOnly(),
                isRequire: true,
            });
        }
    }

    // import() and require() can appear anywhere an expression can. The
    // `require` inside `import x = require("y")` above is not a call expression,
    // so nothing here sees it a second time.
    for (const call of sourceFile.getDescendantsOfKind(SyntaxKind.CallExpression)) {
        const callee = call.getExpression();
        const requireCallee =
            callee.getKind() === SyntaxKind.ImportKeyword
                ? null
                : classifyRequireCallee(callee, filePath, bindingCache);
        const kind: EdgeKind | null =
            callee.getKind() === SyntaxKind.ImportKeyword
                ? 'dynamic-import'
                : requireCallee !== null
                  ? 'require'
                  : null;
        if (kind === null) continue;

        const [argument] = call.getArguments();
        const line = call.getStartLineNumber();

        if (requireCallee?.kind === 'unknown-base') {
            found.push({
                kind: 'require',
                literal: false,
                expression: argument ? argument.getText() : '',
                detail: 'createRequire base is computed at runtime',
                line,
                typeOnly: false,
                isRequire: true,
            });
            continue;
        }

        if (
            argument &&
            (Node.isStringLiteral(argument) || Node.isNoSubstitutionTemplateLiteral(argument))
        ) {
            found.push({
                kind,
                literal: true,
                specifier: argument.getLiteralValue(),
                ...(requireCallee?.fromPath ? { fromPath: requireCallee.fromPath } : {}),
                line,
                typeOnly: false,
                isRequire: kind === 'require',
            });
        } else {
            found.push({
                kind,
                literal: false,
                expression: argument ? argument.getText() : '',
                line,
                typeOnly: false,
                isRequire: kind === 'require',
            });
        }
    }

    return found;
}

/** What `module.exports = <value>` is called when the value's own names can't all be read. */
export const WHOLE_MODULE = 'module.exports';

/**
 * The names a file exports, read from its own syntax: ESM export statements at
 * the top level, and CommonJS assignments to module.exports or exports
 * wherever they appear. Source order, each name once.
 */
export function extractExports(sourceFile: SourceFile): string[] {
    const found: { name: string; at: number }[] = [];
    const add = (name: string, at: Node) => found.push({ name, at: at.getStart() });

    for (const statement of sourceFile.getStatements()) {
        if (Node.isExportDeclaration(statement)) {
            // `export * from` names nothing here; `export * as ns from` names ns.
            const namespace = statement.getNamespaceExport();
            if (namespace) add(namespace.getName(), statement);
            for (const specifier of statement.getNamedExports()) {
                const name = specifier.getAliasNode() ?? specifier.getNameNode();
                add(literalText(name) ?? name.getText(), specifier);
            }
        } else if (Node.isExportAssignment(statement)) {
            // `export = x` is TypeScript's spelling of module.exports = x.
            if (statement.isExportEquals()) addWholeModule(statement.getExpression(), add);
            else add('default', statement);
        } else if (Node.isVariableStatement(statement)) {
            if (!statement.hasExportKeyword()) continue;
            for (const declaration of statement.getDeclarations()) {
                collectBindingNames(declaration.getNameNode(), add);
            }
        } else if (
            Node.isFunctionDeclaration(statement) ||
            Node.isClassDeclaration(statement) ||
            Node.isInterfaceDeclaration(statement) ||
            Node.isTypeAliasDeclaration(statement) ||
            Node.isEnumDeclaration(statement) ||
            Node.isModuleDeclaration(statement) ||
            Node.isImportEqualsDeclaration(statement)
        ) {
            if (!statement.hasExportKeyword()) continue;
            if (statement.hasDefaultKeyword()) {
                add('default', statement);
                continue;
            }
            const name = statement.getNameNode();
            // `declare module "x"` is named by a string and exports nothing from this file.
            if (name && Node.isIdentifier(name)) add(name.getText(), name);
        }
    }

    for (const assignment of sourceFile.getDescendantsOfKind(SyntaxKind.BinaryExpression)) {
        if (assignment.getOperatorToken().getKind() !== SyntaxKind.EqualsToken) continue;
        const target = assignment.getLeft();
        if (isModuleExports(target)) {
            addWholeModule(assignment.getRight(), add);
            continue;
        }
        // module.exports.name = …, exports.name = …, and the ["name"] forms.
        if (Node.isPropertyAccessExpression(target) || Node.isElementAccessExpression(target)) {
            const object = target.getExpression();
            if (!isModuleExports(object) && !isUnboundIdentifier(object, 'exports')) {
                continue;
            }
            const name = Node.isPropertyAccessExpression(target)
                ? target.getName()
                : literalText(target.getArgumentExpression());
            if (name !== null) add(name, target);
        }
    }

    // Object.defineProperty(exports, "name", …) is how compiled CommonJS writes
    // them. "__esModule" is the compiler's own marker, not something exported.
    for (const call of sourceFile.getDescendantsOfKind(SyntaxKind.CallExpression)) {
        if (call.getExpression().getText() !== 'Object.defineProperty') continue;
        const [object, key] = call.getArguments();
        if (!object || !(isModuleExports(object) || isUnboundIdentifier(object, 'exports'))) {
            continue;
        }
        const name = literalText(key);
        if (name !== null && name !== '__esModule') add(name, call);
    }

    found.sort((a, b) => a.at - b.at);
    return [...new Set(found.map((f) => f.name))];
}

function collectBindingNames(node: Node, add: (name: string, at: Node) => void): void {
    if (Node.isIdentifier(node)) {
        add(node.getText(), node);
    } else if (Node.isObjectBindingPattern(node)) {
        for (const element of node.getElements()) {
            collectBindingNames(element.getNameNode(), add);
        }
    } else if (Node.isArrayBindingPattern(node)) {
        for (const element of node.getElements()) {
            // Array patterns can contain OmittedExpression holes like `const [a, , b] = x`.
            if (Node.isBindingElement(element)) {
                collectBindingNames(element.getNameNode(), add);
            }
        }
    }
}

// `module.exports = { a, b }` exports a and b. Anything else, including an
// object with a spread or a computed key, is one value whose names aren't all
// written here, so it's recorded as that value rather than as a partial list.
function addWholeModule(value: Node, add: (name: string, at: Node) => void): void {
    if (Node.isObjectLiteralExpression(value)) {
        const names: { name: string; at: Node }[] = [];
        for (const property of value.getProperties()) {
            if (Node.isSpreadAssignment(property)) return add(WHOLE_MODULE, value);
            const nameNode = property.getNameNode();
            const name = Node.isIdentifier(nameNode) ? nameNode.getText() : literalText(nameNode);
            if (name === null) return add(WHOLE_MODULE, value);
            names.push({ name, at: property });
        }
        for (const n of names) add(n.name, n.at);
        return;
    }
    add(WHOLE_MODULE, value);
}

function isModuleExports(node: Node): boolean {
    return (
        Node.isPropertyAccessExpression(node) &&
        node.getName() === 'exports' &&
        isUnboundIdentifier(node.getExpression(), 'module')
    );
}

type RequireCallee = { kind: 'resolved'; fromPath?: string } | { kind: 'unknown-base' };

function classifyRequireCallee(
    node: Node,
    filePath: string,
    bindingCache: Map<VariableDeclaration, RequireCallee | null>,
): RequireCallee | null {
    if (!Node.isIdentifier(node)) return null;
    if (node.getText() === 'require' && !isLocallyBound(node)) return { kind: 'resolved' };
    return resolveCreateRequireBinding(node, filePath, bindingCache);
}

function resolveCreateRequireBinding(
    identifier: Identifier,
    filePath: string,
    bindingCache: Map<VariableDeclaration, RequireCallee | null>,
): RequireCallee | null {
    const symbol = identifier.getSymbol();
    if (!symbol) return null;
    const sourceFile = identifier.getSourceFile();
    const declarations = symbol
        .getDeclarations()
        .filter((decl) => decl.getSourceFile() === sourceFile);
    if (declarations.length !== 1) return null;
    const [decl] = declarations;
    if (!decl || !Node.isVariableDeclaration(decl)) return null;

    if (bindingCache.has(decl)) {
        return bindingCache.get(decl) ?? null;
    }

    const result = evaluateCreateRequireDeclaration(decl, symbol, sourceFile, filePath);
    bindingCache.set(decl, result);
    return result;
}

function evaluateCreateRequireDeclaration(
    decl: VariableDeclaration,
    symbol: TsSymbol,
    sourceFile: SourceFile,
    filePath: string,
): RequireCallee | null {
    const initializer = decl.getInitializer();
    if (!initializer || !Node.isCallExpression(initializer)) return null;
    if (!isCreateRequireCallee(initializer.getExpression(), sourceFile)) return null;

    const declList = decl.getParentIfKind(SyntaxKind.VariableDeclarationList);
    if (!declList) return null;
    if (
        declList.getDeclarationKind() !== VariableDeclarationKind.Const &&
        isReassigned(symbol, sourceFile)
    ) {
        return null;
    }

    return resolveCreateRequireBase(initializer.getArguments()[0], filePath);
}

const ASSIGNMENT_OPERATORS = new Set<SyntaxKind>([
    SyntaxKind.EqualsToken,
    SyntaxKind.PlusEqualsToken,
    SyntaxKind.MinusEqualsToken,
    SyntaxKind.AsteriskAsteriskEqualsToken,
    SyntaxKind.AsteriskEqualsToken,
    SyntaxKind.SlashEqualsToken,
    SyntaxKind.PercentEqualsToken,
    SyntaxKind.LessThanLessThanEqualsToken,
    SyntaxKind.GreaterThanGreaterThanEqualsToken,
    SyntaxKind.GreaterThanGreaterThanGreaterThanEqualsToken,
    SyntaxKind.AmpersandEqualsToken,
    SyntaxKind.CaretEqualsToken,
    SyntaxKind.BarEqualsToken,
    SyntaxKind.BarBarEqualsToken,
    SyntaxKind.AmpersandAmpersandEqualsToken,
    SyntaxKind.QuestionQuestionEqualsToken,
]);

function isReassigned(symbol: TsSymbol, sourceFile: SourceFile): boolean {
    const targetName = symbol.getName();
    for (const id of sourceFile.getDescendantsOfKind(SyntaxKind.Identifier)) {
        if (id.getText() !== targetName) continue;
        if (id.getSymbol() !== symbol) continue;
        if (isWriteReference(id)) return true;
    }
    return false;
}

function isWriteReference(id: Identifier): boolean {
    const parent = id.getParent();
    if (!parent) return false;

    if (
        (Node.isPrefixUnaryExpression(parent) || Node.isPostfixUnaryExpression(parent)) &&
        (parent.getOperatorToken() === SyntaxKind.PlusPlusToken ||
            parent.getOperatorToken() === SyntaxKind.MinusMinusToken)
    ) {
        return true;
    }

    let current: Node = id;
    while (true) {
        const p = current.getParent();
        if (!p) break;
        if (
            Node.isBinaryExpression(p) &&
            ASSIGNMENT_OPERATORS.has(p.getOperatorToken().getKind())
        ) {
            return p.getLeft() === current;
        }
        if (Node.isForOfStatement(p) || Node.isForInStatement(p)) {
            return p.getInitializer() === current;
        }
        if (
            Node.isParenthesizedExpression(p) ||
            Node.isArrayLiteralExpression(p) ||
            Node.isObjectLiteralExpression(p) ||
            Node.isShorthandPropertyAssignment(p) ||
            Node.isSpreadAssignment(p) ||
            Node.isSpreadElement(p) ||
            Node.isAsExpression(p) ||
            Node.isSatisfiesExpression(p) ||
            Node.isNonNullExpression(p)
        ) {
            current = p;
            continue;
        }
        if (Node.isPropertyAssignment(p)) {
            if (p.getInitializer() === current) {
                current = p;
                continue;
            }
            return false;
        }
        if (
            Node.isBinaryExpression(p) &&
            p.getOperatorToken().getKind() === SyntaxKind.EqualsToken
        ) {
            if (p.getLeft() === current) {
                current = p;
                continue;
            }
            return false;
        }
        break;
    }

    return false;
}

function resolveCreateRequireBase(arg: Node | undefined, filePath: string): RequireCallee {
    const expr = unwrapExpression(arg);
    if (!expr) return { kind: 'unknown-base' };

    if (isCurrentFileExpression(expr)) {
        return { kind: 'resolved' };
    }

    // new URL('../shared/entry.cjs', import.meta.url)
    if (Node.isNewExpression(expr) && expr.getExpression().getText() === 'URL') {
        const [relArg, baseArg] = expr.getArguments();
        if (!isImportMetaBase(unwrapExpression(baseArg))) return { kind: 'unknown-base' };
        const rel = literalText(unwrapExpression(relArg));
        if (rel === null) return { kind: 'unknown-base' };
        return resolveRelativeCreateRequirePath(rel, filePath);
    }

    // path.join(__dirname, 'entry.cjs') / path.resolve(__dirname, '../shared/entry.cjs')
    if (Node.isCallExpression(expr) && isPathJoinOrResolve(expr.getExpression())) {
        const [anchorArg, ...segmentArgs] = expr.getArguments();
        if (!isCurrentDirExpression(unwrapExpression(anchorArg))) return { kind: 'unknown-base' };
        const segments: string[] = [];
        for (const segArg of segmentArgs) {
            const seg = literalText(unwrapExpression(segArg));
            if (seg === null) return { kind: 'unknown-base' };
            segments.push(seg);
        }
        return resolveRelativeCreateRequirePath(segments.join('/'), filePath);
    }

    return { kind: 'unknown-base' };
}

function resolveRelativeCreateRequirePath(rawPath: string, filePath: string): RequireCallee {
    if (rawPath.startsWith('/') || /^[a-zA-Z][a-zA-Z\d+.-]*:/.test(rawPath)) {
        return { kind: 'unknown-base' };
    }
    const pathname = rawPath.split(/[?#]/)[0] ?? '';
    const baseDir = path.posix.dirname(filePath);
    const isDirTarget =
        pathname === '' ||
        pathname === '.' ||
        pathname === '..' ||
        pathname.endsWith('/') ||
        pathname.endsWith('/.') ||
        pathname.endsWith('/..');
    const normalized = path.posix.normalize(path.posix.join(baseDir, pathname));
    if (normalized === '..' || normalized.startsWith('../')) {
        return { kind: 'unknown-base' };
    }
    const fromPath = isDirTarget ? path.posix.join(normalized, '__createRequire__') : normalized;
    return { kind: 'resolved', fromPath };
}

function unwrapExpression(node: Node | undefined): Node | undefined {
    let current = node;
    while (current) {
        if (Node.isParenthesizedExpression(current)) {
            current = current.getExpression();
        } else if (
            Node.isAsExpression(current) ||
            Node.isSatisfiesExpression(current) ||
            Node.isNonNullExpression(current)
        ) {
            current = current.getExpression();
        } else {
            break;
        }
    }
    return current;
}

function isImportMetaProperty(node: Node | undefined, prop: string): boolean {
    return (
        !!node &&
        Node.isPropertyAccessExpression(node) &&
        node.getName() === prop &&
        Node.isMetaProperty(node.getExpression())
    );
}

function isCurrentFileExpression(node: Node): boolean {
    if (isImportMetaProperty(node, 'url') || isImportMetaProperty(node, 'filename')) return true;
    if (isUnboundIdentifier(node, '__filename')) return true;
    if (Node.isCallExpression(node)) {
        const callee = node.getExpression();
        const isFileUrlToPath =
            (Node.isIdentifier(callee) && callee.getText() === 'fileURLToPath') ||
            (Node.isPropertyAccessExpression(callee) && callee.getName() === 'fileURLToPath');
        if (isFileUrlToPath) {
            return isImportMetaProperty(unwrapExpression(node.getArguments()[0]), 'url');
        }
    }
    return false;
}

function isCurrentDirExpression(node: Node | undefined): boolean {
    if (!node) return false;
    return isUnboundIdentifier(node, '__dirname') || isImportMetaProperty(node, 'dirname');
}

function isImportMetaBase(node: Node | undefined): boolean {
    if (!node) return false;
    if (isImportMetaProperty(node, 'url')) return true;
    if (Node.isNewExpression(node) && node.getExpression().getText() === 'URL') {
        const [relArg, baseArg] = node.getArguments();
        const rel = literalText(unwrapExpression(relArg));
        return (
            (rel === '.' || rel === './') && isImportMetaProperty(unwrapExpression(baseArg), 'url')
        );
    }
    return false;
}

function isPathJoinOrResolve(callee: Node): boolean {
    if (Node.isIdentifier(callee)) {
        const name = callee.getText();
        return name === 'join' || name === 'resolve';
    }
    if (Node.isPropertyAccessExpression(callee)) {
        const name = callee.getName();
        return name === 'join' || name === 'resolve';
    }
    return false;
}

function isCreateRequireCallee(expr: Node, sourceFile: SourceFile): boolean {
    if (Node.isIdentifier(expr)) {
        const symbol = expr.getSymbol();
        if (!symbol) return false;
        return symbol.getDeclarations().some((decl) => {
            if (decl.getSourceFile() !== sourceFile || !Node.isImportSpecifier(decl)) return false;
            if (decl.getName() !== 'createRequire') return false;
            const importDecl = decl.getFirstAncestorByKind(SyntaxKind.ImportDeclaration);
            return importDecl ? isNodeModuleSpecifier(importDecl.getModuleSpecifierValue()) : false;
        });
    }

    if (Node.isPropertyAccessExpression(expr) && expr.getName() === 'createRequire') {
        const target = expr.getExpression();
        if (!Node.isIdentifier(target)) return false;
        const symbol = target.getSymbol();
        if (!symbol) return false;
        return symbol.getDeclarations().some((decl) => {
            if (decl.getSourceFile() !== sourceFile) return false;
            if (Node.isImportClause(decl) || Node.isNamespaceImport(decl)) {
                const importDecl = decl.getFirstAncestorByKind(SyntaxKind.ImportDeclaration);
                return importDecl
                    ? isNodeModuleSpecifier(importDecl.getModuleSpecifierValue())
                    : false;
            }
            if (Node.isImportEqualsDeclaration(decl)) {
                const ref = decl.getModuleReference();
                if (!Node.isExternalModuleReference(ref)) return false;
                const spec = literalText(ref.getExpression());
                return spec !== null && isNodeModuleSpecifier(spec);
            }
            return false;
        });
    }

    return false;
}

function isNodeModuleSpecifier(specifier: string): boolean {
    return specifier === 'module' || specifier === 'node:module';
}

function isUnboundIdentifier(node: Node, name: string): boolean {
    return Node.isIdentifier(node) && node.getText() === name && !isLocallyBound(node);
}

function isLocallyBound(identifier: Identifier): boolean {
    const symbol = identifier.getSymbol();
    if (!symbol) return false;
    const sourceFile = identifier.getSourceFile();
    return symbol.getDeclarations().some((decl) => {
        if (decl.getSourceFile() !== sourceFile) return false;
        if (Node.isVariableDeclaration(decl)) {
            return !decl.getVariableStatement()?.hasDeclareKeyword();
        }
        if (
            Node.isFunctionDeclaration(decl) ||
            Node.isClassDeclaration(decl) ||
            Node.isEnumDeclaration(decl) ||
            Node.isModuleDeclaration(decl)
        ) {
            return !decl.hasDeclareKeyword();
        }
        return (
            Node.isParameterDeclaration(decl) ||
            Node.isBindingElement(decl) ||
            Node.isImportSpecifier(decl) ||
            Node.isImportClause(decl) ||
            Node.isNamespaceImport(decl) ||
            Node.isImportEqualsDeclaration(decl)
        );
    });
}

function literalText(node: Node | undefined): string | null {
    if (node && (Node.isStringLiteral(node) || Node.isNoSubstitutionTemplateLiteral(node))) {
        return node.getLiteralValue();
    }
    return null;
}

function isTypeOnlyClause(clause: ImportClause): boolean {
    if (clause.isTypeOnly()) return true;
    // `import { type A, type B } from` erases entirely; one value binding keeps it.
    if (clause.getDefaultImport() || clause.getNamespaceImport()) return false;
    const named = clause.getNamedImports();
    return named.length > 0 && named.every((specifier) => specifier.isTypeOnly());
}

function isTypeOnlyExport(decl: ExportDeclaration): boolean {
    if (decl.isTypeOnly()) return true;
    // `export { type A, type B } from` erases entirely; one value binding keeps it.
    const named = decl.getNamedExports();
    return named.length > 0 && named.every((specifier) => specifier.isTypeOnly());
}
