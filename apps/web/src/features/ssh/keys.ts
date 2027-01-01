import { defaultSshKey, parsePublicKey, type SshKey } from "@faws/contracts";

import { useSettings } from "~/stores/settings";

/** Saved SSH keys. They ride the settings snapshot, so every window has them. */
export function useSshKeys(): readonly SshKey[] {
  return useSettings((state) => state.settings.ssh.keys);
}

/** The key used where none was picked, or null with none saved. */
export function useDefaultSshKey(): SshKey | null {
  return useSettings((state) => defaultSshKey(state.settings.ssh));
}

/** Enough to tell two keys apart: the type, the end of the key, and its comment. */
export function keySummary(publicKey: string): string {
  const key = parsePublicKey(publicKey);
  if (!key) return "unreadable";
  return [key.type, `…${key.blob.replace(/=+$/, "").slice(-8)}`, key.comment]
    .filter(Boolean)
    .join(" ");
}

/** What to run inside a guest to let the key in by hand. */
export function authorizeCommand(publicKey: string): string {
  return `mkdir -p ~/.ssh && chmod 700 ~/.ssh && echo '${publicKey.trim().replaceAll("'", "")}' >> ~/.ssh/authorized_keys && chmod 600 ~/.ssh/authorized_keys\n`;
}
