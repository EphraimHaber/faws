/** monaco's postgres grammar and a completion source fed from the open database. */
import * as monaco from "monaco-editor/editor/editor.api";
import "monaco-editor/languages/definitions/pgsql/register";

export const SQL_LANGUAGE = "pgsql";

export interface CompletionSource {
  readonly schemas: ReadonlyArray<string>;
  readonly tables: ReadonlyArray<{
    schema: string;
    name: string;
    columns: ReadonlyArray<{ name: string; type: string }>;
  }>;
}

let source: CompletionSource = { schemas: [], tables: [] };
let registered: monaco.IDisposable | null = null;

/** one provider for every editor; the newest database view decides what it offers. */
export function setCompletionSource(next: CompletionSource): void {
  source = next;
  registered ??= monaco.languages.registerCompletionItemProvider(SQL_LANGUAGE, {
    triggerCharacters: ["."],
    provideCompletionItems(model, position) {
      const word = model.getWordUntilPosition(position);
      const range = {
        startLineNumber: position.lineNumber,
        endLineNumber: position.lineNumber,
        startColumn: word.startColumn,
        endColumn: word.endColumn,
      };
      const before = model.getLineContent(position.lineNumber).slice(0, word.startColumn - 1);
      const qualifier = /([A-Za-z_][\w$]*)\.$/.exec(before)?.[1];
      const { Kind } = { Kind: monaco.languages.CompletionItemKind };

      if (qualifier) {
        const inSchema = source.tables.filter((table) => table.schema === qualifier);
        if (inSchema.length > 0) {
          return {
            suggestions: inSchema.map((table) => ({
              label: table.name,
              kind: Kind.Class,
              insertText: table.name,
              range,
            })),
          };
        }
        const table = source.tables.find((candidate) => candidate.name === qualifier);
        if (table) {
          return {
            suggestions: table.columns.map((column) => ({
              label: column.name,
              detail: column.type,
              kind: Kind.Field,
              insertText: column.name,
              range,
            })),
          };
        }
      }

      const seen = new Set<string>();
      const columns = source.tables.flatMap((table) =>
        table.columns.flatMap((column) => {
          if (seen.has(column.name)) return [];
          seen.add(column.name);
          return [
            {
              label: column.name,
              detail: `${table.name}.${column.name} ${column.type}`,
              kind: Kind.Field,
              insertText: column.name,
              range,
            },
          ];
        }),
      );
      return {
        suggestions: [
          ...source.schemas.map((name) => ({
            label: name,
            kind: Kind.Module,
            insertText: name,
            range,
          })),
          ...source.tables.map((table) => ({
            label: table.name,
            detail: table.schema,
            kind: Kind.Class,
            insertText: table.name,
            range,
          })),
          ...columns,
        ],
      };
    },
  });
}
