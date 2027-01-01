/**
 * Files onto an SSH machine, over the connection its shell already rides.
 *
 * SFTP rather than the legacy `scp -t` sink: it is what OpenSSH's own `scp`
 * has used since 9.0, it creates folders and reports a missing one as an
 * error rather than as a byte on a pipe, and it needs no shell quoting. It
 * runs as a second channel on the session's connection, so it costs no second
 * login, jump chain or host-key question.
 */
import { randomBytes } from "node:crypto";
import * as path from "node:path";
import { pipeline } from "node:stream/promises";

import { DomainError } from "@faws/kit";
import type { RemoteFiles } from "@faws/kit/server";

/** The part of ssh2's `SFTPWrapper` this uses, so a test can hand in a fake. */
export interface SftpLike {
  realpath(path: string, callback: (err: Error | undefined, absolute: string) => void): unknown;
  stat(
    path: string,
    callback: (err: Error | undefined, stats: { isDirectory(): boolean; mode: number }) => void,
  ): unknown;
  chmod(path: string, mode: number, callback: (err?: Error | null) => void): unknown;
  unlink(path: string, callback: (err?: Error | null) => void): unknown;
  /** Refuses a name that is taken. */
  rename(from: string, to: string, callback: (err?: Error | null) => void): unknown;
  /** Replaces a name that is taken. Throws on a server without the extension. */
  ext_openssh_rename(from: string, to: string, callback: (err?: Error | null) => void): unknown;
  mkdir(path: string, attributes: object, callback: (err?: Error | null) => void): unknown;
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
    super(`${path} already exists — rename it or turn on overwrite, then drop again`);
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
const PERMISSION_DENIED = 3;

function isMissing(err: unknown): boolean {
  return (err as { code?: unknown } | undefined)?.code === NO_SUCH_FILE;
}

function call<T>(
  fn: (done: (err: Error | null | undefined, value: T) => void) => unknown,
): Promise<T> {
  return new Promise((resolve, reject) => {
    fn((err, value) => (err ? reject(err) : resolve(value)));
  });
}

/**
 * The destination folder as typed: absolute, `~`, `~/sub` or relative to the
 * home. POSIX paths throughout, since the far end is.
 */
export function remoteFolder(home: string, destination: string): string {
  const dest = destination.trim() || "~";
  if (dest === "~") return home;
  if (dest.startsWith("~/")) return path.posix.join(home, dest.slice(2));
  return path.posix.isAbsolute(dest) ? path.posix.normalize(dest) : path.posix.join(home, dest);
}

/** Where a dropped file lands: that folder, plus the file's path from what was dropped. */
export function remotePath(home: string, destination: string, relative: string): string {
  const parts = relative.split("/").filter((part) => part.length > 0);
  if (parts.length === 0 || parts.some((part) => part === ".." || part === ".")) {
    throw new RemotePathError(`"${relative}" is not a file name that can be written.`);
  }
  return path.posix.join(remoteFolder(home, destination), ...parts);
}

export function sftpRemoteFiles(sftp: SftpLike): RemoteFiles {
  let home: Promise<string> | null = null;

  async function exists(target: string): Promise<{ directory: boolean; mode: number } | null> {
    try {
      const stats = await call<{ isDirectory(): boolean; mode: number }>((done) =>
        sftp.stat(target, done),
      );
      return { directory: stats.isDirectory(), mode: stats.mode };
    } catch (err) {
      if (isMissing(err)) return null;
      throw err;
    }
  }

  const done = (run: (callback: (err?: Error | null) => void) => unknown) =>
    call<void>((finish) => run((err) => finish(err, undefined)));

  async function mkdirp(dir: string): Promise<void> {
    const found = await exists(dir);
    if (found?.directory) return;
    if (found) throw new RemotePathError(`${dir} is a file, so nothing can be copied into it.`);
    const parent = path.posix.dirname(dir);
    if (parent !== dir) await mkdirp(parent);
    try {
      await done((callback) => sftp.mkdir(dir, {}, callback));
    } catch (err) {
      // Two files of one drop racing to create the same folder.
      if (!(await exists(dir))?.directory) throw err;
    }
  }

  /** A write stream whose file is known to have opened, so nothing is read for one that cannot. */
  function create(target: string, flags: string): Promise<NodeJS.WritableStream> {
    return new Promise((resolve, reject) => {
      const stream = sftp.createWriteStream(target, { flags });
      stream.once("open", () => {
        stream.removeListener("error", reject);
        resolve(stream);
      });
      stream.once("error", reject);
    });
  }

  async function replace(from: string, to: string): Promise<void> {
    try {
      await done((callback) => sftp.ext_openssh_rename(from, to, callback));
    } catch {
      await done((callback) => sftp.unlink(to, callback));
      await done((callback) => sftp.rename(from, to, callback));
    }
  }

  return {
    home() {
      home ??= call<string>((done) => sftp.realpath(".", done));
      return home;
    },

    async put(requested, body, { overwrite }) {
      await mkdirp(path.posix.dirname(requested));
      const found = await exists(requested);
      if (found?.directory) {
        throw new RemotePathError(`${requested} is a folder on the machine.`);
      }
      if (found && !overwrite) throw new RemoteFileExistsError(requested);
      // What a link points at is replaced, not the link.
      const target = found
        ? await call<string>((finish) => sftp.realpath(requested, finish))
        : requested;

      // Under another name until it is whole, so a copy that is cancelled or
      // cut off neither leaves half a file nor costs the one it was replacing.
      const part = `${target}.${randomBytes(4).toString("hex")}.part`;
      let stream: NodeJS.WritableStream;
      try {
        stream = await create(part, "wx");
      } catch (err) {
        // A file one may write in a folder one may not: only in place, then.
        if (!found || (err as { code?: unknown }).code !== PERMISSION_DENIED) throw err;
        await pipeline(body, await create(target, "w"));
        return;
      }
      let written = false;
      try {
        await pipeline(body, stream);
        written = true;
        if (found) {
          await done((callback) => sftp.chmod(part, found.mode & 0o7777, callback));
          await replace(part, target);
        } else {
          await done((callback) => sftp.rename(part, target, callback));
        }
      } catch (err) {
        await done((callback) => sftp.unlink(part, callback)).catch(() => undefined);
        // Somebody else made it while this was copying; SFTP only says "failure".
        if (!found && written && (await exists(target))) {
          throw new RemoteFileExistsError(target);
        }
        throw err;
      }
    },
  };
}
