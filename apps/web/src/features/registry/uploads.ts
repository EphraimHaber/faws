import { create, type StoreApi, type UseBoundStore } from "zustand";

import { resolveServerOrigin } from "~/lib/apiUrl";
import type { DroppedFile } from "~/lib/dropped-files";

/**
 * Dropped files on their way to the local server, which reads what is in them.
 *
 * Kept in a store rather than a page: a folder of images takes minutes to
 * read, and leaving the page to look something up should not lose it.
 */
export interface UploadState {
  readonly total: number;
  readonly done: number;
  readonly totalBytes: number;
  readonly sentBytes: number;
  readonly current: string | null;
  /** Files left out, with why, until they are dismissed. */
  readonly problems: ReadonlyArray<{ readonly path: string; readonly reason: string }>;
}

const IDLE: UploadState = {
  total: 0,
  done: 0,
  totalBytes: 0,
  sentBytes: 0,
  current: null,
  problems: [],
};

export interface UploadQueue<Answer> {
  readonly useUploads: UseBoundStore<StoreApi<UploadState>>;
  add(files: ReadonlyArray<DroppedFile>, problems?: UploadState["problems"]): void;
  cancel(): void;
  dismissProblems(): void;
  /** Called with each file's answer as it arrives. */
  onAnswer(listener: (answer: Answer) => void): () => void;
}

/** `path` is the route the files go to, one request each and in order. */
export function createUploadQueue<Answer>(
  path: string,
  problemsIn: (answer: Answer) => UploadState["problems"],
): UploadQueue<Answer> {
  const useUploads = create<UploadState>(() => IDLE);
  const listeners = new Set<(answer: Answer) => void>();
  const waiting: DroppedFile[] = [];
  let request: XMLHttpRequest | null = null;
  let working = false;

  const report = (problems: UploadState["problems"]) => {
    if (problems.length === 0) return;
    useUploads.setState((state) => ({ problems: [...state.problems, ...problems] }));
  };

  async function work(): Promise<void> {
    if (working) return;
    working = true;
    for (let next = waiting.shift(); next; next = waiting.shift()) {
      const { file, path: name } = next;
      const before = useUploads.getState().sentBytes;
      useUploads.setState({ current: name });
      try {
        const answer = await send<Answer>(path, next, {
          started: (xhr) => (request = xhr),
          progress: (sent) => useUploads.setState({ sentBytes: before + sent }),
        });
        report(problemsIn(answer));
        for (const listener of listeners) listener(answer);
      } catch (err) {
        if (!(err instanceof CancelledError)) {
          report([{ path: name, reason: err instanceof Error ? err.message : String(err) }]);
        }
      }
      request = null;
      useUploads.setState((state) => ({ done: state.done + 1, sentBytes: before + file.size }));
    }
    working = false;
    useUploads.setState((state) => ({ ...IDLE, problems: state.problems }));
  }

  return {
    useUploads,
    add(files, problems = []) {
      report(problems);
      if (files.length === 0) return;
      waiting.push(...files);
      useUploads.setState((state) => ({
        total: state.total + files.length,
        totalBytes: state.totalBytes + files.reduce((sum, entry) => sum + entry.file.size, 0),
      }));
      void work();
    },
    cancel() {
      waiting.length = 0;
      request?.abort();
    },
    dismissProblems: () => useUploads.setState({ problems: [] }),
    onAnswer(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
}

class CancelledError extends Error {}

/** `XMLHttpRequest`, since `fetch` cannot say how much of a body has gone. */
function send<Answer>(
  path: string,
  { file, path: name }: DroppedFile,
  on: { started(xhr: XMLHttpRequest): void; progress(sent: number): void },
): Promise<Answer> {
  return new Promise((resolve, reject) => {
    const url = new URL(path, resolveServerOrigin());
    url.searchParams.set("name", name);
    const xhr = new XMLHttpRequest();
    xhr.open("POST", url.toString());
    xhr.setRequestHeader("content-type", "application/octet-stream");
    xhr.upload.addEventListener("progress", (event) => on.progress(event.loaded));
    xhr.addEventListener("load", () => {
      let body: unknown = null;
      try {
        body = JSON.parse(xhr.responseText);
      } catch {
        // Not JSON; the status says what is left to say.
      }
      if (xhr.status >= 200 && xhr.status < 300) return resolve(body as Answer);
      const message = (body as { message?: unknown } | null)?.message;
      reject(new Error(typeof message === "string" ? message : `Refused (${xhr.status}).`));
    });
    xhr.addEventListener("error", () => reject(new Error("faws's server could not be reached.")));
    xhr.addEventListener("abort", () => reject(new CancelledError()));
    on.started(xhr);
    xhr.send(file);
  });
}
