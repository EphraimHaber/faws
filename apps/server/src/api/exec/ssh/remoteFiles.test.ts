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
  const sftp: SftpLike = {
    realpath: (_path, callback) => callback(undefined, home),
    stat: (target, callback) => {
      if (dirs.has(target)) callback(undefined, { isDirectory: () => true });
      else if (files.has(target)) callback(undefined, { isDirectory: () => false });
      else callback(missing(), undefined as never);
    },
    mkdir: (target, _attributes, callback) => {
      dirs.add(target);
      callback(undefined);
    },
    createWriteStream: (target) => {
      const chunks: Buffer[] = [];
      return new Writable({
        write(chunk: Buffer, _encoding, done) {
          chunks.push(chunk);
          done();
        },
        final(done) {
          files.set(target, Buffer.concat(chunks).toString());
          done();
        },
      });
    },
  };
  return { sftp, dirs, files };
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

  it("reads the home once", async () => {
    const { sftp } = fakeSftp("/root");
    const remote = sftpRemoteFiles(sftp);
    expect(await remote.home()).toBe("/root");
  });
});
