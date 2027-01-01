/**
 * Lists the downloads of both Mac architectures in `latest-mac.yml`.
 *
 *   node scripts/mac-manifest.mjs <release folder>
 *
 * Each architecture is built on its own runner, and each uploads a manifest
 * naming only its own files, so the release keeps whichever came last. This
 * adds what is missing from the files themselves. arm64 stays first, which is
 * the one an app from before 0.5.1 takes whatever Mac it is on.
 */
import { createHash } from "node:crypto";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const dir = process.argv[2];
if (!dir) {
  console.error("Usage: node scripts/mac-manifest.mjs <release folder>");
  process.exit(1);
}

const path = join(dir, "latest-mac.yml");
const manifest = readFileSync(path, "utf8");
const block = /^files:\n(?:[ ]+.*\n)+/m;
if (!block.test(manifest)) throw new Error(`${path} has no list of files.`);

const names = readdirSync(dir).filter((name) => /-(arm64|x64)\.(zip|dmg)$/.test(name));
for (const arch of ["arm64", "x64"]) {
  for (const ext of ["zip", "dmg"]) {
    if (!names.some((name) => name.endsWith(`-${arch}.${ext}`))) {
      throw new Error(`The release has no ${arch} ${ext}.`);
    }
  }
}

const rank = (name) => (name.includes("-arm64.") ? 0 : 2) + (name.endsWith(".zip") ? 0 : 1);
const files = names
  .toSorted((a, b) => rank(a) - rank(b))
  .map((name) => {
    const body = readFileSync(join(dir, name));
    const sha512 = createHash("sha512").update(body).digest("base64");
    return `  - url: ${name}\n    sha512: ${sha512}\n    size: ${body.length}\n`;
  });
writeFileSync(path, manifest.replace(block, () => `files:\n${files.join("")}`));
console.log(`latest-mac.yml lists ${names.length} files.`);
