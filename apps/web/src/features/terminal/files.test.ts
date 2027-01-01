import { describe, expect, it } from "vitest";

import { droppedName } from "./files.ts";

const named = (...paths: string[]) => droppedName(paths.map((path) => ({ path })));

describe("droppedName", () => {
  it("names a single file, and a folder with a slash", () => {
    expect(named("report.csv")).toBe("report.csv");
    expect(named("site/index.html", "site/css/app.css")).toBe("site/");
    expect(named("site/index.html")).toBe("site/");
  });

  it("has no one name for several things", () => {
    expect(named("a.txt", "b.txt")).toBe("");
    expect(named("site/index.html", "a.txt")).toBe("");
  });
});
