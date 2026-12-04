import {
    type ExportDeclaration,
    type Identifier,
    type ImportClause,
    Node,
    type SourceFile,
    SyntaxKind,
} from 'ts-morph';
import type { EdgeKind } from './types.ts';

export type RawImport = {
    kind: EdgeKind;
    line: number;
    typeOnly: boolean;
    isRequire: boolean;
} & (
    | { literal: true; specifier: string }
    // import(someVariable), require(someVariable): seen and reported, but there is no path to resolve.
    | { literal: false; expression: string }
);

export function extractImports(sourceFile: SourceFile): RawImport[] {
    const found: RawImport[] = [];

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
        const kind: EdgeKind | null =
            callee.getKind() === SyntaxKind.ImportKeyword
                ? 'dynamic-import'
                : isRequireCallee(callee)
                  ? 'require'
                  : null;
        if (kind === null) continue;

        const [argument] = call.getArguments();
        const line = call.getStartLineNumber();

        if (
            argument &&
            (Node.isStringLiteral(argument) || Node.isNoSubstitutionTemplateLiteral(argument))
        ) {
            found.push({
                kind,
                literal: true,
                specifier: argument.getLiteralValue(),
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

function isRequireCallee(node: Node): boolean {
    if (!Node.isIdentifier(node)) return false;
    if (node.getText() === 'require' && !isLocallyBound(node)) return true;
    return isCreateRequireBinding(node);
}

function isCreateRequireBinding(identifier: Identifier): boolean {
    const symbol = identifier.getSymbol();
    if (!symbol) return false;
    const sourceFile = identifier.getSourceFile();
    const declarations = symbol
        .getDeclarations()
        .filter((decl) => decl.getSourceFile() === sourceFile);
    if (declarations.length !== 1) return false;
    const [decl] = declarations;
    if (!decl || !Node.isVariableDeclaration(decl)) return false;
    const initializer = decl.getInitializer();
    if (!initializer || !Node.isCallExpression(initializer)) return false;
    return isCreateRequireCallee(initializer.getExpression(), sourceFile);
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
