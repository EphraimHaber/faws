import { useParams, useSearch } from "@tanstack/react-router";

import type { ServerTab } from "~/capabilities/sql-database/connection";
import type { TableSearch } from "~/capabilities/sql-database/TableView";
import { DatabasePage } from "~/features/postgres/pages/DatabasePage";

export function PostgresOverviewRoute() {
  const { connection } = useParams({ strict: false }) as { connection: string };
  const { schema, db } = useSearch({ strict: false }) as { schema?: string; db?: string };
  return <DatabasePage connection={connection} db={db} view={{ mode: "overview", schema }} />;
}

export function PostgresTableRoute() {
  const { connection, schema, table } = useParams({ strict: false }) as {
    connection: string;
    schema: string;
    table: string;
  };
  const { db, ...search } = useSearch({ strict: false }) as TableSearch & { db?: string };
  return (
    <DatabasePage
      connection={connection}
      db={db}
      view={{ mode: "table", table: { schema, table }, search }}
    />
  );
}

export function PostgresSqlRoute() {
  const { connection } = useParams({ strict: false }) as { connection: string };
  const { schema, sql, db } = useSearch({ strict: false }) as {
    schema?: string;
    sql?: string;
    db?: string;
  };
  return <DatabasePage connection={connection} db={db} view={{ mode: "console", schema, sql }} />;
}

export function PostgresDiagramRoute() {
  const { connection, schema } = useParams({ strict: false }) as {
    connection: string;
    schema: string;
  };
  const { db } = useSearch({ strict: false }) as { db?: string };
  return <DatabasePage connection={connection} db={db} view={{ mode: "diagram", schema }} />;
}

export function PostgresServerRoute() {
  const { connection } = useParams({ strict: false }) as { connection: string };
  const { db, tab, q } = useSearch({ strict: false }) as {
    db?: string;
    tab?: ServerTab;
    q?: string;
  };
  return (
    <DatabasePage
      connection={connection}
      db={db}
      view={{ mode: "server", tab: tab ?? "databases", query: q ?? "" }}
    />
  );
}
