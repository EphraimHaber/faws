/**
 * where saved connections and their passwords are kept. the host registers
 * both at startup; the defaults hold them in memory, so a build without a
 * host store still works until restart.
 */
import type { PostgresConnection } from "@faws/contracts";

export interface PostgresConnectionStore {
  list(): Promise<PostgresConnection[]>;
  get(id: string): Promise<PostgresConnection | null>;
  put(connection: PostgresConnection): Promise<void>;
  remove(id: string): Promise<void>;
}

/** passwords keyed by connection id; nothing outside the server ever reads one. */
export interface PostgresPasswordStore {
  read(id: string): Promise<string | null>;
  write(id: string, password: string): Promise<void>;
  remove(id: string): Promise<void>;
  ids(): Promise<string[]>;
}

function memoryMap<T>() {
  const entries = new Map<string, T>();
  return {
    entries,
    get: (id: string) => Promise.resolve(entries.get(id) ?? null),
    set: (id: string, value: T) => {
      entries.set(id, value);
      return Promise.resolve();
    },
    remove: (id: string) => {
      entries.delete(id);
      return Promise.resolve();
    },
  };
}

export function createMemoryPostgresStores(): {
  connections: PostgresConnectionStore;
  passwords: PostgresPasswordStore;
} {
  const records = memoryMap<PostgresConnection>();
  const secrets = memoryMap<string>();
  return {
    connections: {
      list: () => Promise.resolve([...records.entries.values()]),
      get: records.get,
      put: (connection) => records.set(connection.id, connection),
      remove: records.remove,
    },
    passwords: {
      read: secrets.get,
      write: secrets.set,
      remove: secrets.remove,
      ids: () => Promise.resolve([...secrets.entries.keys()]),
    },
  };
}

let stores = createMemoryPostgresStores();

/** called once during startup, before anything is read. */
export function registerPostgresStores(next: {
  connections: PostgresConnectionStore;
  passwords: PostgresPasswordStore;
}): void {
  stores = next;
}

export function postgresConnections(): PostgresConnectionStore {
  return stores.connections;
}

export function postgresPasswords(): PostgresPasswordStore {
  return stores.passwords;
}
