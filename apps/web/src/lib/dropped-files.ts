/**
 * Files dragged in from the operating system, with folders walked.
 *
 * `dataTransfer.files` lists a dropped folder as one empty, unreadable entry,
 * so every drop target that should accept a folder reads the entries API
 * instead. Each file comes back with its path relative to what was dropped:
 * dropping `site/` yields `site/index.html` and `site/css/app.css`.
 */

export interface DroppedFile {
  readonly file: File;
  /** Forward-slash path from the dropped item down, the item's own name first. */
  readonly path: string;
}

/**
 * The part of `FileSystemEntry` this reads, so a test can hand in plain
 * objects. The real one is what `DataTransferItem.webkitGetAsEntry` returns.
 */
export interface EntryLike {
  readonly name: string;
  readonly isFile: boolean;
  readonly isDirectory: boolean;
  file?(success: (file: File) => void, failure?: (err: unknown) => void): void;
  createReader?(): {
    readEntries(success: (entries: EntryLike[]) => void, failure?: (err: unknown) => void): void;
  };
}

/**
 * Takes what a drop event carries, synchronously.
 *
 * The items list is only readable during the event itself; after the first
 * `await` the browser has emptied it. So the entries are taken here, inside
 * the handler, and walked afterwards by `walkEntries`.
 */
export function takeDroppedEntries(transfer: DataTransfer): {
  entries: EntryLike[];
  files: File[];
} {
  const entries: EntryLike[] = [];
  for (const item of transfer.items) {
    if (item.kind !== "file") continue;
    const entry = item.webkitGetAsEntry?.() as EntryLike | null | undefined;
    if (entry) entries.push(entry);
  }
  return { entries, files: [...transfer.files] };
}

/** Every file under the entries, depth first, in the order the reader gives them. */
export async function walkEntries(entries: ReadonlyArray<EntryLike>): Promise<DroppedFile[]> {
  const out: DroppedFile[] = [];
  for (const entry of entries) await walk(entry, "", out);
  return out;
}

/**
 * What a drop holds, as files with paths. Falls back to the flat file list
 * where the entries API is missing, which loses folders but not files.
 */
export async function droppedFiles(taken: {
  entries: ReadonlyArray<EntryLike>;
  files: ReadonlyArray<File>;
}): Promise<DroppedFile[]> {
  if (taken.entries.length === 0) return taken.files.map((file) => ({ file, path: file.name }));
  return walkEntries(taken.entries);
}

/** Files chosen with a `webkitdirectory` input, which carry their own relative path. */
export function pickedFiles(files: ReadonlyArray<File>): DroppedFile[] {
  return files.map((file) => ({ file, path: file.webkitRelativePath || file.name }));
}

async function walk(entry: EntryLike, parent: string, out: DroppedFile[]): Promise<void> {
  const path = parent ? `${parent}/${entry.name}` : entry.name;
  if (entry.isFile && entry.file) {
    const read = entry.file.bind(entry);
    out.push({ file: await new Promise<File>((resolve, reject) => read(resolve, reject)), path });
    return;
  }
  if (entry.isDirectory && entry.createReader) {
    const reader = entry.createReader();
    // `readEntries` hands back a batch at a time (about a hundred in
    // Chromium) and an empty batch once the folder is exhausted.
    for (;;) {
      const batch = await new Promise<EntryLike[]>((resolve, reject) =>
        reader.readEntries(resolve, reject),
      );
      if (batch.length === 0) break;
      for (const child of batch) await walk(child, path, out);
    }
  }
}
