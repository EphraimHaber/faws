import type { PostgresConnection } from "@faws/contracts";
import * as React from "react";

import { useSettings } from "~/stores/settings";

/** every saved postgres connection, by name; they ride the settings snapshot. */
export function usePostgresConnections(): PostgresConnection[] {
  const connections = useSettings((state) => state.settings.providers.postgres.connections);
  return React.useMemo(
    () => [...connections].toSorted((a, b) => a.name.localeCompare(b.name)),
    [connections],
  );
}

export function usePostgresConnection(id: string): PostgresConnection | null {
  const connections = useSettings((state) => state.settings.providers.postgres.connections);
  return React.useMemo(
    () => connections.find((entry) => entry.id === id) ?? null,
    [connections, id],
  );
}
