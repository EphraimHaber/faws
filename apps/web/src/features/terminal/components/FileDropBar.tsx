import { byteSize } from "@faws/shared";
import { useQuery } from "@tanstack/react-query";
import { Upload, X } from "lucide-react";
import * as React from "react";

import { useDisabledReason } from "~/components/WriteGuard";
import { Button } from "~/components/ui/button";
import { type CopyHandle, type CopyProgress, copyToSession } from "~/features/terminal/files";
import type { DroppedFile } from "~/lib/dropped-files";
import { focusTerminal, printProblem } from "~/lib/terminal/xterm";
import { trpc } from "~/lib/trpc";
import type { TerminalSession } from "~/lib/terminal/sessions-model";

/**
 * The folder each machine last took a drop into, for the life of the window:
 * what is offered when a machine cannot say where its shell is.
 */
const lastDestination = new Map<string, string>();

/**
 * What a drop onto an SSH terminal turns into: where on the machine the files
 * go, then their progress. It offers the folder the shell is in, so Enter is
 * the whole answer most of the time. How it went is written in the terminal.
 */
export function FileDropBar({
  session,
  files,
  onDone,
}: {
  session: TerminalSession;
  files: ReadonlyArray<DroppedFile>;
  onDone: () => void;
}) {
  const here = useQuery(
    trpc.exec.sessionFolder.queryOptions(
      { sessionId: session.id },
      // The shell may have moved since the last drop.
      { staleTime: 0, gcTime: 0, retry: false },
    ),
  );
  const [typed, setTyped] = React.useState<string | null>(null);
  const dest = typed ?? here.data ?? lastDestination.get(session.scope) ?? "~";
  const [started, setStarted] = React.useState(false);
  const [overwrite, setOverwrite] = React.useState(false);
  const [progress, setProgress] = React.useState<CopyProgress | null>(null);
  const handle = React.useRef<CopyHandle | null>(null);
  const writeReason = useDisabledReason("write");
  const overwriteReason = useDisabledReason("destructive");

  const totalBytes = files.reduce((sum, entry) => sum + entry.file.size, 0);
  const folders = new Set(
    files.filter((entry) => entry.path.includes("/")).map((entry) => entry.path.split("/")[0]),
  );
  const what =
    files.length === 1
      ? (files[0]?.path ?? "1 file")
      : `${files.length} files${folders.size > 0 ? ` in ${[...folders].join(", ")}` : ""}`;

  const start = () => {
    lastDestination.set(session.scope, dest);
    const copy = copyToSession({
      sessionId: session.id,
      dest,
      files,
      overwrite,
      onProgress: setProgress,
      onProblem: (message) => printProblem(session.id, message),
    });
    handle.current = copy;
    setStarted(true);
    void copy.promise.then(() => {
      onDone();
      focusTerminal(session.id);
    });
  };

  React.useEffect(() => () => handle.current?.cancel(), []);

  return (
    <div className="flex shrink-0 flex-col gap-1 border-b border-border bg-card px-3 py-1.5 text-[11.5px]">
      {!started ? (
        <form
          className="flex flex-wrap items-center gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            if (writeReason === null) start();
          }}
        >
          <Upload className="size-3.5 text-muted-foreground" />
          <span className="max-w-64 truncate" title={what}>
            Copy {what} ({byteSize(totalBytes)}) to
          </span>
          <input
            value={dest}
            onChange={(event) => setTyped(event.target.value)}
            aria-label="Folder on the machine"
            spellCheck={false}
            className="h-6 w-56 rounded-sm border border-border bg-background px-1.5 font-mono text-[11px]"
            autoFocus
          />
          <span className="text-muted-foreground">on {session.title}</span>
          <label
            className="flex items-center gap-1 text-muted-foreground"
            title={overwriteReason ?? "Replace files that already exist there"}
          >
            <input
              type="checkbox"
              checked={overwrite}
              disabled={overwriteReason !== null}
              onChange={(event) => setOverwrite(event.target.checked)}
            />
            overwrite
          </label>
          <span className="ml-auto flex items-center gap-1.5">
            {writeReason ? <span className="text-warning">{writeReason}</span> : null}
            <Button
              size="sm"
              type="submit"
              disabled={
                writeReason !== null || dest.trim() === "" || (here.isPending && typed === null)
              }
            >
              Copy
            </Button>
            <Button
              size="sm"
              variant="ghost"
              type="button"
              onClick={() => {
                onDone();
                focusTerminal(session.id);
              }}
            >
              Cancel
            </Button>
          </span>
        </form>
      ) : (
        <div className="flex items-center gap-2 font-mono text-[10.5px]">
          <span className="w-64 min-w-0 truncate" title={progress?.current ?? ""}>
            {progress?.current ?? "Reading what was dropped..."}
          </span>
          <span className="h-1 w-40 overflow-hidden rounded bg-muted">
            <span
              className="block h-full bg-primary transition-[width]"
              style={{
                width: `${Math.round(((progress?.sentBytes ?? 0) / Math.max(1, progress?.totalBytes ?? 1)) * 100)}%`,
              }}
            />
          </span>
          {progress ? (
            <span className="tabular shrink-0 whitespace-nowrap text-muted-foreground">
              {progress.done}/{progress.total} · {byteSize(progress.sentBytes)} /{" "}
              {byteSize(progress.totalBytes)}
            </span>
          ) : null}
          <Button
            size="icon"
            variant="ghost"
            className="ml-auto"
            aria-label="Cancel the copy"
            onClick={() => {
              handle.current?.cancel();
              onDone();
            }}
          >
            <X className="size-3" />
          </Button>
        </div>
      )}
    </div>
  );
}
