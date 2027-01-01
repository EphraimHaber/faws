import type { ArchiveImage, ImageArchive, PackageDrop } from "@faws/contracts";
import { create } from "zustand";

import { createUploadQueue } from "./uploads";

/** What has been typed on the push page, kept while you look at something else. */
export interface PushDraft {
  /** The registry images go to; empty until one is chosen. */
  readonly registry: string;
  readonly selected: ReadonlySet<string>;
  /** Only what was typed over the suggestion, by row. */
  readonly edits: Readonly<Record<string, { repository?: string; tag?: string }>>;
  /** Refusals from before a push began, such as a tag that is taken. */
  readonly refusals: Readonly<Record<string, { target: string; error: unknown }>>;
}

export const usePushDraft = create<PushDraft>(() => ({
  registry: "",
  selected: new Set(),
  edits: {},
  refusals: {},
}));

export function editTarget(key: string, patch: { repository?: string; tag?: string }): void {
  usePushDraft.setState((state) => ({
    edits: { ...state.edits, [key]: { ...state.edits[key], ...patch } },
  }));
}

export function forgetEdits(key: string): void {
  usePushDraft.setState(({ edits: { [key]: _gone, ...edits } }) => ({ edits }));
}

export function setRefusal(key: string, target: string, error: unknown): void {
  usePushDraft.setState(({ refusals: { [key]: _old, ...refusals } }) => ({
    refusals: error === null ? refusals : { ...refusals, [key]: { target, error } },
  }));
}

/** An image under one of its names; an archive can give the same image several. */
export interface PushRow {
  readonly key: string;
  readonly archive: ImageArchive;
  readonly image: ArchiveImage;
  readonly name: string | null;
}

export function pushRows(archives: ReadonlyArray<ImageArchive>): PushRow[] {
  return archives.flatMap((archive) =>
    archive.images.flatMap((image) =>
      (image.names.length > 0 ? image.names : [null]).map((name) => ({
        key: `${archive.id}|${image.id}|${name ?? ""}`,
        archive,
        image,
        name,
      })),
    ),
  );
}

export const imageUploads = createUploadQueue<ImageArchive>("/api/registry/archive", () => []);
export const packageUploads = createUploadQueue<PackageDrop>(
  "/api/registry/packages",
  (drop) => drop.skipped,
);
