import { resolveServerOrigin } from "~/lib/apiUrl";
import type { DroppedFile } from "~/lib/dropped-files";

/**
 * Copies dropped files onto the machine an SSH session is connected to.
 *
 * One request per file, in order, so a folder's progress reads file by file
 * and one refused file (it exists, say) leaves the rest to carry on.
 */
export interface CopyProgress {
  /** Files finished, failed ones included. */
  readonly done: number;
  readonly total: number;
  readonly sentBytes: number;
  readonly totalBytes: number;
  readonly current: string | null;
  readonly failures: ReadonlyArray<{ path: string; message: string }>;
}

export interface CopyHandle {
  readonly promise: Promise<CopyProgress>;
  cancel(): void;
}

export function copyToSession(input: {
  sessionId: string;
  dest: string;
  files: ReadonlyArray<DroppedFile>;
  overwrite: boolean;
  onProgress: (progress: CopyProgress) => void;
}): CopyHandle {
  let cancelled = false;
  let request: XMLHttpRequest | null = null;
  const totalBytes = input.files.reduce((sum, entry) => sum + entry.file.size, 0);

  const promise = (async () => {
    let finishedBytes = 0;
    const failures: Array<{ path: string; message: string }> = [];
    let done = 0;
    const report = (current: string | null, inFlight: number) =>
      input.onProgress({
        done,
        total: input.files.length,
        sentBytes: finishedBytes + inFlight,
        totalBytes,
        current,
        failures: [...failures],
      });

    for (const entry of input.files) {
      if (cancelled) break;
      report(entry.path, 0);
      try {
        await new Promise<void>((resolve, reject) => {
          const xhr = new XMLHttpRequest();
          request = xhr;
          const url = new URL("/api/exec/upload", resolveServerOrigin());
          url.searchParams.set("session", input.sessionId);
          url.searchParams.set("dest", input.dest);
          url.searchParams.set("path", entry.path);
          url.searchParams.set("overwrite", input.overwrite ? "1" : "0");
          xhr.open("POST", url.toString());
          xhr.setRequestHeader("content-type", "application/octet-stream");
          xhr.upload.addEventListener("progress", (event) => report(entry.path, event.loaded));
          xhr.addEventListener("load", () => {
            if (xhr.status >= 200 && xhr.status < 300) resolve();
            else reject(new Error(messageOf(xhr)));
          });
          xhr.addEventListener("error", () =>
            reject(new Error("The server could not be reached.")),
          );
          xhr.addEventListener("abort", () => reject(new Error("Cancelled.")));
          xhr.send(entry.file);
        });
      } catch (err) {
        failures.push({
          path: entry.path,
          message: err instanceof Error ? err.message : String(err),
        });
      }
      finishedBytes += entry.file.size;
      done += 1;
    }
    report(null, 0);
    return {
      done,
      total: input.files.length,
      sentBytes: finishedBytes,
      totalBytes,
      current: null,
      failures,
    };
  })();

  return {
    promise,
    cancel() {
      cancelled = true;
      request?.abort();
    },
  };
}

function messageOf(xhr: XMLHttpRequest): string {
  try {
    const body = JSON.parse(xhr.responseText) as { message?: unknown };
    if (typeof body.message === "string") return body.message;
  } catch {
    // Not JSON; fall through to the status line.
  }
  return `The copy failed (${xhr.status}).`;
}
