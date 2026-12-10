import type { ConnectionRef, SqlBackupFormat } from "@faws/kit";

import { resolveServerOrigin } from "~/lib/apiUrl";

interface SaveFilePicker {
  showSaveFilePicker?: (options: { suggestedName: string }) => Promise<FileSystemFileHandle>;
}

export function backupUrl(ref: ConnectionRef, format: SqlBackupFormat): string {
  const url = new URL("/api/sql/backup", resolveServerOrigin());
  url.searchParams.set("provider", ref.provider);
  url.searchParams.set("connection", ref.id);
  url.searchParams.set("format", format);
  return url.toString();
}

export function backupFileName(database: string, format: SqlBackupFormat): string {
  const stamp = new Date().toISOString().replaceAll(/[:.]/g, "-").slice(0, 19);
  return `${database.replaceAll(/[^A-Za-z0-9._-]/g, "_")}-${stamp}.${format === "custom" ? "dump" : "sql"}`;
}

async function failure(response: Response): Promise<Error> {
  const body = (await response.json().catch(() => null)) as { message?: string } | null;
  return new Error(body?.message ?? `The backup failed (${response.status}).`);
}

/**
 * streams straight to a file the user picks where the browser allows it, so a
 * large dump never sits in memory; elsewhere it is collected and then saved.
 * resolves false when the user cancels the picker.
 */
export async function downloadBackup(
  ref: ConnectionRef,
  database: string,
  format: SqlBackupFormat,
): Promise<boolean> {
  const name = backupFileName(database, format);
  const picker = (window as SaveFilePicker).showSaveFilePicker;
  if (picker) {
    let handle: FileSystemFileHandle;
    try {
      handle = await picker({ suggestedName: name });
    } catch (err) {
      if ((err as Error).name === "AbortError") return false;
      throw err;
    }
    const response = await fetch(backupUrl(ref, format));
    if (!response.ok || !response.body) throw await failure(response);
    await response.body.pipeTo(await handle.createWritable());
    return true;
  }
  const response = await fetch(backupUrl(ref, format));
  if (!response.ok) throw await failure(response);
  const href = URL.createObjectURL(await response.blob());
  const anchor = document.createElement("a");
  anchor.href = href;
  anchor.download = name;
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(href), 60_000);
  return true;
}
