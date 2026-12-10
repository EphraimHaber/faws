import { postgresConnectionRef } from "@faws/contracts";
import type { SqlTableRef } from "@faws/kit";
import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import * as React from "react";

import { SqlDatabaseProvider, type SqlRoutes } from "~/capabilities/sql-database/connection";
import { DatabaseOverview } from "~/capabilities/sql-database/DatabaseOverview";
import { DatabaseSidebar } from "~/capabilities/sql-database/DatabaseSidebar";
import { SchemaDiagram } from "~/capabilities/sql-database/SchemaDiagram";
import { SqlConsole } from "~/capabilities/sql-database/SqlConsole";
import { TableView, type TableSearch } from "~/capabilities/sql-database/TableView";
import { EmptyState } from "~/components/ui/empty";
import { usePostgresConnection } from "~/features/postgres/usePostgresConnections";
import { trpc } from "~/lib/trpc";
import { Database } from "lucide-react";

export type DatabaseView =
  | { readonly mode: "overview"; readonly schema?: string | undefined }
  | { readonly mode: "table"; readonly table: SqlTableRef; readonly search: TableSearch }
  | {
      readonly mode: "console";
      readonly schema?: string | undefined;
      readonly sql?: string | undefined;
    }
  | { readonly mode: "diagram"; readonly schema: string };

/** the schema to open on: the one asked for, else public, else the first that is not a catalog. */
function useDefaultSchema(connection: string, asked: string | undefined): string {
  const schemas = useQuery({
    ...trpc.sql.schemas.queryOptions({ ref: postgresConnectionRef(connection) }),
    enabled: !asked,
  });
  if (asked) return asked;
  const list = schemas.data ?? [];
  return (
    list.find((entry) => entry.name === "public")?.name ??
    list.find((entry) => !entry.system)?.name ??
    "public"
  );
}

export function DatabasePage({ connection, view }: { connection: string; view: DatabaseView }) {
  const navigate = useNavigate();
  const record = usePostgresConnection(connection);
  const asked = view.mode === "table" ? view.table.schema : view.schema;
  const schema = useDefaultSchema(connection, asked);

  const routes = React.useMemo<SqlRoutes>(
    () => ({
      overview: () =>
        void navigate({ to: "/postgres/databases/$connection", params: { connection } }),
      table: (table, search) =>
        void navigate({
          to: "/postgres/databases/$connection/tables/$schema/$table",
          params: { connection, schema: table.schema, table: table.table },
          search: search ?? {},
        }),
      console: (sql) =>
        void navigate({
          to: "/postgres/databases/$connection/sql",
          params: { connection },
          search: { schema, ...(sql ? { sql } : {}) },
        }),
      diagram: (target) =>
        void navigate({
          to: "/postgres/databases/$connection/diagram/$schema",
          params: { connection, schema: target },
        }),
    }),
    [navigate, connection, schema],
  );

  if (!record) {
    return (
      <EmptyState
        icon={Database}
        title="That database is not saved"
        hint="It may have been removed in another window. Pick one from Databases."
      />
    );
  }

  const onSchema = (next: string) => {
    if (view.mode === "diagram") routes.diagram(next);
    else
      void navigate({
        to: "/postgres/databases/$connection",
        params: { connection },
        search: { schema: next },
      });
  };

  return (
    <SqlDatabaseProvider connection={postgresConnectionRef(connection)} routes={routes}>
      <div className="flex min-h-0 flex-1 gap-3">
        <DatabaseSidebar
          schema={schema}
          onSchema={onSchema}
          active={view.mode === "table" ? view.table : null}
          title={record.name}
          mode={view.mode}
        />
        <div className="flex min-w-0 flex-1 flex-col">
          {view.mode === "overview" ? (
            <DatabaseOverview schema={schema} />
          ) : view.mode === "table" ? (
            <TableView
              table={view.table}
              search={view.search}
              onSearch={(search) =>
                void navigate({
                  to: "/postgres/databases/$connection/tables/$schema/$table",
                  params: { connection, schema: view.table.schema, table: view.table.table },
                  search,
                  replace: true,
                })
              }
            />
          ) : view.mode === "console" ? (
            <SqlConsole key={connection} schema={schema} initialSql={view.sql} />
          ) : (
            <SchemaDiagram schema={view.schema} />
          )}
        </div>
      </div>
    </SqlDatabaseProvider>
  );
}
