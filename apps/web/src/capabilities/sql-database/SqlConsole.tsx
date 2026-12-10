import type { SqlExecution } from "@faws/kit";
import { useMutation, useQuery } from "@tanstack/react-query";
import { History, Play, ShieldCheck, ShieldAlert } from "lucide-react";
import * as monaco from "monaco-editor/editor/editor.api";
import * as React from "react";
import { z } from "zod";

import { useSqlDatabase } from "~/capabilities/sql-database/connection";
import { RowsGrid } from "~/capabilities/sql-database/RowsGrid";
import { setCompletionSource, SQL_LANGUAGE } from "~/capabilities/sql-database/sqlEditor";
import { useTheme } from "~/contexts/ThemeContext";
import { useWriteMode } from "~/hooks/useWriteMode";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Panel, PanelHeader, PanelTitle } from "~/components/ui/panel";
import { Segmented } from "~/components/segmented";
import { errorCause } from "~/lib/errorCause";
import { defineMonacoTheme, MONACO_THEME } from "~/lib/monaco";
import { readStored, writeStored } from "~/lib/stored";
import { trpc } from "~/lib/trpc";

const HISTORY_LIMIT = 50;
const draftSchema = z.string().catch("");
const historySchema = z
  .string()
  .transform((text) => JSON.parse(text) as unknown)
  .pipe(z.array(z.string()).max(HISTORY_LIMIT))
  .catch([]);

/** a sql editor over one database: runs the selection or everything, one transaction per run. */
export function SqlConsole({
  schema,
  initialSql,
}: {
  schema: string;
  initialSql?: string | undefined;
}) {
  const { ref } = useSqlDatabase();
  const { theme } = useTheme();
  const writeMode = useWriteMode();
  const host = React.useRef<HTMLDivElement>(null);
  const editor = React.useRef<monaco.editor.IStandaloneCodeEditor | null>(null);
  const submitted = React.useRef<{ offset: number } | null>(null);
  const draftKey = `faws.sql.draft.${ref.provider}.${ref.id}`;
  const historyKey = `faws.sql.history.${ref.provider}.${ref.id}`;
  const [history, setHistory] = React.useState<string[]>(() =>
    readStored(historyKey, historySchema),
  );
  const [showHistory, setShowHistory] = React.useState(false);
  const [resultIndex, setResultIndex] = React.useState(0);

  const graph = useQuery(trpc.sql.graph.queryOptions({ ref, schema }));
  const schemas = useQuery(trpc.sql.schemas.queryOptions({ ref }));
  React.useEffect(() => {
    setCompletionSource({
      schemas: (schemas.data ?? []).filter((entry) => !entry.system).map((entry) => entry.name),
      tables: (graph.data?.relations ?? []).map((relation) => ({
        schema,
        name: relation.name,
        columns: relation.columns,
      })),
    });
  }, [graph.data, schemas.data, schema]);

  const run = useMutation(trpc.sql.execute.mutationOptions());
  const runRef = React.useRef<() => void>(() => undefined);

  const runNow = () => {
    const instance = editor.current;
    const model = instance?.getModel();
    if (!instance || !model) return;
    const selection = instance.getSelection();
    const selected = selection && !selection.isEmpty() ? model.getValueInRange(selection) : "";
    const sql = selected.trim() ? selected : model.getValue();
    if (!sql.trim()) return;
    submitted.current = {
      offset: selected.trim() && selection ? model.getOffsetAt(selection.getStartPosition()) : 0,
    };
    monaco.editor.setModelMarkers(model, "faws-sql", []);
    setResultIndex(0);
    run.mutate({ ref, request: { sql, rowLimit: 1000, timeoutMs: 30_000 } });
    const next = [sql.trim(), ...history.filter((entry) => entry !== sql.trim())].slice(
      0,
      HISTORY_LIMIT,
    );
    setHistory(next);
    writeStored(historyKey, JSON.stringify(next));
  };
  React.useEffect(() => {
    runRef.current = runNow;
  });

  React.useEffect(() => {
    if (!host.current) return;
    defineMonacoTheme();
    const instance = monaco.editor.create(host.current, {
      value: initialSql ?? readStored(draftKey, draftSchema),
      language: SQL_LANGUAGE,
      theme: MONACO_THEME,
      minimap: { enabled: false },
      scrollBeyondLastLine: false,
      fontFamily: "var(--font-mono)",
      fontSize: 12.5,
      lineHeight: 20,
      lineNumbersMinChars: 3,
      renderLineHighlight: "none",
      overviewRulerLanes: 0,
      scrollbar: { verticalScrollbarSize: 9, horizontalScrollbarSize: 9, useShadows: false },
      padding: { top: 10, bottom: 10 },
      automaticLayout: true,
      tabSize: 2,
    });
    instance.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.Enter, () => runRef.current());
    const saving = instance.onDidChangeModelContent(() =>
      writeStored(draftKey, instance.getValue()),
    );
    editor.current = instance;
    instance.focus();
    return () => {
      saving.dispose();
      instance.getModel()?.dispose();
      instance.dispose();
      editor.current = null;
    };
    // the editor is built once per connection; a later `initialSql` must not replace what was typed
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [draftKey]);

  // `theme` triggers a redefine; the palette itself is read from the document
  React.useEffect(() => {
    defineMonacoTheme();
  }, [theme]);

  // a refused statement is marked where postgres said it went wrong
  React.useEffect(() => {
    const model = editor.current?.getModel();
    const cause = errorCause(run.error);
    if (!model || !cause || typeof cause["position"] !== "number") return;
    const start = model.getPositionAt((submitted.current?.offset ?? 0) + cause["position"] - 1);
    const word = model.getWordAtPosition(start);
    monaco.editor.setModelMarkers(model, "faws-sql", [
      {
        severity: monaco.MarkerSeverity.Error,
        message: cause.message,
        startLineNumber: start.lineNumber,
        startColumn: word?.startColumn ?? start.column,
        endLineNumber: start.lineNumber,
        endColumn: word?.endColumn ?? start.column + 1,
      },
    ]);
  }, [run.error]);

  const result: SqlExecution | undefined = run.data;
  const statement = result?.results[Math.min(resultIndex, (result?.results.length ?? 1) - 1)];
  const cause = errorCause(run.error);

  return (
    <Panel className="flex min-h-0 flex-1 flex-col">
      <PanelHeader refresh={[graph, schemas]} refreshLabel="completions">
        <PanelTitle>SQL console</PanelTitle>
        {writeMode.readOnly ? (
          <Badge
            tone="success"
            title="Runs in a read only transaction; turn write mode on to change data"
          >
            <ShieldCheck className="size-3" /> read only
          </Badge>
        ) : (
          <Badge
            tone="warning"
            title="Runs in a transaction that commits when every statement succeeds"
          >
            <ShieldAlert className="size-3" /> writes commit
          </Badge>
        )}
        <span className="text-[11px] text-muted-foreground">
          ⌘↵ runs the selection, or everything
        </span>
        <div className="relative ml-auto">
          <Button
            size="xs"
            variant="ghost"
            onClick={() => setShowHistory((v) => !v)}
            disabled={history.length === 0}
          >
            <History className="size-3" /> History
          </Button>
          {showHistory ? (
            <ul className="absolute right-0 z-30 mt-1 max-h-80 w-[32rem] overflow-auto rounded-md border border-border bg-card p-1 shadow-lg">
              {history.map((entry) => (
                <li key={entry}>
                  <button
                    type="button"
                    className="w-full cursor-pointer truncate rounded px-2 py-1 text-left font-mono text-[11.5px] hover:bg-accent"
                    title={entry}
                    onClick={() => {
                      editor.current?.setValue(entry);
                      setShowHistory(false);
                      editor.current?.focus();
                    }}
                  >
                    {entry.replaceAll(/\s+/g, " ")}
                  </button>
                </li>
              ))}
            </ul>
          ) : null}
        </div>
        <Button size="xs" variant="default" onClick={runNow} disabled={run.isPending}>
          <Play className="size-3" /> {run.isPending ? "Running…" : "Run"}
        </Button>
      </PanelHeader>
      <div ref={host} className="h-[38%] min-h-32 shrink-0 border-b border-border" />
      <div className="flex min-h-0 flex-1 flex-col">
        {run.error ? (
          <div className="flex flex-col gap-1 px-3.5 py-3 font-mono text-[12px]">
            <p className="text-danger">
              {cause &&
              typeof cause["statementIndex"] === "number" &&
              (result?.results.length ?? 0) === 0
                ? `Statement ${Number(cause["statementIndex"]) + 1}: `
                : ""}
              {run.error.message}
              {cause && typeof cause["code"] === "string" ? (
                <span className="ml-2 text-muted-foreground">{cause["code"]}</span>
              ) : null}
            </p>
            {cause && typeof cause["detail"] === "string" ? (
              <p className="text-muted-foreground">{cause["detail"]}</p>
            ) : null}
            {cause && typeof cause["hint"] === "string" ? (
              <p className="text-muted-foreground">Hint: {cause["hint"]}</p>
            ) : null}
            <p className="text-muted-foreground">Nothing was committed.</p>
          </div>
        ) : result && statement ? (
          <>
            <div className="flex h-9 shrink-0 items-center gap-2 border-b border-border px-3.5 text-[11.5px]">
              {result.results.length > 1 ? (
                <Segmented
                  value={String(Math.min(resultIndex, result.results.length - 1))}
                  onChange={(next) => setResultIndex(Number(next))}
                  options={result.results.map((entry, index) => ({
                    value: String(index),
                    label: `${index + 1} ${entry.command}`,
                  }))}
                />
              ) : null}
              <span className="font-mono">
                {statement.command} {statement.rowCount ?? `${statement.rows.length}+`}
              </span>
              {statement.truncated ? (
                <Badge tone="warning">first {statement.rows.length} rows</Badge>
              ) : null}
              <span className="text-muted-foreground">{statement.durationMs} ms</span>
              <span className="ml-auto text-muted-foreground">
                {result.readOnly ? "read only, rolled back" : "committed"}
              </span>
            </div>
            {statement.columns.length > 0 ? (
              <RowsGrid columns={statement.columns} rows={statement.rows} />
            ) : (
              <p className="px-3.5 py-3 text-[12px] text-muted-foreground">
                {statement.command || "Done"}
                {statement.rowCount !== null ? `, ${statement.rowCount} rows` : ""}.
              </p>
            )}
            {result.notices.length > 0 ? (
              <ul className="max-h-24 shrink-0 overflow-auto border-t border-border px-3.5 py-1.5 font-mono text-[11px] text-muted-foreground">
                {[...new Set(result.notices)].map((notice) => (
                  <li key={notice}>NOTICE: {notice}</li>
                ))}
              </ul>
            ) : null}
          </>
        ) : (
          <p className="px-3.5 py-3 text-[12px] text-muted-foreground">
            Results show here. Each run is one transaction: with write mode off it is read only, and
            with it on it commits only if every statement succeeds.
          </p>
        )}
      </div>
    </Panel>
  );
}
