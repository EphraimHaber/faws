import { useParams, useSearch } from "@tanstack/react-router";

import type { TableSearch } from "~/capabilities/sql-database/TableView";
import { DatabasePage } from "~/features/postgres/pages/DatabasePage";

export function PostgresOverviewRoute() {
  const { connection } = useParams({ strict: false }) as { connection: string };
  const { schema } = useSearch({ strict: false }) as { schema?: string };
  return <DatabasePage connection={connection} view={{ mode: "overview", schema }} />;
}

export function PostgresTableRoute() {
  const { connection, schema, table } = useParams({ strict: false }) as {
    connection: string;
    schema: string;
    table: string;
  };
  const search = useSearch({ strict: false }) as TableSearch;
  return (
    <DatabasePage
      connection={connection}
      view={{ mode: "table", table: { schema, table }, search }}
    />
  );
}

export function PostgresSqlRoute() {
  const { connection } = useParams({ strict: false }) as { connection: string };
  const { schema, sql } = useSearch({ strict: false }) as { schema?: string; sql?: string };
  return <DatabasePage connection={connection} view={{ mode: "console", schema, sql }} />;
}

export function PostgresDiagramRoute() {
  const { connection, schema } = useParams({ strict: false }) as {
    connection: string;
    schema: string;
  };
  return <DatabasePage connection={connection} view={{ mode: "diagram", schema }} />;
}
