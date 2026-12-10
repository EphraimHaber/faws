import type { ConnectionRef, SqlTableRef } from "@faws/kit";
import * as React from "react";

/** where the browser's links go; the page that hosts it owns its routes. */
export interface SqlRoutes {
  readonly overview: () => void;
  readonly table: (
    table: SqlTableRef,
    search?: { filter?: string; tab?: "data" | "structure" },
  ) => void;
  readonly console: (sql?: string) => void;
  readonly diagram: (schema: string) => void;
}

interface SqlDatabaseContext {
  readonly ref: ConnectionRef;
  readonly routes: SqlRoutes;
}

const Context = React.createContext<SqlDatabaseContext | null>(null);

export function SqlDatabaseProvider({
  connection,
  routes,
  children,
}: {
  connection: ConnectionRef;
  routes: SqlRoutes;
  children: React.ReactNode;
}) {
  const { provider, id } = connection;
  const ref = React.useMemo(() => ({ provider, id }), [provider, id]);
  const value = React.useMemo(() => ({ ref, routes }), [ref, routes]);
  return <Context.Provider value={value}>{children}</Context.Provider>;
}

export function useSqlDatabase(): SqlDatabaseContext {
  const value = React.useContext(Context);
  if (!value) throw new Error("A database view rendered outside SqlDatabaseProvider.");
  return value;
}
