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

import { createPasswordFile } from "../../shared/passwordFile.ts";
import { settingsStore } from "../settings/settings.instance.ts";
import type { SettingsStore } from "../settings/settings.store.ts";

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
  return createPasswordFile(
    file,
    (reason) =>
      new PostgresConnectError(
        `Could not read the stored PostgreSQL passwords: ${reason}`,
        "BadConfiguration",
      ),
  );
}

/** called once from `main.ts`, after the settings file has been loaded. */
export function registerServerPostgresStores(): void {
  registerPostgresStores({
    connections: createSettingsPostgresStore(),
    passwords: createFilePasswordStore(),
  });
}
