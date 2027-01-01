import { describe, expect, it } from "vitest";

import { type Drop, DropReport } from "./dropReport.ts";

function report(drop: Partial<Drop>) {
  const lines: string[] = [];
  const made = new DropReport(
    { name: "report.csv", folder: false, files: 1, target: "/home/ops/report.csv", ...drop },
    (text) => lines.push(text),
  );
  return { made, lines };
}

describe("DropReport", () => {
  it("says when a file starts and where it landed", () => {
    const { made, lines } = report({});
    made.succeed();
    expect(lines).toEqual([
      "\r\n\x1b[36m⇡ uploading report.csv…\x1b[0m\r\n",
      "\r\n\x1b[32m✓ report.csv → /home/ops/report.csv\x1b[0m\r\n",
    ]);
    expect(made.done).toBe(true);
  });

  it("gives a file that failed its reason and nothing more", () => {
    const { made, lines } = report({});
    made.fail("/home/ops/report.csv already exists");
    expect(lines.slice(1)).toEqual([
      "\r\n\x1b[31m✗ /home/ops/report.csv already exists\x1b[0m\r\n",
    ]);
  });

  it("gives a folder one line at each end", () => {
    const { made, lines } = report({
      name: "site",
      folder: true,
      files: 3,
      target: "/srv/site",
    });
    made.succeed();
    made.succeed();
    expect(lines).toHaveLength(1);
    made.succeed();
    expect(lines.join("")).toContain("uploading site/ (3 files)…");
    expect(lines.at(-1)).toContain("✓ site/ (3 files) → /srv/site");
  });

  it("counts failures past the first few instead of listing them", () => {
    const { made, lines } = report({ name: null, files: 15, target: "/srv" });
    made.succeed();
    for (let i = 0; i < 14; i += 1) made.fail(`file ${i}`);
    expect(lines).toHaveLength(1 + 10 + 2);
    expect(lines.at(-2)).toContain("and 4 more");
    expect(lines.at(-1)).toContain("✗ 1 of 15 files → /srv");
  });

  it("says how far a stopped drop got", () => {
    const { made, lines } = report({ name: "site", folder: true, files: 3 });
    made.succeed();
    made.cutOff();
    // Its files are sent a few at a time, and each of those finds out.
    made.cutOff();
    made.succeed();
    expect(lines).toHaveLength(2);
    expect(lines.at(-1)).toContain("✗ site/ (3 files): the upload was stopped after 1 of 3 files");
  });

  it("does not let a file name write to the terminal", () => {
    const { lines } = report({ name: "a\x1b]0;owned\x07\r\nb" });
    expect(lines[0]).toBe("\r\n\x1b[36m⇡ uploading a?]0;owned???b…\x1b[0m\r\n");
  });
});
