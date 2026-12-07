import { byteSize } from "@faws/shared";
import { Upload, X } from "lucide-react";
import * as React from "react";

import { useDisabledReason } from "~/components/WriteGuard";
import { Button } from "~/components/ui/button";
import { type CopyHandle, type CopyProgress, copyToSession } from "~/features/terminal/files";
import type { DroppedFile } from "~/lib/dropped-files";
import type { TerminalSession } from "~/lib/terminal/sessions-model";

/**
 * The folder each machine last took a drop into, for the life of the window,
 * so a second drop onto the same host offers where the first one went.
 */
const lastDestination = new Map<string, string>();

/**
 * What a drop onto an SSH terminal turns into: where on the machine the files
 * go, then their progress.
 *
 * Asked rather than guessed, because the shell's working directory is the
 * remote shell's secret: the obvious place, "where I just cd'd to", is not a
 * thing the connection can see.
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
  const [dest, setDest] = React.useState(() => lastDestination.get(session.scope) ?? "~");
  const [overwrite, setOverwrite] = React.useState(false);
  const [progress, setProgress] = React.useState<CopyProgress | null>(null);
  const [finished, setFinished] = React.useState(false);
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
    });
    handle.current = copy;
    void copy.promise.then((result) => {
      setProgress(result);
      setFinished(true);
      // A clean copy says so briefly and gets out of the way.
      if (result.failures.length === 0) setTimeout(onDone, 2500);
    });
  };

  React.useEffect(() => () => handle.current?.cancel(), []);

  return (
    <div className="flex shrink-0 flex-col gap-1 border-b border-border bg-card px-3 py-1.5 text-[11.5px]">
      {progress === null ? (
        <form
          className="flex flex-wrap items-center gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            start();
          }}
        >
          <Upload className="size-3.5 text-muted-foreground" />
          <span className="max-w-64 truncate" title={what}>
            Copy {what} ({byteSize(totalBytes)}) to
          </span>
          <input
            value={dest}
            onChange={(event) => setDest(event.target.value)}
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
            <Button size="sm" type="submit" disabled={writeReason !== null || dest.trim() === ""}>
              Copy
            </Button>
            <Button size="sm" variant="ghost" type="button" onClick={onDone}>
              Cancel
            </Button>
          </span>
        </form>
      ) : (
        <div className="flex items-center gap-2 font-mono text-[10.5px]">
          <span className="w-64 truncate" title={progress.current ?? ""}>
            {finished
              ? progress.failures.length === 0
                ? `Copied ${progress.total} ${progress.total === 1 ? "file" : "files"} to ${dest}`
                : `Copied ${progress.total - progress.failures.length} of ${progress.total}`
              : (progress.current ?? "")}
          </span>
          <span className="h-1 w-40 overflow-hidden rounded bg-muted">
            <span
              className="block h-full bg-primary transition-[width]"
              style={{
                width: `${Math.round((progress.sentBytes / Math.max(1, progress.totalBytes)) * 100)}%`,
              }}
            />
          </span>
          <span className="tabular text-muted-foreground">
            {progress.done}/{progress.total} · {byteSize(progress.sentBytes)} /{" "}
            {byteSize(progress.totalBytes)}
          </span>
          <Button
            size="icon"
            variant="ghost"
            className="ml-auto"
            aria-label={finished ? "Dismiss" : "Cancel the copy"}
            onClick={() => {
              handle.current?.cancel();
              onDone();
            }}
          >
            <X className="size-3" />
          </Button>
        </div>
      )}
      {progress && progress.failures.length > 0 ? (
        <ul className="max-h-24 overflow-auto font-mono text-[10.5px] text-danger">
          {progress.failures.map((failure) => (
            <li key={failure.path}>
              {failure.path}: {failure.message}
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
