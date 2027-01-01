/**
 * Reads a tar file in place.
 *
 * Only an index is built: entries are read from the tar itself by offset, so
 * nothing in an archive is ever unpacked onto the disk and a hostile path in
 * it has nowhere to go.
 */
import { createReadStream } from "node:fs";
import { open, type FileHandle } from "node:fs/promises";
import { Readable } from "node:stream";

import { ImageArchiveError } from "./errors.ts";

/** A run of bytes in a file on this machine. */
export interface FileSlice {
  readonly file: string;
  readonly offset: number;
  readonly size: number;
}

const BLOCK = 512;
/** Manifests and configs are kilobytes; anything near this is not one. */
const MAX_DOCUMENT = 16 * 1024 * 1024;

export function readSlice(slice: FileSlice): Readable {
  // `end` is inclusive, so an empty slice cannot be expressed as a range.
  if (slice.size === 0) return Readable.from([]);
  return createReadStream(slice.file, {
    start: slice.offset,
    end: slice.offset + slice.size - 1,
    highWaterMark: 256 * 1024,
  });
}

export async function readBytes(slice: FileSlice, length = slice.size): Promise<Buffer> {
  const handle = await open(slice.file, "r");
  try {
    return await readAt(handle, slice.offset, Math.min(length, slice.size));
  } finally {
    await handle.close();
  }
}

async function readAt(handle: FileHandle, offset: number, length: number): Promise<Buffer> {
  const buffer = Buffer.alloc(length);
  let filled = 0;
  while (filled < length) {
    const { bytesRead } = await handle.read(buffer, filled, length - filled, offset + filled);
    if (bytesRead === 0) break;
    filled += bytesRead;
  }
  return buffer.subarray(0, filled);
}

export class TarFile {
  private readonly entries: ReadonlyMap<string, FileSlice>;
  private readonly links: ReadonlyMap<string, string>;

  private constructor(entries: ReadonlyMap<string, FileSlice>, links: ReadonlyMap<string, string>) {
    this.entries = entries;
    this.links = links;
  }

  /** Throws `ImageArchiveError` for anything that is not a complete tar. */
  static async open(
    file: string,
    notTar = "This is not an image archive. Drop the file written by docker save, podman save, skopeo or buildx.",
  ): Promise<TarFile> {
    const handle = await open(file, "r");
    try {
      const { size: fileSize } = await handle.stat();
      const entries = new Map<string, FileSlice>();
      const links = new Map<string, string>();
      let position = 0;
      let longName: string | null = null;
      let longLink: string | null = null;
      let pax: Record<string, string> = {};

      while (position + BLOCK <= fileSize) {
        const header = await readAt(handle, position, BLOCK);
        if (header.every((byte) => byte === 0)) break;
        if (!checksumMatches(header)) {
          throw new ImageArchiveError(
            position === 0
              ? notTar
              : "The archive is damaged: one of its entries does not check out.",
          );
        }
        const type = String.fromCharCode(header[156] ?? 0);
        const size = pax["size"] === undefined ? numeric(header, 124, 12) : Number(pax["size"]);
        const offset = position + BLOCK;
        if (!Number.isSafeInteger(size) || size < 0 || offset + size > fileSize) {
          throw new ImageArchiveError(
            "The archive is incomplete; it ends in the middle of a file.",
          );
        }
        position = offset + Math.ceil(size / BLOCK) * BLOCK;

        // Entries that describe the next one.
        if (type === "L" || type === "K" || type === "x" || type === "g") {
          if (size > MAX_DOCUMENT) throw new ImageArchiveError("The archive is damaged.");
          const body = await readAt(handle, offset, size);
          if (type === "L") longName = text(body, 0, body.length);
          else if (type === "K") longLink = text(body, 0, body.length);
          else if (type === "x") pax = parsePax(body);
          continue;
        }

        const prefix = text(header, 257, 5) === "ustar" ? text(header, 345, 155) : "";
        const short = text(header, 0, 100);
        const name = normalize(pax["path"] ?? longName ?? (prefix ? `${prefix}/${short}` : short));
        const target = pax["linkpath"] ?? longLink ?? text(header, 157, 100);
        longName = null;
        longLink = null;
        pax = {};

        if (type === "0" || type === "\0" || type === "7") {
          entries.set(name, { file, offset, size });
          links.delete(name);
        } else if (type === "2") {
          // A symlink is relative to its own folder; a hard link to the root.
          const folder = name.includes("/") ? name.slice(0, name.lastIndexOf("/")) : "";
          links.set(name, normalize(target.startsWith("/") ? target : `${folder}/${target}`));
        } else if (type === "1") {
          links.set(name, normalize(target));
        }
      }
      if (entries.size === 0) throw new ImageArchiveError("The archive is empty.");
      return new TarFile(entries, links);
    } finally {
      await handle.close();
    }
  }

  /** Every file in it, by its normalized path. */
  files(): IterableIterator<[string, FileSlice]> {
    return this.entries.entries();
  }

  find(path: string): FileSlice | null {
    let current = normalize(path);
    // Older `docker save` archives link a repeated layer to its first copy.
    for (let depth = 0; depth < 8; depth += 1) {
      const entry = this.entries.get(current);
      if (entry) return entry;
      const next = this.links.get(current);
      if (next === undefined) return null;
      current = next;
    }
    return null;
  }

  async document(path: string): Promise<Buffer | null> {
    const entry = this.find(path);
    if (!entry) return null;
    if (entry.size > MAX_DOCUMENT) throw new ImageArchiveError(`${path} is too large to be valid.`);
    return readBytes(entry);
  }

  async json(path: string): Promise<unknown> {
    const body = await this.document(path);
    return body === null ? null : parseJson(body, path);
  }
}

export function parseJson(body: Buffer, what: string): unknown {
  try {
    return JSON.parse(body.toString("utf8"));
  } catch {
    throw new ImageArchiveError(`${what} in the archive is not valid JSON.`);
  }
}

function text(buffer: Buffer, start: number, length: number): string {
  const slice = buffer.subarray(start, start + length);
  const end = slice.indexOf(0);
  return slice.subarray(0, end === -1 ? slice.length : end).toString("utf8");
}

/** Octal, or base 256 with the top bit set for files past 8 GiB. */
function numeric(buffer: Buffer, start: number, length: number): number {
  const first = buffer[start] ?? 0;
  if (first & 0x80) {
    let value = first & 0x7f;
    for (let index = start + 1; index < start + length; index += 1) {
      value = value * 256 + (buffer[index] ?? 0);
    }
    return value;
  }
  const digits = text(buffer, start, length).trim();
  return digits === "" ? 0 : Number.parseInt(digits, 8);
}

function checksumMatches(header: Buffer): boolean {
  let sum = 0;
  for (let index = 0; index < BLOCK; index += 1) {
    // The checksum field itself counts as spaces.
    sum += index >= 148 && index < 156 ? 32 : (header[index] ?? 0);
  }
  return sum === numeric(header, 148, 8);
}

/** Records of `<length> <key>=<value>\n`, the length counting the whole record in bytes. */
function parsePax(body: Buffer): Record<string, string> {
  const out: Record<string, string> = {};
  let position = 0;
  while (position < body.length) {
    const space = body.indexOf(32, position);
    if (space === -1) break;
    const length = Number(body.subarray(position, space).toString("latin1"));
    if (!Number.isInteger(length) || length <= 0) break;
    const record = body.subarray(space + 1, position + length - 1).toString("utf8");
    const equals = record.indexOf("=");
    if (equals > 0) out[record.slice(0, equals)] = record.slice(equals + 1);
    position += length;
  }
  return out;
}

function normalize(path: string): string {
  const out: string[] = [];
  for (const part of path.split("/")) {
    if (part === "" || part === ".") continue;
    if (part === "..") out.pop();
    else out.push(part);
  }
  return out.join("/");
}
