import { describe, expect, it } from "vitest";

import { droppedFiles, type EntryLike, walkEntries } from "./dropped-files";

function file(name: string): EntryLike {
  return {
    name,
    isFile: true,
    isDirectory: false,
    file: (success) => success(new File([name], name)),
  };
}

/** A folder whose reader returns its children two at a time, like a real one in batches. */
function folder(name: string, children: EntryLike[]): EntryLike {
  return {
    name,
    isFile: false,
    isDirectory: true,
    createReader: () => {
      let offset = 0;
      return {
        readEntries: (success) => {
          const batch = children.slice(offset, offset + 2);
          offset += batch.length;
          success(batch);
        },
      };
    },
  };
}

describe("walkEntries", () => {
  it("lists every file under a dropped folder with its path from the folder down", async () => {
    const tree = folder("site", [
      file("index.html"),
      folder("css", [file("app.css"), file("print.css"), file("dark.css")]),
      folder("empty", []),
    ]);
    const files = await walkEntries([tree, file("README.md")]);
    expect(files.map((entry) => entry.path)).toEqual([
      "site/index.html",
      "site/css/app.css",
      "site/css/print.css",
      "site/css/dark.css",
      "README.md",
    ]);
  });
});

describe("droppedFiles", () => {
  it("falls back to the flat list when there are no entries", async () => {
    const plain = new File(["x"], "a.txt");
    const files = await droppedFiles({ entries: [], files: [plain] });
    expect(files).toEqual([{ file: plain, path: "a.txt" }]);
  });
});
