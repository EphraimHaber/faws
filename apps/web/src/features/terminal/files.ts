import { resolveServerOrigin } from "~/lib/apiUrl";
import type { DroppedFile } from "~/lib/dropped-files";

/** Of the six connections a browser opens to one server, leaving some for the rest of the app. */
const AT_ONCE = 4;

/**
 * Copies dropped files onto the machine an SSH session is connected to.
 *
 * One request per file, a few at a time, so one refused file (it exists, say)
 * leaves the rest to carry on, and a folder of small ones is not mostly waiting.
 *
 * How it went is the server's to say, in the terminal itself; `onProblem` gets
 * only what the server was in no position to write there.
 */
export interface CopyProgress {
  /** Files finished, failed ones included. */
  readonly done: number;
  readonly total: number;
  readonly sentBytes: number;
  readonly totalBytes: number;
  readonly current: string | null;
}

export interface CopyHandle {
  /** The files whose names were taken on the machine, which were left alone. */
  readonly promise: Promise<ReadonlyArray<DroppedFile>>;
  cancel(): void;
}

export function copyToSession(input: {
  sessionId: string;
  dest: string;
  files: ReadonlyArray<DroppedFile>;
  overwrite: boolean;
  onProgress: (progress: CopyProgress) => void;
  onProblem: (message: string) => void;
}): CopyHandle {
  let cancelled = false;
  const requests = new Set<XMLHttpRequest>();

  const promise = (async () => {
    const taken: DroppedFile[] = [];
    // A file that has gone or cannot be read fails in the browser, which the
    // server would take for a cancelled drop; so those are left out first.
    const files: DroppedFile[] = [];
    for (const entry of input.files) {
      try {
        await entry.file.slice(0, 1).arrayBuffer();
        files.push(entry);
      } catch {
        input.onProblem(`${entry.path}: this file could not be read`);
      }
    }

    const totalBytes = files.reduce((sum, entry) => sum + entry.file.size, 0);
    const name = droppedName(input.files);
    const drop = crypto.randomUUID();
    const sent = new Map<DroppedFile, number>();
    let done = 0;
    let stopped = false;
    const report = (current: string) =>
      input.onProgress({
        done,
        total: files.length,
        sentBytes: [...sent.values()].reduce((sum, bytes) => sum + bytes, 0),
        totalBytes,
        current,
      });
    /** For what ends the whole drop, and is the same for every file of it. */
    const stop = (message: string) => {
      if (!stopped) input.onProblem(message);
      stopped = true;
    };

    const send = async (entry: DroppedFile) => {
      const url = new URL("/api/exec/upload", resolveServerOrigin());
      url.searchParams.set("session", input.sessionId);
      url.searchParams.set("dest", input.dest);
      url.searchParams.set("path", entry.path);
      url.searchParams.set("overwrite", input.overwrite ? "1" : "0");
      url.searchParams.set("drop", drop);
      url.searchParams.set("files", String(files.length));
      url.searchParams.set("name", name);

      const xhr = new XMLHttpRequest();
      requests.add(xhr);
      await new Promise<void>((resolve) => {
        xhr.open("POST", url.toString());
        xhr.setRequestHeader("content-type", "application/octet-stream");
        xhr.upload.addEventListener("progress", (event) => {
          sent.set(entry, event.loaded);
          report(entry.path);
        });
        xhr.addEventListener("loadend", () => resolve());
        xhr.send(entry.file);
      });
      requests.delete(xhr);
      if (cancelled) return;
      if (xhr.status === 0) {
        stop(`${name || entry.path}: the server could not be reached`);
        return;
      }
      if (xhr.status >= 300) {
        const { message, printed } = answerOf(xhr);
        if (xhr.status === 409 && !printed) stop(`${name || entry.path}: ${message}`);
        else if (!printed) input.onProblem(`${entry.path}: ${message}`);
        else if (xhr.status === 409) taken.push(entry);
      }
      sent.set(entry, entry.file.size);
      done += 1;
      report(entry.path);
    };

    const queue = files.values();
    await Promise.all(
      Array.from({ length: AT_ONCE }, async () => {
        // One iterator between them, so each file is taken once.
        for (const entry of queue) {
          if (cancelled || stopped) return;
          await send(entry);
        }
      }),
    );
    return cancelled ? [] : taken;
  })();

  return {
    promise,
    cancel() {
      cancelled = true;
      for (const request of requests) request.abort();
    },
  };
}

/** The one thing that was dropped, a folder with a slash after it, or nothing for several. */
export function droppedName(files: ReadonlyArray<Pick<DroppedFile, "path">>): string {
  const roots = new Set(
    files.map(({ path }) => {
      const slash = path.indexOf("/");
      return slash === -1 ? path : path.slice(0, slash + 1);
    }),
  );
  return roots.size === 1 ? ([...roots][0] ?? "") : "";
}

function answerOf(xhr: XMLHttpRequest): { message: string; printed: boolean } {
  try {
    const body = JSON.parse(xhr.responseText) as { message?: unknown; printed?: unknown };
    if (typeof body.message === "string") {
      return { message: body.message, printed: body.printed === true };
    }
  } catch {
    // Not JSON; fall through to the status line.
  }
  return { message: `the server answered ${xhr.status}`, printed: false };
}
