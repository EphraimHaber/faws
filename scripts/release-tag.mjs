/**
 * Tags the app's current version if it has no tag yet, and says which tag it
 * made. Run by the version workflow once the "Version packages" pull request
 * has merged; a no-op on every other push to master.
 */
import { execFileSync } from "node:child_process";
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const { name, version } = JSON.parse(
  readFileSync(join(import.meta.dirname, "..", "apps", "desktop", "package.json"), "utf8"),
);
const tag = `v${version}`;
const git = (...args) => execFileSync("git", args, { encoding: "utf8" }).trim();

// What was tagged, one JSON object a line, for changesets/action to read. It
// warns when there is no file, so one is left even with nothing to tag.
const report = (...events) => {
  const file = process.env.CHANGESETS_OUTPUT;
  if (file) writeFileSync(file, events.map((event) => `${JSON.stringify(event)}\n`).join(""));
};

const exists = git("ls-remote", "--tags", "origin", `refs/tags/${tag}`).length > 0;
if (exists || version === "0.0.0") {
  console.log(`Nothing to tag (${tag} ${exists ? "exists" : "is unreleased"}).`);
  report();
} else {
  git("tag", "-a", tag, "-m", `faws ${version}`);
  git("push", "origin", tag);
  console.log(`Tagged ${tag}.`);
  report({ type: "git-tag", tag, packageName: name });
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `tag=${tag}\n`);
}
