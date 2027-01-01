/**
 * Reads a zip file in place, by its central directory.
 *
 * Entries are only ever read to memory or to a path this app chose, so a
 * hostile path in one has nowhere to go.
 */
import { createWriteStream } from "node:fs";
import { open, type FileHandle } from "node:fs/promises";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { createInflateRaw, inflateRawSync } from "node:zlib";

import { PackageFileError } from "../errors.ts";
import { type FileSlice, readBytes, readSlice } from "../tar.ts";

const MAX_DOCUMENT = 16 * 1024 * 1024;
const MAX_ENTRIES = 200_000;

export interface ZipEntry {
  readonly name: string;
  readonly method: number;
  readonly encrypted: boolean;
  readonly compressedSize: number;
  readonly size: number;
  readonly headerOffset: number;
}

const damaged = () => new PackageFileError("The zip file is damaged or cut short.");

export class ZipFile {
  readonly entries: ReadonlyArray<ZipEntry>;
  private readonly file: string;

  private constructor(file: string, entries: ReadonlyArray<ZipEntry>) {
    this.file = file;
    this.entries = entries;
  }

  static async open(file: string): Promise<ZipFile> {
    const handle = await open(file, "r");
    try {
      const { size } = await handle.stat();
      // The end record is 22 bytes and a comment of at most 64 KiB.
      const tail = await bytes(handle, Math.max(0, size - 65_557), Math.min(size, 65_557));
      const at = tail.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
      if (at === -1 || at + 22 > tail.length) throw damaged();
      let count = tail.readUInt16LE(at + 10);
      let length = tail.readUInt32LE(at + 12);
      let offset = tail.readUInt32LE(at + 16);

      // Zip64 keeps the real numbers in a record of its own.
      if (count === 0xffff || length === 0xffffffff || offset === 0xffffffff) {
        const locator = at - 20;
        if (locator < 0 || tail.readUInt32LE(locator) !== 0x07064b50) throw damaged();
        const record = await bytes(handle, Number(tail.readBigUInt64LE(locator + 8)), 56);
        if (record.length < 56 || record.readUInt32LE(0) !== 0x06064b50) throw damaged();
        count = Number(record.readBigUInt64LE(32));
        length = Number(record.readBigUInt64LE(40));
        offset = Number(record.readBigUInt64LE(48));
      }
      if (count > MAX_ENTRIES || length > 256 * 1024 * 1024 || offset + length > size) {
        throw damaged();
      }
      return new ZipFile(file, directory(await bytes(handle, offset, length), count));
    } finally {
      await handle.close();
    }
  }

  async document(entry: ZipEntry): Promise<Buffer> {
    if (entry.size > MAX_DOCUMENT) throw new PackageFileError(`${entry.name} is too large.`);
    const raw = await readBytes(await this.slice(entry));
    if (entry.method === 0) return raw;
    try {
      return inflateRawSync(raw, { maxOutputLength: MAX_DOCUMENT });
    } catch {
      throw damaged();
    }
  }

  async extract(entry: ZipEntry, target: string): Promise<void> {
    const source = readSlice(await this.slice(entry));
    let written = 0;
    // The directory says how large an entry is; more than that is a bomb.
    const limit = new Transform({
      transform(chunk: Buffer, _encoding, done) {
        written += chunk.length;
        if (written > entry.size) done(damaged());
        else done(null, chunk);
      },
    });
    const sink = createWriteStream(target, { mode: 0o600 });
    if (entry.method === 0) await pipeline(source, limit, sink);
    else await pipeline(source, createInflateRaw(), limit, sink);
    if (written !== entry.size) throw damaged();
  }

  /** The entry's bytes, past its own header, whose name and extra lengths can differ. */
  private async slice(entry: ZipEntry): Promise<FileSlice> {
    if (entry.encrypted) throw new PackageFileError("The zip file is protected by a password.");
    if (entry.method !== 0 && entry.method !== 8) {
      throw new PackageFileError("The zip file uses a compression faws does not read.");
    }
    const header = await readBytes({ file: this.file, offset: entry.headerOffset, size: 30 });
    if (header.length < 30 || header.readUInt32LE(0) !== 0x04034b50) throw damaged();
    return {
      file: this.file,
      offset: entry.headerOffset + 30 + header.readUInt16LE(26) + header.readUInt16LE(28),
      size: entry.compressedSize,
    };
  }
}

function directory(buffer: Buffer, count: number): ZipEntry[] {
  const entries: ZipEntry[] = [];
  let at = 0;
  for (let index = 0; index < count; index += 1) {
    if (at + 46 > buffer.length || buffer.readUInt32LE(at) !== 0x02014b50) throw damaged();
    const nameLength = buffer.readUInt16LE(at + 28);
    const extraLength = buffer.readUInt16LE(at + 30);
    const commentLength = buffer.readUInt16LE(at + 32);
    const name = buffer.toString("utf8", at + 46, at + 46 + nameLength).replaceAll("\\", "/");
    let compressedSize = buffer.readUInt32LE(at + 20);
    let size = buffer.readUInt32LE(at + 24);
    let headerOffset = buffer.readUInt32LE(at + 42);

    const extra = buffer.subarray(at + 46 + nameLength, at + 46 + nameLength + extraLength);
    for (let field = 0; field + 4 <= extra.length;) {
      const length = extra.readUInt16LE(field + 2);
      if (extra.readUInt16LE(field) === 1) {
        // Only the numbers that did not fit are here, in this order.
        let position = field + 4;
        const next = () => {
          if (position + 8 > extra.length) throw damaged();
          position += 8;
          return Number(extra.readBigUInt64LE(position - 8));
        };
        if (size === 0xffffffff) size = next();
        if (compressedSize === 0xffffffff) compressedSize = next();
        if (headerOffset === 0xffffffff) headerOffset = next();
      }
      field += 4 + length;
    }

    if (!name.endsWith("/")) {
      entries.push({
        name,
        method: buffer.readUInt16LE(at + 10),
        encrypted: (buffer.readUInt16LE(at + 8) & 1) === 1,
        compressedSize,
        size,
        headerOffset,
      });
    }
    at += 46 + nameLength + extraLength + commentLength;
  }
  return entries;
}

async function bytes(handle: FileHandle, offset: number, length: number): Promise<Buffer> {
  const buffer = Buffer.alloc(length);
  let filled = 0;
  while (filled < length) {
    const { bytesRead } = await handle.read(buffer, filled, length - filled, offset + filled);
    if (bytesRead === 0) break;
    filled += bytesRead;
  }
  return buffer.subarray(0, filled);
}
