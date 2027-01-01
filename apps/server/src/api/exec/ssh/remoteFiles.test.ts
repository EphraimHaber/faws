import { Readable, Writable } from "node:stream";

import { describe, expect, it } from "vitest";

import {
  RemoteFileExistsError,
  remotePath,
  type SftpLike,
  sftpRemoteFiles,
} from "./remoteFiles.ts";

const missing = () => Object.assign(new Error("No such file"), { code: 2 });

/** An in-memory far end: folders as a set, files as a map. */
function fakeSftp(home = "/home/ops") {
  const dirs = new Set(["/", "/home", home]);
  const files = new Map<string, string>();
  const modes = new Map<string, number>();
  const locked = new Set<string>();
  const failure = Object.assign(new Error("Failure"), { code: 4 });
  const move = (from: string, to: string) => {
    files.set(to, files.get(from) ?? "");
    modes.set(to, modes.get(from) ?? 0o644);
    files.delete(from);
  };
  const sftp: SftpLike = {
    realpath: (target, callback) => callback(undefined, target === "." ? home : target),
    stat: (target, callback) => {
      if (dirs.has(target)) callback(undefined, { isDirectory: () => true, mode: 0o40755 });
      else if (files.has(target)) {
        callback(undefined, { isDirectory: () => false, mode: modes.get(target) ?? 0o100644 });
      } else callback(missing(), undefined as never);
    },
    mkdir: (target, _attributes, callback) => {
      dirs.add(target);
      callback(undefined);
    },
    chmod: (target, mode, callback) => {
      modes.set(target, mode);
      callback(undefined);
    },
    unlink: (target, callback) => callback(files.delete(target) ? undefined : missing()),
    rename: (from, to, callback) => {
      if (files.has(to)) return callback(failure);
      move(from, to);
      callback(undefined);
    },
    ext_openssh_rename: (from, to, callback) => {
      move(from, to);
      callback(undefined);
    },
    createWriteStream: (target, options) => {
      const stream = new Writable({
        write(chunk: Buffer, _encoding, done) {
          files.set(target, (files.get(target) ?? "") + chunk.toString());
          done();
        },
      });
      process.nextTick(() => {
        if (options?.flags === "wx" && locked.has(target.slice(0, target.lastIndexOf("/")))) {
          stream.destroy(Object.assign(new Error("Permission denied"), { code: 3 }));
          return;
        }
        files.set(target, "");
        stream.emit("open");
      });
      return stream;
    },
  };
  return { sftp, dirs, files, modes, locked };
}

describe("remotePath", () => {
  it("starts ~, ~/sub and a relative folder from the home", () => {
    expect(remotePath("/home/ops", "~", "a.txt")).toBe("/home/ops/a.txt");
    expect(remotePath("/home/ops", "~/drop", "site/index.html")).toBe(
      "/home/ops/drop/site/index.html",
    );
    expect(remotePath("/home/ops", "tmp", "a.txt")).toBe("/home/ops/tmp/a.txt");
    expect(remotePath("/home/ops", "/srv/www/", "a.txt")).toBe("/srv/www/a.txt");
  });

  it("refuses a dropped name that climbs out of the destination", () => {
    expect(() => remotePath("/home/ops", "~", "../etc/passwd")).toThrow();
    expect(() => remotePath("/home/ops", "~", "")).toThrow();
  });
});

describe("sftpRemoteFiles", () => {
  it("creates the folders a file needs and writes it", async () => {
    const { sftp, dirs, files } = fakeSftp();
    const remote = sftpRemoteFiles(sftp);
    await remote.put("/home/ops/site/css/app.css", Readable.from(["body{}"]), {
      overwrite: false,
    });
    expect(dirs.has("/home/ops/site/css")).toBe(true);
    expect(files.get("/home/ops/site/css/app.css")).toBe("body{}");
  });

  it("refuses to replace a file unless asked", async () => {
    const { sftp, files } = fakeSftp();
    files.set("/home/ops/a.txt", "old");
    const remote = sftpRemoteFiles(sftp);
    await expect(
      remote.put("/home/ops/a.txt", Readable.from(["new"]), { overwrite: false }),
    ).rejects.toBeInstanceOf(RemoteFileExistsError);
    await remote.put("/home/ops/a.txt", Readable.from(["new"]), { overwrite: true });
    expect(files.get("/home/ops/a.txt")).toBe("new");
  });

  it("leaves nothing behind when the copy is cut off", async () => {
    const { sftp, files } = fakeSftp();
    files.set("/home/ops/a.txt", "old");
    const remote = sftpRemoteFiles(sftp);
    const cutOff = () =>
      Readable.from(
        (async function* () {
          yield "half";
          throw new Error("aborted");
        })(),
      );
    await expect(remote.put("/home/ops/new.txt", cutOff(), { overwrite: false })).rejects.toThrow(
      "aborted",
    );
    await expect(remote.put("/home/ops/a.txt", cutOff(), { overwrite: true })).rejects.toThrow(
      "aborted",
    );
    expect([...files]).toEqual([["/home/ops/a.txt", "old"]]);
  });

  it("keeps the permissions of a file it replaces", async () => {
    const { sftp, files, modes } = fakeSftp();
    files.set("/home/ops/run.sh", "old");
    modes.set("/home/ops/run.sh", 0o100755);
    await sftpRemoteFiles(sftp).put("/home/ops/run.sh", Readable.from(["new"]), {
      overwrite: true,
    });
    expect(files.get("/home/ops/run.sh")).toBe("new");
    expect(modes.get("/home/ops/run.sh")).toBe(0o755);
  });

  it("replaces in place where the folder takes no new files", async () => {
    const { sftp, files, locked } = fakeSftp();
    files.set("/home/ops/app.conf", "old");
    locked.add("/home/ops");
    const remote = sftpRemoteFiles(sftp);
    await remote.put("/home/ops/app.conf", Readable.from(["new"]), { overwrite: true });
    expect(files.get("/home/ops/app.conf")).toBe("new");
    await expect(
      remote.put("/home/ops/b.txt", Readable.from(["x"]), { overwrite: false }),
    ).rejects.toThrow("Permission denied");
  });

  it("reads the home once", async () => {
    const { sftp } = fakeSftp("/root");
    const remote = sftpRemoteFiles(sftp);
    expect(await remote.home()).toBe("/root");
  });
});
