/**
 * Files onto an SSH machine, over the connection its shell already rides.
 *
 * SFTP rather than the legacy `scp -t` sink: it is what OpenSSH's own `scp`
 * has used since 9.0, it creates folders and reports a missing one as an
 * error rather than as a byte on a pipe, and it needs no shell quoting. It
 * runs as a second channel on the session's connection, so it costs no second
 * login, jump chain or host-key question.
 */
import * as path from "node:path";
import { pipeline } from "node:stream/promises";

import { DomainError } from "@faws/kit";
import type { RemoteFiles } from "@faws/kit/server";

/** The part of ssh2's `SFTPWrapper` this uses, so a test can hand in a fake. */
export interface SftpLike {
  realpath(path: string, callback: (err: Error | undefined, absolute: string) => void): unknown;
  stat(
    path: string,
    callback: (err: Error | undefined, stats: { isDirectory(): boolean }) => void,
  ): unknown;
  mkdir(path: string, attributes: object, callback: (err: Error | undefined) => void): unknown;
  createWriteStream(
    path: string,
    options?: { flags?: string; mode?: number },
  ): NodeJS.WritableStream;
}

export class RemoteFileExistsError extends DomainError {
  readonly kind = "RemoteFileExists";
  readonly status = "CONFLICT";
  readonly path: string;
  constructor(path: string) {
    super(`${path} already exists on the machine. Turn on overwrite to replace it.`);
    this.path = path;
  }
  protected override details() {
    return { path: this.path };
  }
}

export class RemotePathError extends DomainError {
  readonly kind = "RemotePathError";
  readonly status = "BAD_REQUEST";
}

/** SFTP's "no such file" status, as ssh2 reports it on `err.code`. */
const NO_SUCH_FILE = 2;

function isMissing(err: unknown): boolean {
  return (err as { code?: unknown } | undefined)?.code === NO_SUCH_FILE;
}

function call<T>(fn: (done: (err: Error | undefined, value: T) => void) => unknown): Promise<T> {
  return new Promise((resolve, reject) => {
    fn((err, value) => (err ? reject(err) : resolve(value)));
  });
}

/**
 * Where a dropped file lands: a destination folder as typed (absolute, `~`,
 * `~/sub` or relative to the home), plus the file's path from what was
 * dropped. POSIX paths throughout, since the far end is.
 */
export function remotePath(home: string, destination: string, relative: string): string {
  const dest = destination.trim() || "~";
  const base =
    dest === "~"
      ? home
      : dest.startsWith("~/")
        ? path.posix.join(home, dest.slice(2))
        : path.posix.isAbsolute(dest)
          ? dest
          : path.posix.join(home, dest);
  const parts = relative.split("/").filter((part) => part.length > 0);
  if (parts.length === 0 || parts.some((part) => part === ".." || part === ".")) {
    throw new RemotePathError(`"${relative}" is not a file name that can be written.`);
  }
  return path.posix.join(base, ...parts);
}

export function sftpRemoteFiles(sftp: SftpLike): RemoteFiles {
  let home: Promise<string> | null = null;

  async function exists(target: string): Promise<{ directory: boolean } | null> {
    try {
      const stats = await call<{ isDirectory(): boolean }>((done) => sftp.stat(target, done));
      return { directory: stats.isDirectory() };
    } catch (err) {
      if (isMissing(err)) return null;
      throw err;
    }
  }

  async function mkdirp(dir: string): Promise<void> {
    const found = await exists(dir);
    if (found?.directory) return;
    if (found) throw new RemotePathError(`${dir} is a file, so nothing can be copied into it.`);
    const parent = path.posix.dirname(dir);
    if (parent !== dir) await mkdirp(parent);
    try {
      await call<void>((done) => sftp.mkdir(dir, {}, (err) => done(err, undefined)));
    } catch (err) {
      // Two files of one drop racing to create the same folder.
      if (!(await exists(dir))?.directory) throw err;
    }
  }

  return {
    home() {
      home ??= call<string>((done) => sftp.realpath(".", done));
      return home;
    },

    async put(target, body, { overwrite }) {
      await mkdirp(path.posix.dirname(target));
      if (!overwrite && (await exists(target))) {
        body.resume();
        throw new RemoteFileExistsError(target);
      }
      await pipeline(body, sftp.createWriteStream(target, { flags: overwrite ? "w" : "wx" }));
    },
  };
}
