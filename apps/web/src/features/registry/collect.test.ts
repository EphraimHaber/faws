import { describe, expect, it } from "vitest";

import { collectImages, collectPackages } from "./collect";
import { packTar } from "./tar";

const dropped = (...paths: string[]) =>
  paths.map((path) => ({ path, file: new File(["x"], path) }));
const paths = (collected: { files: ReadonlyArray<{ path: string }> }) =>
  collected.files.map((entry) => entry.path);

describe("what is taken from a dropped folder", () => {
  it("is the archives in it, and anything dropped by itself", () => {
    const files = dropped("set/base/ubi9.tar", "set/README.md", "set/app.tar.gz", "odd-name");
    expect(paths(collectImages(files))).toEqual([
      "set/base/ubi9.tar",
      "set/app.tar.gz",
      "odd-name",
    ]);
  });

  it("is an unpacked image as one archive, under its folder's name", () => {
    const collected = collectImages(
      dropped("set/app/oci-layout", "set/app/index.json", "set/app/blobs/sha256/ab", "set/b.tar"),
    );
    expect(paths(collected)).toEqual(["set/b.tar", "set/app.tar"]);
  });

  it("is said to be nothing when it is", () => {
    const collected = collectPackages(dropped("src/index.ts", "src/package.json"));
    expect(collected.files).toEqual([]);
    expect(collected.problems).toEqual([
      { path: "src", reason: expect.stringContaining(".crate") },
    ]);
  });
});

describe("packTar", () => {
  it("writes blocks a reader can follow, long names included", async () => {
    const long = `${"deep/".repeat(30)}file`;
    const bytes = new Uint8Array(
      await packTar([
        { path: "a.txt", file: new Blob(["hello"]) },
        { path: long, file: new Blob(["y"]) },
      ]).arrayBuffer(),
    );
    const text = (from: number, to: number) =>
      new TextDecoder().decode(bytes.slice(from, to)).replaceAll("\0", "");
    expect(bytes.length % 512).toBe(0);
    expect(text(0, 100)).toBe("a.txt");
    expect(text(512, 1024)).toBe("hello");
    expect(text(1024, 1124)).toBe("././@LongLink");
    expect(text(1536, 2048)).toBe(long);
  });
});
