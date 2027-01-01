/**
 * Where saved registries and their passwords are kept. The host registers
 * both at startup; the defaults hold them in memory.
 */
import type { PackageRegistry, RegistryConnection } from "@faws/contracts";

export interface RegistryConnectionStore {
  list(): Promise<RegistryConnection[]>;
  get(id: string): Promise<RegistryConnection | null>;
  put(connection: RegistryConnection): Promise<void>;
  remove(id: string): Promise<void>;
}

export interface PackageRegistryStore {
  get(id: string): Promise<PackageRegistry | null>;
  put(registry: PackageRegistry): Promise<void>;
  remove(id: string): Promise<void>;
}

/** Passwords keyed by connection id; nothing outside the server ever reads one. */
export interface RegistryPasswordStore {
  read(id: string): Promise<string | null>;
  write(id: string, password: string): Promise<void>;
  remove(id: string): Promise<void>;
  ids(): Promise<string[]>;
}

/** Where a registry's API token sits beside its password. */
export function apiTokenKey(id: string): string {
  return `${id}#api`;
}

export interface RegistryStores {
  readonly connections: RegistryConnectionStore;
  readonly packages: PackageRegistryStore;
  readonly passwords: RegistryPasswordStore;
}

export function createMemoryRegistryStores(): RegistryStores {
  const records = new Map<string, RegistryConnection>();
  const packages = new Map<string, PackageRegistry>();
  const secrets = new Map<string, string>();
  return {
    connections: {
      list: async () => [...records.values()],
      get: async (id) => records.get(id) ?? null,
      put: async (connection) => void records.set(connection.id, connection),
      remove: async (id) => void records.delete(id),
    },
    packages: {
      get: async (id) => packages.get(id) ?? null,
      put: async (registry) => void packages.set(registry.id, registry),
      remove: async (id) => void packages.delete(id),
    },
    passwords: {
      read: async (id) => secrets.get(id) ?? null,
      write: async (id, password) => void secrets.set(id, password),
      remove: async (id) => void secrets.delete(id),
      ids: async () => [...secrets.keys()],
    },
  };
}

let stores = createMemoryRegistryStores();

/** Called once during startup, before anything is read. */
export function registerRegistryStores(next: RegistryStores): void {
  stores = next;
}

export function registryConnections(): RegistryConnectionStore {
  return stores.connections;
}

export function packageRegistries(): PackageRegistryStore {
  return stores.packages;
}

export function registryPasswords(): RegistryPasswordStore {
  return stores.passwords;
}
