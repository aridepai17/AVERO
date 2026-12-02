// Runs the parser against a directory and prints what it found.
//
//   pnpm parse <dir>                   print the summary
//   pnpm parse <dir> --out result.json also write the full result, then read it back
//   pnpm parse --read result.json      validate a written result and print its summary
//   add --all to list every unresolved import instead of a few per reason

import { readFileSync, writeFileSync } from 'node:fs';
import { deserializeParseResult, serializeParseResult } from '../lib/parser/contract.ts';
import { parseRepository } from '../lib/parser/index.ts';
import type { ParseResult, StatusCounts, UnresolvedImport } from '../lib/parser/types.ts';

const EXAMPLES_PER_REASON = 5;

async function main(argv: string[]): Promise<void> {
    const all = argv.includes('--all');
    const out = valueOf(argv, '--out');
    const read = valueOf(argv, '--read');
    const valueFlags = new Set(['--out', '--read']);
    const boolFlags = new Set(['--all']);

    const positional: string[] = [];
    for (let i = 0; i < argv.length; i++) {
        const arg = argv[i];
        if (valueFlags.has(arg)) {
            i++;
            continue;
        }
        if (boolFlags.has(arg)) continue;
        if (arg.startsWith('-')) {
            throw new Error(`Unknown option: ${arg}`);
        }
        positional.push(arg);
    }

    if (read) {
        const result = deserializeParseResult(readFileSync(read, 'utf8'));
        console.log(`Read ${read}: schema v${result.schemaVersion}, contract holds.\n`);
        printSummary(result, all);
        return;
    }

    const [directory] = positional;
    if (!directory) {
        console.error(
            'usage: pnpm parse <dir> [--out file.json] [--all]  |  pnpm parse --read file.json',
        );
        process.exit(1);
    }

    const started = performance.now();
    const result = await parseRepository(directory);
    const seconds = ((performance.now() - started) / 1000).toFixed(1);
    printSummary(result, all);
    console.log(`\nParsed in ${seconds}s.`);

    if (out) {
        const text = serializeParseResult(result);
        writeFileSync(out, text);
        // Round-trip through the validator so a written file is known to be readable.
        const back = deserializeParseResult(readFileSync(out, 'utf8'));
        if (serializeParseResult(back) !== text) {
            throw new Error(`${out} changed on the way back in`);
        }
        console.log(
            `Wrote ${out} (${(text.length / 1024).toFixed(0)} KB), read it back, contract holds.`,
        );
    }
}

function printSummary(result: ParseResult, all: boolean): void {
    const { files, imports, routes } = result.coverage;
    const modules = new Set(result.files.map((f) => f.module));
    const classified = result.files.filter((f) => f.role !== null).length;

    console.log(`${result.root}\n`);
    console.log(`Projects  ${result.projects.map((p) => `${p.path} (${p.adapter})`).join(', ')}`);
    console.log(
        `Files     found ${files.found}  parsed ${files.parsed}  skipped ${files.skipped}  classified ${classified}`,
    );
    for (const file of files.skippedFiles) {
        console.log(`  skipped ${file.path} — ${file.reason}: ${file.detail}`);
    }
    console.log(`Folders   ${modules.size} distinct modules`);
    if (files.excludedDirectories.length) {
        console.log(
            `Not walked  ${files.excludedDirectories.map((d) => `${d.path} (${d.reason})`).join(', ')}`,
        );
    }

    console.log(
        `\nImports   ${'seen'.padStart(6)}${'internal'.padStart(10)}${'external'.padStart(10)}${'excluded'.padStart(10)}${'unresolved'.padStart(12)}`,
    );
    console.log(row('all', imports.total));
    for (const [kind, counts] of Object.entries(imports.byKind)) console.log(row(kind, counts));

    console.log(
        `\nExternal  package ${imports.external.package}  builtin ${imports.external.builtin}  outside-root ${imports.external['outside-root']}`,
    );
    const excluded = Object.entries(imports.excluded);
    if (excluded.length) {
        console.log(`Excluded  ${excluded.map(([reason, n]) => `${reason} ${n}`).join('  ')}`);
    }

    console.log(
        `Edges     ${result.edges.length} after removing duplicates (${result.edges.filter((e) => e.typeOnly).length} type-only)`,
    );
    console.log(
        `Routes    ${result.routes.length} resolved${routes.omitted.length ? `, ${routes.omitted.length} omitted` : ''}${routes.withheld.length ? `, ${routes.withheld.length} withheld` : ''}`,
    );
    for (const w of routes.withheld) {
        console.log(`  withheld (${w.project}): ${w.reason}`);
    }

    if (imports.unresolved.length) {
        console.log(`\nUnresolved (${imports.unresolved.length})`);
        const byReason = new Map<string, UnresolvedImport[]>();
        for (const u of imports.unresolved) {
            byReason.set(u.reason, [...(byReason.get(u.reason) ?? []), u]);
        }
        for (const [reason, list] of byReason) {
            console.log(`  ${reason} — ${list.length}`);
            const shown = all ? list : list.slice(0, EXAMPLES_PER_REASON);
            for (const u of shown) {
                console.log(`    ${u.from}:${u.line}  ${u.kind} "${u.specifier}"  ${u.detail}`);
            }
            if (shown.length < list.length) {
                console.log(`    … ${list.length - shown.length} more (--all)`);
            }
        }
    }

    const configErrors = result.configs.filter((c) => c.errors.length);
    if (configErrors.length) {
        console.log(`\nConfig problems (resolution used what it could read)`);
        for (const c of configErrors) for (const e of c.errors) console.log(`  ${c.path}: ${e}`);
    }
}

function row(label: string, c: StatusCounts): string {
    return `  ${label.padEnd(14)}${String(c.seen).padStart(6)}${String(c.internal).padStart(10)}${String(c.external).padStart(10)}${String(c.excluded).padStart(10)}${String(c.unresolved).padStart(12)}`;
}

function valueOf(args: string[], flag: string): string | undefined {
    const index = args.indexOf(flag);
    if (index === -1) return undefined;

    const next = args[index + 1];
    if (next === undefined || next.startsWith('-')) {
        throw new Error(`Missing filename after ${flag}`);
    }
    return next;
}

await main(process.argv.slice(2));
