import type { ConnectionRef, SqlFilter, SqlTableRef } from "@faws/kit";
import * as React from "react";

/** where the browser's links go; the page that hosts it owns its routes. */
export interface SqlRoutes {
  readonly overview: () => void;
  readonly table: (
    table: SqlTableRef,
    search?: { filter?: SqlFilter; tab?: "data" | "structure" },
  ) => void;
  readonly console: (sql?: string) => void;
  readonly diagram: (schema: string) => void;
  readonly server: (tab?: ServerTab, query?: string) => void;
  /** opens another database on the same server. */
  readonly database: (name: string) => void;
}

export type ServerTab = "databases" | "roles";

interface SqlDatabaseContext {
  readonly ref: ConnectionRef;
  readonly routes: SqlRoutes;
  /** the ref for another database on the same server. */
  readonly databaseRef: (name: string) => ConnectionRef;
}

const Context = React.createContext<SqlDatabaseContext | null>(null);

export function SqlDatabaseProvider({
  connection,
  routes,
  databaseRef,
  children,
}: {
  connection: ConnectionRef;
  routes: SqlRoutes;
  databaseRef: (name: string) => ConnectionRef;
  children: React.ReactNode;
}) {
  const { provider, id } = connection;
  const ref = React.useMemo(() => ({ provider, id }), [provider, id]);
  const value = React.useMemo(() => ({ ref, routes, databaseRef }), [ref, routes, databaseRef]);
  return <Context.Provider value={value}>{children}</Context.Provider>;
}

export function useSqlDatabase(): SqlDatabaseContext {
  const value = React.useContext(Context);
  if (!value) throw new Error("A database view rendered outside SqlDatabaseProvider.");
  return value;
}
