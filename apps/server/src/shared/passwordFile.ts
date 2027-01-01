/**
 * Passwords for one provider's saved connections, in a file of their own under
 * `credentials/`: keyed by connection id, written 0600 and never broadcast.
 */
import {
  describeError,
  readSettingsFile,
  writeSettingsFileAtomic,
} from "../api/settings/settings.file.ts";
import { createLogger } from "./logger.ts";

const log = createLogger("credentials");

export interface PasswordFile {
  read(id: string): Promise<string | null>;
  write(id: string, password: string): Promise<void>;
  remove(id: string): Promise<void>;
  ids(): Promise<string[]>;
}

export function createPasswordFile(
  file: string,
  /** Makes the provider's own error when the file cannot be read. */
  unreadable: (reason: string) => Error,
): PasswordFile {
  let passwords: Map<string, string> | null = null;

  // an unreadable file fails the call rather than reading as empty, which the
  // next write would persist over every other connection's password
  async function loaded(): Promise<Map<string, string>> {
    if (passwords) return passwords;
    let result;
    try {
      result = await readSettingsFile(file);
    } catch (err) {
      throw unreadable(describeError(err));
    }
    if (result.corruptedTo) {
      log.error(
        { file, movedTo: result.corruptedTo },
        "password file was unreadable and has been moved aside",
      );
    }
    const entries = new Map<string, string>();
    for (const [id, raw] of Object.entries(result.raw ?? {})) {
      const password = (raw as { password?: unknown } | null)?.password;
      if (typeof password === "string") entries.set(id, password);
    }
    passwords = entries;
    return passwords;
  }

  async function persist(): Promise<void> {
    const entries = await loaded();
    await writeSettingsFileAtomic(
      file,
      Object.fromEntries([...entries].map(([id, password]) => [id, { password }])),
    );
  }

  return {
    read: async (id) => (await loaded()).get(id) ?? null,
    write: async (id, password) => {
      (await loaded()).set(id, password);
      await persist();
    },
    remove: async (id) => {
      if (!(await loaded()).delete(id)) return;
      await persist();
    },
    ids: async () => [...(await loaded()).keys()],
  };
}
