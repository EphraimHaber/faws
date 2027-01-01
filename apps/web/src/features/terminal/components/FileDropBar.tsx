import { byteSize } from "@faws/shared";
import { X } from "lucide-react";

import { Button } from "~/components/ui/button";
import type { Drop } from "~/features/terminal/useDrops";

/**
 * A drop that is being copied, and then the one thing that may be left to ask:
 * whether files that were already there should be replaced. How it went is
 * written in the terminal, not here.
 */
export function FileDropBar({ drop }: { drop: Drop }) {
  const { progress, taken } = drop;
  const asking = taken.length > 0;
  const what = taken.length === 1 ? (taken[0]?.path ?? "1 file") : `${taken.length} files`;
  return (
    <div className="flex shrink-0 items-center gap-2 border-b border-border bg-card px-3 py-1 font-mono text-[10.5px]">
      {asking ? (
        <>
          <span className="min-w-0 truncate" title={taken.map((entry) => entry.path).join("\n")}>
            {what} already {taken.length === 1 ? "exists" : "exist"} on the machine
          </span>
          <Button size="sm" variant="danger" onClick={drop.replace}>
            Replace
          </Button>
        </>
      ) : (
        <>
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
        </>
      )}
      <Button
        size="icon"
        variant="ghost"
        className="ml-auto"
        aria-label={asking ? "Keep what is there" : "Cancel the copy"}
        title={asking ? "Keep what is there" : "Cancel the copy"}
        onClick={drop.cancel}
      >
        <X className="size-3" />
      </Button>
    </div>
  );
}
