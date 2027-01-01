import { byteSize } from "@faws/shared";
import { FolderOpen, Upload, X } from "lucide-react";
import * as React from "react";
import { useStore } from "zustand";

import { Button } from "~/components/ui/button";
import { TextAction } from "~/components/ui/text-action";
import type { Collected } from "~/features/registry/collect";
import type { UploadQueue } from "~/features/registry/uploads";
import {
  type DroppedFile,
  droppedFiles,
  pickedFiles,
  takeDroppedEntries,
} from "~/lib/dropped-files";

const carriesFiles = (event: React.DragEvent) => event.dataTransfer.types.includes("Files");

/**
 * A page that takes files anywhere on it, with buttons for choosing them
 * instead, how reading them is going, and what was left out.
 */
export function DropArea({
  queue,
  collect,
  hint,
  dropLabel,
  children,
}: {
  queue: Pick<UploadQueue<never>, "useUploads" | "add" | "cancel" | "dismissProblems">;
  collect: (files: ReadonlyArray<DroppedFile>) => Collected;
  /** What can be dropped, shown until something has been. */
  hint: React.ReactNode;
  dropLabel: string;
  children: React.ReactNode;
}) {
  const [over, setOver] = React.useState(false);
  // Moving onto a child leaves the parent, so entries are counted.
  const depth = React.useRef(0);
  const uploads = useStore(queue.useUploads);
  const fileInput = React.useRef<HTMLInputElement>(null);
  const folderInput = React.useRef<HTMLInputElement>(null);

  const take = (files: ReadonlyArray<DroppedFile>) => {
    const { files: wanted, problems } = collect(files);
    queue.add(wanted, problems);
  };

  return (
    <div
      className="relative flex min-h-0 flex-1 flex-col gap-3 overflow-auto"
      onDragEnter={(event) => {
        if (!carriesFiles(event)) return;
        event.preventDefault();
        depth.current += 1;
        setOver(true);
      }}
      onDragOver={(event) => {
        if (carriesFiles(event)) event.preventDefault();
      }}
      onDragLeave={() => {
        depth.current = Math.max(0, depth.current - 1);
        if (depth.current === 0) setOver(false);
      }}
      onDrop={(event) => {
        if (!carriesFiles(event)) return;
        event.preventDefault();
        depth.current = 0;
        setOver(false);
        void droppedFiles(takeDroppedEntries(event.dataTransfer)).then(take);
      }}
    >
      <div className="flex shrink-0 flex-wrap items-center gap-3 rounded-lg border border-dashed border-border bg-card/40 px-3.5 py-2.5">
        <Upload className="size-4 shrink-0 text-muted-foreground" strokeWidth={1.7} aria-hidden />
        <div className="min-w-60 flex-1 text-[12.5px] text-muted-foreground">{hint}</div>
        <Button onClick={() => fileInput.current?.click()}>
          <Upload className="size-3" /> Choose files
        </Button>
        <Button onClick={() => folderInput.current?.click()}>
          <FolderOpen className="size-3" /> Choose a folder
        </Button>
        <input
          ref={fileInput}
          type="file"
          multiple
          hidden
          aria-label="Choose files"
          onChange={(event) => {
            take(pickedFiles([...(event.target.files ?? [])]));
            event.target.value = "";
          }}
        />
        <input
          ref={folderInput}
          type="file"
          hidden
          aria-label="Choose a folder"
          {...{ webkitdirectory: "" }}
          onChange={(event) => {
            take(pickedFiles([...(event.target.files ?? [])]));
            event.target.value = "";
          }}
        />
      </div>

      {uploads.total > 0 ? (
        <div className="flex shrink-0 items-center gap-3 rounded-lg border border-border bg-card px-3.5 py-2 text-[12px]">
          <span className="min-w-0 flex-1 truncate">
            Reading {uploads.current ?? "files"}
            <span className="ml-2 font-mono text-[11px] text-muted-foreground tabular">
              {Math.min(uploads.done + 1, uploads.total)} of {uploads.total} ·{" "}
              {byteSize(uploads.sentBytes)} of {byteSize(uploads.totalBytes)}
            </span>
          </span>
          <Progress value={uploads.totalBytes ? uploads.sentBytes / uploads.totalBytes : 0} />
          <Button size="xs" variant="ghost" onClick={queue.cancel}>
            Stop
          </Button>
        </div>
      ) : null}

      {uploads.problems.length > 0 ? (
        <div className="shrink-0 rounded-lg border border-warning/35 bg-warning/8 px-3.5 py-2">
          <div className="flex items-center gap-2 text-[12px]">
            <span className="flex-1">
              {uploads.problems.length === 1
                ? "One file was left out"
                : `${uploads.problems.length} files were left out`}
            </span>
            <TextAction onClick={queue.dismissProblems}>dismiss</TextAction>
          </div>
          <ul className="mt-1 flex max-h-40 flex-col gap-1 overflow-auto text-[11.5px]">
            {uploads.problems.slice(0, 200).map((problem) => (
              <li key={`${problem.path} ${problem.reason}`} className="flex items-start gap-1.5">
                <X className="mt-0.5 size-3 shrink-0 text-warning" aria-hidden />
                <span className="min-w-0">
                  <span className="font-mono break-all">{problem.path}</span>{" "}
                  <span className="text-muted-foreground">{problem.reason}</span>
                </span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {children}

      {over ? (
        <div className="pointer-events-none absolute inset-0 z-30 grid place-items-center rounded-lg border-2 border-dashed border-primary bg-background/80">
          <p className="text-[14px]">{dropLabel}</p>
        </div>
      ) : null}
    </div>
  );
}

export function Progress({ value }: { value: number }) {
  const percent = Math.round(Math.min(1, Math.max(0, value)) * 100);
  return (
    <span
      role="progressbar"
      aria-valuenow={percent}
      aria-valuemin={0}
      aria-valuemax={100}
      className="relative h-1 w-24 shrink-0 overflow-hidden rounded-full bg-muted"
    >
      <span
        className="absolute inset-y-0 left-0 rounded-full bg-primary transition-[width]"
        style={{ width: `${percent}%` }}
      />
    </span>
  );
}
