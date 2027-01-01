import {
  PACKAGE_ECOSYSTEMS,
  type PackageEcosystem,
  type PackageRegistry,
  type RegistryConnection,
} from "@faws/contracts";
import * as React from "react";

import { useSettings } from "~/stores/settings";

/** Every saved container registry, by name; they ride the settings snapshot. */
export function useRegistries(): RegistryConnection[] {
  const connections = useSettings((state) => state.settings.providers.registry.connections);
  return React.useMemo(
    () => [...connections].toSorted((a, b) => a.name.localeCompare(b.name)),
    [connections],
  );
}

/** Every saved package registry, grouped by what it holds. */
export function usePackageRegistries(): PackageRegistry[] {
  const packages = useSettings((state) => state.settings.providers.registry.packages);
  return React.useMemo(() => {
    const rank = (ecosystem: PackageEcosystem) => PACKAGE_ECOSYSTEMS.indexOf(ecosystem);
    return [...packages].toSorted(
      (a, b) => rank(a.ecosystem) - rank(b.ecosystem) || a.name.localeCompare(b.name),
    );
  }, [packages]);
}
