/** Folders for what was dropped, one per drop, cleared of what a crash left behind. */
import { mkdir, mkdtemp, readdir, rm, stat } from "node:fs/promises";
import path from "node:path";

import { createLogger } from "@faws/kit/server";
import { droppedFilesDir } from "@faws/shared/dataDir";

const log = createLogger("registry-drops");

/** A folder this old that this run did not make belongs to no one. */
const STALE_MS = 24 * 60 * 60 * 1000;

const own = new Set<string>();

export async function openDropFolder(prefix: string): Promise<string> {
  const root = droppedFilesDir();
  await mkdir(root, { recursive: true, mode: 0o700 });
  await removeStale(root);
  const dir = await mkdtemp(path.join(root, `${prefix}-`));
  own.add(path.basename(dir));
  return dir;
}

export function outOfSpace(err: unknown): boolean {
  return (err as { code?: unknown } | null)?.code === "ENOSPC";
}

async function removeStale(root: string): Promise<void> {
  for (const name of await readdir(root)) {
    if (own.has(name)) continue;
    const dir = path.join(root, name);
    try {
      if (Date.now() - (await stat(dir)).mtimeMs < STALE_MS) continue;
      await rm(dir, { recursive: true, force: true });
      log.info({ dir }, "removed dropped files left by an earlier run");
    } catch (err) {
      log.warn({ err, dir }, "could not remove stale dropped files");
    }
  }
}
