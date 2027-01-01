/**
 * Dropped package files, and the packages inside dropped zips and tars,
 * waiting on disk until they are published or removed.
 *
 * What a file is gets decided by what is in it. A `.tar.gz` is a Python source
 * archive, an npm package or a bundle of other packages, and only its contents
 * say which.
 */
import { createHash } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { rename, rm, stat } from "node:fs/promises";
import path from "node:path";
import type { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { createGunzip } from "node:zlib";

import type { PackageDrop, SkippedFile, StagedPackage } from "@faws/contracts";
import { DomainError } from "@faws/kit";
import { parse as parseToml } from "smol-toml";

import { openDropFolder, outOfSpace } from "../dropFolder.ts";
import { ImageArchiveError, PackageFileError } from "../errors.ts";
import { type FileSlice, readBytes, readSlice, TarFile } from "../tar.ts";
import { type CoreMetadata, parseCoreMetadata } from "./coreMetadata.ts";
import { ZipFile } from "./zip.ts";

/** What publishing needs beyond the row on screen, as the package itself states it. */
export type PackageSource =
  | {
      readonly ecosystem: "npm";
      readonly manifest: Record<string, unknown>;
      readonly readme: string | null;
    }
  | {
      readonly ecosystem: "cargo";
      readonly manifest: Record<string, unknown>;
      readonly readme: string | null;
    }
  | { readonly ecosystem: "pypi"; readonly metadata: CoreMetadata };

export interface HeldPackage {
  readonly view: StagedPackage;
  readonly file: string;
  readonly sha256: string;
  readonly source: PackageSource;
}

/** Zips in zips are followed this far. */
const MAX_DEPTH = 4;
const MAX_README = 512 * 1024;
const PACKAGE_FILE = /\.(tgz|tar\.gz|tar|crate|whl|zip)$/i;

const held = new Map<string, HeldPackage>();
let folder: Promise<string> | null = null;

export function listStaged(): StagedPackage[] {
  return [...held.values()].map((entry) => entry.view);
}

export function findStaged(id: string): HeldPackage {
  const entry = held.get(id);
  if (!entry) {
    throw new PackageFileError("That package is no longer waiting here. Drop the file again.");
  }
  return entry;
}

export async function discardStaged(ids: readonly string[]): Promise<void> {
  for (const id of ids) {
    const entry = held.get(id);
    if (!entry) continue;
    held.delete(id);
    await rm(entry.file, { force: true });
  }
}

export async function discardAllStaged(): Promise<void> {
  held.clear();
  const dir = await folder?.catch(() => null);
  folder = null;
  if (dir) await rm(dir, { recursive: true, force: true });
}

/** Streams a dropped file to disk and finds the packages in it. */
export async function receivePackages(body: Readable, filePath: string): Promise<PackageDrop> {
  folder ??= openDropFolder("packages");
  const dir = await folder.catch((err: unknown) => {
    folder = null;
    throw err;
  });
  const received = path.join(dir, crypto.randomUUID());
  const drop: { packages: StagedPackage[]; skipped: SkippedFile[] } = { packages: [], skipped: [] };
  try {
    await pipeline(body, createWriteStream(received, { mode: 0o600 }));
    await take(received, filePath, dir, 0, drop);
    return drop;
  } catch (err) {
    if (outOfSpace(err)) {
      throw new PackageFileError("There is not enough free disk space to hold these packages.");
    }
    throw err;
  } finally {
    await rm(received, { force: true });
  }
}

type Drop = { packages: StagedPackage[]; skipped: SkippedFile[] };

/** Stages one file, or everything in it. A bad one is reported and the rest carry on. */
async function take(
  file: string,
  where: string,
  dir: string,
  depth: number,
  drop: Drop,
): Promise<void> {
  try {
    const lower = where.toLowerCase();
    if (lower.endsWith(".whl")) await takeWheel(file, where, dir, drop);
    else if (lower.endsWith(".zip")) await takeZip(file, where, dir, depth, drop);
    else if (/\.(tgz|tar\.gz|crate|tar)$/.test(lower)) await takeTar(file, where, dir, depth, drop);
    else throw new PackageFileError("Not a package or an archive of packages.");
  } catch (err) {
    if (!(err instanceof DomainError)) throw err;
    drop.skipped.push({ path: where, reason: err.message });
  }
}

async function takeWheel(file: string, where: string, dir: string, drop: Drop): Promise<void> {
  const zip = await ZipFile.open(file);
  const entry = zip.entries.find((item) => /^[^/]+\.dist-info\/METADATA$/.test(item.name));
  if (!entry) throw new PackageFileError("It has no METADATA, so it is not a wheel.");
  const metadata = parseCoreMetadata((await zip.document(entry)).toString("utf8"));
  await holdPython(file, where, dir, "wheel", metadata, drop);
}

async function takeZip(
  file: string,
  where: string,
  dir: string,
  depth: number,
  drop: Drop,
): Promise<void> {
  const zip = await ZipFile.open(file);
  const names = zip.entries.map((entry) => entry.name);
  const info = zip.entries.find((entry) => /^[^/]+\/PKG-INFO$/.test(entry.name));
  if (info) {
    const metadata = parseCoreMetadata((await zip.document(info)).toString("utf8"));
    return holdPython(file, where, dir, "sdist", metadata, drop);
  }
  const inside = zip.entries.filter((entry) => isPackageFile(entry.name));
  await takeBundle(inside, names, where, depth, drop, async (entry, take) => {
    const target = path.join(dir, crypto.randomUUID());
    try {
      await zip.extract(entry, target);
      await take(target, dir);
    } finally {
      await rm(target, { force: true });
    }
  });
}

async function takeTar(
  file: string,
  where: string,
  dir: string,
  depth: number,
  drop: Drop,
): Promise<void> {
  const compressed = !/\.tar$/i.test(where);
  const plain = compressed ? path.join(dir, crypto.randomUUID()) : file;
  try {
    if (compressed) await gunzip(file, plain);
    const tar = await openTar(plain);
    const files = [...tar.files()].map(([name, slice]) => ({ name, slice }));

    if (/\.crate$/i.test(where)) return await takeCrate(file, where, dir, files, drop);
    // A Python source archive may well ship a package.json of its own, so it is tried first.
    const info = files.find((entry) => /^[^/]+\/PKG-INFO$/.test(entry.name));
    if (compressed && info) {
      const metadata = parseCoreMetadata((await document(info.slice)).toString("utf8"));
      return await holdPython(file, where, dir, "sdist", metadata, drop);
    }
    const manifest =
      files.find((entry) => entry.name === "package/package.json") ??
      files.find((entry) => /^[^/]+\/package\.json$/.test(entry.name));
    const inside = files.filter((entry) => isPackageFile(entry.name));
    // Every npm package has one folder at the top; a folder of packages may too,
    // and then it is the packages that were meant.
    if (compressed && manifest && oneFolder(files) && inside.length === 0) {
      return await takeNpm(file, where, dir, files, manifest.slice, drop);
    }
    if (compressed && manifest?.name === "package/package.json") {
      return await takeNpm(file, where, dir, files, manifest.slice, drop);
    }
    await takeBundle(
      inside,
      files.map((entry) => entry.name),
      where,
      depth,
      drop,
      async (entry, take) => {
        const target = path.join(dir, crypto.randomUUID());
        try {
          await pipeline(readSlice(entry.slice), createWriteStream(target, { mode: 0o600 }));
          await take(target, dir);
        } finally {
          await rm(target, { force: true });
        }
      },
    );
  } finally {
    if (compressed) await rm(plain, { force: true });
  }
}

async function takeBundle<T extends { readonly name: string }>(
  inside: readonly T[],
  names: readonly string[],
  where: string,
  depth: number,
  drop: Drop,
  extract: (entry: T, then: (file: string, dir: string) => Promise<void>) => Promise<void>,
): Promise<void> {
  if (inside.length === 0) throw new PackageFileError(whyNothing(names));
  if (depth >= MAX_DEPTH) throw new PackageFileError("Archives are nested too deeply here.");
  for (const entry of inside) {
    const place = `${where}/${entry.name}`;
    try {
      await extract(entry, (file, dir) => take(file, place, dir, depth + 1, drop));
    } catch (err) {
      // One damaged entry should not lose the thousand beside it.
      if (!(err instanceof DomainError)) throw err;
      drop.skipped.push({ path: place, reason: err.message });
    }
  }
}

/** Someone zipping a project rather than what its build produced is worth an answer. */
function whyNothing(names: readonly string[]): string {
  const near = (file: string) => names.some((name) => name.split("/").slice(0, 2).at(-1) === file);
  if (near("package.json")) {
    return "This is a package's source. Run npm pack in it and drop the .tgz that makes.";
  }
  if (near("Cargo.toml")) {
    return "This is a crate's source. Run cargo package in it and drop the .crate from target/package.";
  }
  if (near("pyproject.toml") || near("setup.py")) {
    return "This is a Python project's source. Run python -m build in it and drop what lands in dist.";
  }
  return "There are no packages in it. faws looks for .tgz, .crate, .whl and .tar.gz files.";
}

async function takeNpm(
  file: string,
  where: string,
  dir: string,
  files: readonly TarEntry[],
  slice: FileSlice,
  drop: Drop,
): Promise<void> {
  const manifest = record(await document(slice), "package.json", (text) => JSON.parse(text));
  if (manifest["private"] === true) {
    throw new PackageFileError(
      'Its package.json says "private": true, which npm does not publish.',
    );
  }
  const readme = files.find((entry) => /^[^/]+\/readme(\.(md|markdown|txt))?$/i.test(entry.name));
  await hold(file, where, dir, drop, {
    name: field(manifest, "name", "package.json"),
    version: field(manifest, "version", "package.json"),
    description: manifest["description"],
    kind: "tarball",
    source: { ecosystem: "npm", manifest, readme: await shortText(readme) },
  });
}

async function takeCrate(
  file: string,
  where: string,
  dir: string,
  files: readonly TarEntry[],
  drop: Drop,
): Promise<void> {
  const entry = files.find((item) => /^[^/]+\/Cargo\.toml$/.test(item.name));
  if (!entry) throw new PackageFileError("It has no Cargo.toml, so it is not a crate.");
  const manifest = record(await document(entry.slice), "Cargo.toml", parseToml);
  const about = (manifest["package"] ?? {}) as Record<string, unknown>;
  const root = entry.name.split("/")[0] ?? "";
  const readme =
    typeof about["readme"] === "string"
      ? files.find((item) => item.name === `${root}/${about["readme"] as string}`)
      : undefined;
  await hold(file, where, dir, drop, {
    name: field(about, "name", "Cargo.toml"),
    version: field(about, "version", "Cargo.toml"),
    description: about["description"],
    kind: "crate",
    source: { ecosystem: "cargo", manifest, readme: await shortText(readme) },
  });
}

async function holdPython(
  file: string,
  where: string,
  dir: string,
  kind: "wheel" | "sdist",
  metadata: CoreMetadata,
  drop: Drop,
): Promise<void> {
  const one = (name: string) => metadata.fields.get(name)?.[0];
  if (!one("name") || !one("version")) {
    throw new PackageFileError("Its metadata has no name or version.");
  }
  await hold(file, where, dir, drop, {
    name: one("name") ?? "",
    version: one("version") ?? "",
    description: one("summary"),
    kind,
    source: { ecosystem: "pypi", metadata },
  });
}

async function hold(
  file: string,
  where: string,
  dir: string,
  drop: Drop,
  found: {
    name: string;
    version: string;
    description: unknown;
    kind: StagedPackage["kind"];
    source: PackageSource;
  },
): Promise<void> {
  const sha256 = await digestOf(file);
  // The same package is often in several of the zips dropped together.
  for (const entry of held.values()) {
    if (entry.sha256 === sha256 && entry.view.ecosystem === found.source.ecosystem) {
      drop.packages.push(entry.view);
      return;
    }
  }
  const id = crypto.randomUUID();
  const target = path.join(dir, `${id}.package`);
  await rename(file, target);
  const view: StagedPackage = {
    id,
    ecosystem: found.source.ecosystem,
    name: found.name,
    version: found.version,
    kind: found.kind,
    fileName: where.split("/").at(-1) ?? where,
    path: where,
    size: (await stat(target)).size,
    description: typeof found.description === "string" ? found.description.slice(0, 500) : null,
    addedAt: new Date().toISOString(),
  };
  held.set(id, { view, file: target, sha256, source: found.source });
  drop.packages.push(view);
}

interface TarEntry {
  readonly name: string;
  readonly slice: FileSlice;
}

function isPackageFile(name: string): boolean {
  // macOS leaves a shadow of every file in the zips it makes.
  return PACKAGE_FILE.test(name) && !/(^|\/)(__MACOSX\/|\._)/.test(name);
}

function oneFolder(files: readonly TarEntry[]): boolean {
  return new Set(files.map((entry) => entry.name.split("/")[0])).size === 1;
}

async function openTar(file: string): Promise<TarFile> {
  try {
    return await TarFile.open(file, "The file is damaged, or not what its name says.");
  } catch (err) {
    throw err instanceof ImageArchiveError ? new PackageFileError(err.message) : err;
  }
}

async function gunzip(file: string, target: string): Promise<void> {
  try {
    await pipeline(
      createReadStream(file),
      createGunzip(),
      createWriteStream(target, { mode: 0o600 }),
    );
  } catch (err) {
    if (outOfSpace(err)) throw err;
    throw new PackageFileError("The file is damaged, or not what its name says.");
  }
}

async function document(slice: FileSlice): Promise<Buffer> {
  if (slice.size > 16 * 1024 * 1024) throw new PackageFileError("Its manifest is too large.");
  return readBytes(slice);
}

async function shortText(entry: TarEntry | undefined): Promise<string | null> {
  if (!entry || entry.slice.size > MAX_README) return null;
  return (await readBytes(entry.slice)).toString("utf8");
}

function record(
  body: Buffer,
  what: string,
  parse: (text: string) => unknown,
): Record<string, unknown> {
  let value: unknown;
  try {
    value = parse(body.toString("utf8").replace(/^\uFEFF/, ""));
  } catch {
    throw new PackageFileError(`Its ${what} cannot be read.`);
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new PackageFileError(`Its ${what} cannot be read.`);
  }
  return value as Record<string, unknown>;
}

function field(manifest: Record<string, unknown>, name: string, what: string): string {
  const value = manifest[name];
  if (typeof value !== "string" || value === "") {
    throw new PackageFileError(`Its ${what} has no ${name}.`);
  }
  return value;
}

async function digestOf(file: string): Promise<string> {
  const hash = createHash("sha256");
  await pipeline(createReadStream(file), hash);
  return hash.digest("hex");
}
