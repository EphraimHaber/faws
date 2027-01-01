/**
 * Sorts what was dropped into files worth reading.
 *
 * A file dropped by itself is always tried, whatever it is called: someone
 * meant it. Inside a folder only the names that can be right are, since a
 * folder is dropped with everything that happens to be in it.
 */
import type { DroppedFile } from "~/lib/dropped-files";

import { packTar } from "./tar";

const IMAGE_ARCHIVE = /\.(?:tar|tgz|tar\.gz|tar\.zst|tzst|oci|docker)$/i;
const PACKAGE = /\.(?:tgz|tar\.gz|tar|crate|whl|zip)$/i;

export interface Collected {
  readonly files: DroppedFile[];
  readonly problems: Array<{ path: string; reason: string }>;
}

const folderOf = (path: string) => path.slice(0, Math.max(0, path.lastIndexOf("/")));

/** Image archives, with each unpacked image folder made into one. */
export function collectImages(dropped: ReadonlyArray<DroppedFile>): Collected {
  // `oci-layout` and `docker save`'s `manifest.json` each sit at the top of one.
  const layouts = new Set<string>();
  const paths = new Set(dropped.map((entry) => entry.path));
  for (const { path } of dropped) {
    const folder = folderOf(path);
    if (!folder) continue;
    if (path === `${folder}/oci-layout` && paths.has(`${folder}/index.json`)) layouts.add(folder);
    if (path === `${folder}/manifest.json` && paths.has(`${folder}/repositories`)) {
      layouts.add(folder);
    }
  }
  const layoutOf = (path: string) => {
    for (let at = folderOf(path); at; at = folderOf(at)) if (layouts.has(at)) return at;
    return null;
  };

  const unpacked = new Map<string, DroppedFile[]>();
  const files: DroppedFile[] = [];
  for (const entry of dropped) {
    const layout = layoutOf(entry.path);
    if (layout) unpacked.set(layout, [...(unpacked.get(layout) ?? []), entry]);
    else if (!entry.path.includes("/") || IMAGE_ARCHIVE.test(entry.path)) files.push(entry);
  }
  for (const [folder, entries] of unpacked) {
    const name = folder.split("/").at(-1) ?? folder;
    const inside = entries.map((entry) => ({
      file: entry.file,
      path: entry.path.slice(folder.length + 1),
    }));
    files.push({ path: `${folder}.tar`, file: new File([packTar(inside)], `${name}.tar`) });
  }
  return { files, problems: nothing(files, dropped, "There are no image archives in it.") };
}

export function collectPackages(dropped: ReadonlyArray<DroppedFile>): Collected {
  const files = dropped.filter(({ path }) => !path.includes("/") || PACKAGE.test(path));
  return {
    files,
    problems: nothing(
      files,
      dropped,
      "There are no packed packages in it. faws looks for .tgz, .crate, .whl, .tar.gz and .zip files.",
    ),
  };
}

function nothing(
  files: ReadonlyArray<DroppedFile>,
  dropped: ReadonlyArray<DroppedFile>,
  reason: string,
): Collected["problems"] {
  const [first] = dropped;
  if (files.length > 0 || !first) return [];
  return [{ path: first.path.split("/")[0] ?? first.path, reason }];
}
