import type { FileInput } from '../lib/ai/prompts.ts';

// Retired prompt kept exclusively in evals/ so production code never ships dead prompts.
export const RETIRED_EXPLAIN_FILE_SYSTEM = `Summarize what this TypeScript or JavaScript file does in a couple of sentences and mention any related files if helpful.`;

export function retiredExplainFileMessage(input: FileInput, source: string): string {
    return [
        `File: ${input.path}`,
        `Exports: ${input.exports.join(', ') || 'none'}`,
        `Imports: ${input.imports.map((n) => n.path).join(', ') || 'none'}`,
        `Imported by: ${input.importedBy.map((n) => n.path).join(', ') || 'none'}`,
        '',
        source.slice(0, 8000),
    ].join('\n');
}
