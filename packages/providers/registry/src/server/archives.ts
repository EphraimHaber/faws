/**
 * Dropped archives, held on disk until they are discarded or the app closes.
 */
import { createReadStream, createWriteStream } from "node:fs";
import { open, rename, rm } from "node:fs/promises";
import path from "node:path";
import type { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { createGunzip, createZstdDecompress } from "node:zlib";

import type { ImageArchive } from "@faws/contracts";

import { outOfSpace, openDropFolder } from "./dropFolder.ts";
import { ImageArchiveError } from "./errors.ts";
import { compressionOf, readImageArchive, type LoadedImage } from "./image.ts";
import { TarFile } from "./tar.ts";

export interface StoredArchive {
  readonly view: ImageArchive;
  readonly dir: string;
  readonly images: ReadonlyMap<string, LoadedImage>;
}

const archives = new Map<string, StoredArchive>();

export function listArchives(): ImageArchive[] {
  return [...archives.values()].map((archive) => archive.view).toReversed();
}

export function findArchive(id: string): StoredArchive {
  const archive = archives.get(id);
  if (!archive) throw new ImageArchiveError("That archive is no longer open. Drop the file again.");
  return archive;
}

/** Streams a dropped file to disk and reads what images are in it. */
export async function receiveArchive(body: Readable, fileName: string): Promise<ImageArchive> {
  const dir = await openDropFolder("image");
  try {
    const received = path.join(dir, "received");
    await pipeline(body, createWriteStream(received, { mode: 0o600 }));
    const file = path.join(dir, "image.tar");
    await unwrap(received, file);
    const loaded = await readImageArchive(await TarFile.open(file), dir);
    const view: ImageArchive = {
      id: crypto.randomUUID(),
      fileName,
      format: loaded.format,
      addedAt: new Date().toISOString(),
      images: loaded.images.map((image) => image.view),
    };
    archives.set(view.id, {
      view,
      dir,
      images: new Map(loaded.images.map((image) => [image.view.id, image])),
    });
    return view;
  } catch (err) {
    await rm(dir, { recursive: true, force: true });
    if (outOfSpace(err)) {
      throw new ImageArchiveError("There is not enough free disk space to hold this image.");
    }
    throw err;
  }
}

export async function discardArchive(id: string): Promise<void> {
  const archive = archives.get(id);
  if (!archive) return;
  archives.delete(id);
  await rm(archive.dir, { recursive: true, force: true });
}

export async function discardAllArchives(): Promise<void> {
  await Promise.all([...archives.keys()].map(discardArchive));
}

/** Undoes `docker save | gzip`: layers are read by offset, which needs the plain tar. */
async function unwrap(received: string, file: string): Promise<void> {
  const handle = await open(received, "r");
  const head = Buffer.alloc(4);
  try {
    await handle.read(head, 0, 4, 0);
  } finally {
    await handle.close();
  }
  const compression = compressionOf(head);
  if (compression === null) return rename(received, file);
  if (compression === "xz" || compression === "bzip2") {
    throw new ImageArchiveError(
      `Archives compressed with ${compression} are not supported. Decompress it first, or use gzip or zstd.`,
    );
  }
  try {
    await pipeline(
      createReadStream(received),
      compression === "gzip" ? createGunzip() : createZstdDecompress(),
      createWriteStream(file, { mode: 0o600 }),
    );
  } catch (err) {
    if (outOfSpace(err)) throw err;
    throw new ImageArchiveError(
      "The archive could not be decompressed; it is damaged or cut short.",
    );
  }
  await rm(received);
}
