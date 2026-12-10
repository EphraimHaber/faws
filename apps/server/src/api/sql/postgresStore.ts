/**
 * where postgres connections live on this machine: records in the settings
 * file, passwords in `credentials/postgres.json`, written 0600 and never
 * broadcast.
 */
import {
  PostgresConnectError,
  registerPostgresStores,
  type PostgresConnectionStore,
  type PostgresPasswordStore,
} from "@faws/provider-postgres/server";
import { postgresCredentialsFile } from "@faws/shared/dataDir";

import { createLogger } from "../../shared/logger.ts";
import {
  describeError,
  readSettingsFile,
  writeSettingsFileAtomic,
} from "../settings/settings.file.ts";
import { settingsStore } from "../settings/settings.instance.ts";
import type { SettingsStore } from "../settings/settings.store.ts";

const log = createLogger("postgres-connections");

export function createSettingsPostgresStore(
  store: () => SettingsStore = settingsStore,
): PostgresConnectionStore {
  const list = () => store().get().settings.providers.postgres.connections;
  return {
    list: () => Promise.resolve([...list()]),
    get: (id) => Promise.resolve(list().find((entry) => entry.id === id) ?? null),
    put: (connection) => {
      store().applyPostgresConnection({ op: "save", connection });
      return Promise.resolve();
    },
    remove: (id) => {
      store().applyPostgresConnection({ op: "remove", id });
      return Promise.resolve();
    },
  };
}

export function createFilePasswordStore(
  file: string = postgresCredentialsFile(),
): PostgresPasswordStore {
  let passwords: Map<string, string> | null = null;

  // an unreadable file fails the call rather than reading as empty, which the
  // next write would persist over every other connection's password
  async function loaded(): Promise<Map<string, string>> {
    if (passwords) return passwords;
    let result;
    try {
      result = await readSettingsFile(file);
    } catch (err) {
      throw new PostgresConnectError(
        `Could not read the stored PostgreSQL passwords: ${describeError(err)}`,
        "BadConfiguration",
      );
    }
    if (result.corruptedTo) {
      log.error(
        { file, movedTo: result.corruptedTo },
        "postgres password file was unreadable and has been moved aside",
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

/** called once from `main.ts`, after the settings file has been loaded. */
export function registerServerPostgresStores(): void {
  registerPostgresStores({
    connections: createSettingsPostgresStore(),
    passwords: createFilePasswordStore(),
  });
}
