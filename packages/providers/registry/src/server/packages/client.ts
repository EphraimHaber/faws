/** One client per ecosystem, behind the same four questions. */
import type { PackageDetails, PackageRegistryProbe, PackageSearch } from "@faws/contracts";

import { PackageRegistryNotFoundError } from "../errors.ts";
import { packageRegistries, registryPasswords } from "../stores.ts";
import { CargoClient } from "./cargo.ts";
import { PackageHttp, type PackageLogin } from "./http.ts";
import { NpmClient } from "./npm.ts";
import { PypiClient } from "./pypi.ts";
import type { HeldPackage } from "./staging.ts";

export interface PackageClient {
  probe(): Promise<PackageRegistryProbe>;
  search(query: string): Promise<PackageSearch>;
  /** Null when the registry has no such package. */
  details(name: string, version: string | undefined): Promise<PackageDetails | null>;
  /** Sends one file; `exists` when the registry already had that version of it. */
  publish(held: HeldPackage): Promise<"done" | "exists">;
}

export function packageClient(login: PackageLogin, signal?: AbortSignal): PackageClient {
  const http = new PackageHttp(login, signal);
  switch (login.registry.ecosystem) {
    case "npm":
      return new NpmClient(http);
    case "cargo":
      return new CargoClient(http);
    case "pypi":
      return new PypiClient(http);
  }
}

export async function savedPackageClient(id: string, signal?: AbortSignal): Promise<PackageClient> {
  const registry = await packageRegistries().get(id);
  if (!registry) throw new PackageRegistryNotFoundError();
  return packageClient({ registry, token: await registryPasswords().read(id) }, signal);
}
