import * as React from "react";

import { useDisabledReason } from "~/components/WriteGuard";
import {
  type CopyHandle,
  type CopyProgress,
  copyToSession,
  droppedName,
} from "~/features/terminal/files";
import type { DroppedFile } from "~/lib/dropped-files";
import { queryClient } from "~/lib/query-client";
import { printProblem } from "~/lib/terminal/xterm";
import { trpc } from "~/lib/trpc";

/** One drop onto a terminal, from when it lands until there is nothing left to say about it. */
export interface Drop {
  readonly id: string;
  readonly progress: CopyProgress | null;
  /** Files left alone because their names were taken, once the rest are through. */
  readonly taken: ReadonlyArray<DroppedFile>;
  cancel(): void;
  /** Copies those again, over what is there. */
  replace(): void;
}

/**
 * Copies what is dropped onto a terminal, at once, into the folder its shell
 * is in, or the home directory of a machine that cannot say.
 *
 * Begun by the drop itself and not by something that renders because of it:
 * an effect can run twice, and this writes on someone's machine.
 */
export function useDrops(sessionId: string) {
  const [drops, setDrops] = React.useState<ReadonlyArray<Drop>>([]);
  const running = React.useRef(new Map<string, CopyHandle>());
  const writeReason = useDisabledReason("write");
  const mayReplace = useDisabledReason("destructive") === null;
  // Asked when a copy ends, which can be long after the render that began it.
  const mayReplaceNow = React.useRef(mayReplace);
  React.useEffect(() => {
    mayReplaceNow.current = mayReplace;
  }, [mayReplace]);

  React.useEffect(() => {
    const handles = running.current;
    return () => handles.forEach((handle) => handle.cancel());
  }, []);

  function copy(files: ReadonlyArray<DroppedFile>, dest: string | null, overwrite: boolean): void {
    const id = crypto.randomUUID();
    let cancelled = false;
    const change = (next: Partial<Drop>) =>
      setDrops((before) => before.map((drop) => (drop.id === id ? { ...drop, ...next } : drop)));
    const remove = () => {
      running.current.delete(id);
      setDrops((before) => before.filter((drop) => drop.id !== id));
    };
    const cancel = () => {
      cancelled = true;
      running.current.get(id)?.cancel();
      remove();
    };
    setDrops((before) => [...before, { id, progress: null, taken: [], cancel, replace: remove }]);

    void (async () => {
      const folder = dest ?? (await shellFolder(sessionId)) ?? "~";
      if (cancelled) return;
      const handle = copyToSession({
        sessionId,
        dest: folder,
        files,
        overwrite,
        onProgress: (progress) => change({ progress }),
        onProblem: (message) => printProblem(sessionId, message),
      });
      running.current.set(id, handle);
      const taken = await handle.promise;
      if (cancelled) return;
      if (taken.length === 0 || !mayReplaceNow.current) {
        remove();
        return;
      }
      running.current.delete(id);
      change({
        taken,
        replace: () => {
          remove();
          // The same folder, wherever the shell has gone since.
          copy(taken, folder, true);
        },
      });
    })();
  }

  return {
    drops,
    start(files: ReadonlyArray<DroppedFile>): void {
      if (writeReason === null) copy(files, null, false);
      else {
        const what = droppedName(files) || `${files.length} files`;
        printProblem(
          sessionId,
          `${what} not copied: ${writeReason} Allow writes, then drop again.`,
        );
      }
    },
  };
}

async function shellFolder(sessionId: string): Promise<string | null> {
  try {
    return await queryClient.fetchQuery(
      // The shell may have moved since the last drop.
      trpc.exec.sessionFolder.queryOptions(
        { sessionId },
        { staleTime: 0, gcTime: 0, retry: false },
      ),
    );
  } catch {
    return null;
  }
}
