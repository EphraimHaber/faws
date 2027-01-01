/**
 * Where saved registries live on this machine: records in the settings file,
 * passwords in `credentials/registry.json`.
 */
import { DomainError } from "@faws/kit";
import {
  type PackageRegistryStore,
  registerRegistryStores,
  type RegistryConnectionStore,
} from "@faws/provider-registry/server";
import { registryCredentialsFile } from "@faws/shared/dataDir";

import { createPasswordFile } from "../../shared/passwordFile.ts";
import { settingsStore } from "../settings/settings.instance.ts";

class RegistryPasswordsUnreadableError extends DomainError {
  readonly kind = "RegistryPasswordsUnreadableError";
  readonly status = "PRECONDITION_FAILED";
}

const connections: RegistryConnectionStore = {
  list: async () => [...settingsStore().get().settings.providers.registry.connections],
  get: async (id) =>
    settingsStore()
      .get()
      .settings.providers.registry.connections.find((entry) => entry.id === id) ?? null,
  put: async (connection) => {
    settingsStore().applyRegistryConnection({ op: "save", connection });
  },
  remove: async (id) => {
    settingsStore().applyRegistryConnection({ op: "remove", id });
  },
};

const packages: PackageRegistryStore = {
  get: async (id) =>
    settingsStore()
      .get()
      .settings.providers.registry.packages.find((entry) => entry.id === id) ?? null,
  put: async (registry) => {
    settingsStore().applyPackageRegistry({ op: "save", registry });
  },
  remove: async (id) => {
    settingsStore().applyPackageRegistry({ op: "remove", id });
  },
};

/** Called once from `main.ts`, after the settings file has been loaded. */
export function registerServerRegistryStores(): void {
  registerRegistryStores({
    connections,
    packages,
    passwords: createPasswordFile(
      registryCredentialsFile(),
      (reason) =>
        new RegistryPasswordsUnreadableError(
          `Could not read the stored registry passwords: ${reason}`,
        ),
    ),
  });
}
