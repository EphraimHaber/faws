import type { SqlBackupFormat, SqlDatabaseSummary, SqlRole } from "@faws/kit";
import { byteSize } from "@faws/shared";
import { useQuery } from "@tanstack/react-query";
import { Download, KeyRound, Users } from "lucide-react";
import * as React from "react";

import { downloadBackup } from "~/capabilities/sql-database/backup";
import { useSqlDatabase, type ServerTab } from "~/capabilities/sql-database/connection";
import { RefreshControl } from "~/components/refresh";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { ErrorState } from "~/components/ui/error-state";
import { Panel, PanelHeader, PanelSearch, PanelTitle } from "~/components/ui/panel";
import { LoadingRows } from "~/components/ui/spinner";
import { trpc } from "~/lib/trpc";
import { cn } from "~/lib/utils";

const FORMAT_LABELS: Record<SqlBackupFormat, string> = {
  plain: "SQL script (.sql)",
  custom: "pg_restore archive (.dump)",
};

function matches(query: string, ...fields: ReadonlyArray<string | null>): boolean {
  const needle = query.trim().toLowerCase();
  return !needle || fields.some((field) => field?.toLowerCase().includes(needle));
}

/** everything on the server rather than in one database: its databases and its roles. */
export function ServerView({
  tab,
  query,
  onChange,
}: {
  tab: ServerTab;
  query: string;
  onChange: (tab: ServerTab, query: string) => void;
}) {
  return (
    <Panel className="min-h-0 flex-1">
      <PanelHeader>
        <div className="flex rounded-md border border-border p-0.5">
          {(["databases", "roles"] as const).map((each) => (
            <button
              key={each}
              type="button"
              onClick={() => onChange(each, "")}
              className={cn(
                "cursor-pointer rounded px-2.5 py-0.5 text-[12px] capitalize",
                tab === each ? "bg-accent text-foreground" : "text-muted-foreground",
              )}
            >
              {each}
            </button>
          ))}
        </div>
        <div className="ml-auto">
          <PanelSearch
            value={query}
            onChange={(next) => onChange(tab, next)}
            placeholder={tab === "databases" ? "Find a database" : "Find a role"}
          />
        </div>
      </PanelHeader>
      {tab === "databases" ? <DatabaseList query={query} /> : <RoleList query={query} />}
    </Panel>
  );
}

function DatabaseList({ query }: { query: string }) {
  const { ref, routes, databaseRef } = useSqlDatabase();
  const databases = useQuery(trpc.sql.databases.queryOptions({ ref }));
  const features = useQuery(trpc.sql.features.queryOptions({ ref }));
  const [format, setFormat] = React.useState<SqlBackupFormat>("plain");
  const [running, setRunning] = React.useState<string | null>(null);
  const [failed, setFailed] = React.useState<{ database: string; error: Error } | null>(null);
  const canBackUp = features.data?.backup === true;

  const backUp = async (database: SqlDatabaseSummary) => {
    setRunning(database.name);
    setFailed(null);
    try {
      await downloadBackup(databaseRef(database.name), database.name, format);
    } catch (err) {
      setFailed({ database: database.name, error: err as Error });
    } finally {
      setRunning(null);
    }
  };

  const shown = (databases.data ?? []).filter((database) =>
    matches(query, database.name, database.owner, database.comment),
  );

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex h-9 shrink-0 items-center gap-2 border-b border-border px-3.5 text-[12px]">
        <PanelTitle>Databases on this server</PanelTitle>
        {canBackUp ? (
          <label className="ml-auto flex items-center gap-1.5 text-muted-foreground">
            Back up as
            <select
              value={format}
              onChange={(event) => setFormat(event.target.value as SqlBackupFormat)}
              className="h-6 rounded border border-border bg-background/60 px-1 text-[11.5px] text-foreground"
            >
              {(Object.keys(FORMAT_LABELS) as SqlBackupFormat[]).map((each) => (
                <option key={each} value={each}>
                  {FORMAT_LABELS[each]}
                </option>
              ))}
            </select>
          </label>
        ) : null}
      </div>
      {canBackUp ? (
        <p className="border-b border-border px-3.5 py-1.5 text-[11.5px] text-muted-foreground">
          Backups run pg_dump from this machine, which must be at least as new as the server; faws
          does not include it.
          {"showSaveFilePicker" in window
            ? " The dump is written straight to the file you pick."
            : " This window cannot write to a file as it goes, so the whole dump is held in memory first."}
        </p>
      ) : null}
      {failed ? (
        <p className="border-b border-border bg-danger/8 px-3.5 py-2 text-[12px] text-danger">
          Backing up {failed.database} failed: {failed.error.message}
        </p>
      ) : null}
      <div className="min-h-0 flex-1 overflow-auto">
        {databases.isPending ? (
          <LoadingRows />
        ) : databases.isError ? (
          <ErrorState error={databases.error} onRetry={() => void databases.refetch()} />
        ) : shown.length === 0 ? (
          <p className="px-3.5 py-4 text-[12.5px] text-muted-foreground">Nothing matches.</p>
        ) : (
          <table className="w-full font-mono text-[12px]">
            <thead className="sticky top-0 bg-card text-left text-[10.5px] text-muted-foreground uppercase">
              <tr>
                <th className="px-3.5 py-1.5 font-normal">name</th>
                <th className="px-2 py-1.5 font-normal">owner</th>
                <th className="px-2 py-1.5 font-normal">encoding</th>
                <th className="px-2 py-1.5 text-right font-normal">size</th>
                <th className="px-3.5 py-1.5" />
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {shown.map((database) => (
                <tr key={database.name} className={cn(database.current && "bg-primary/6")}>
                  <td className="px-3.5 py-1.5">
                    <span className="flex items-center gap-2">
                      {database.name}
                      {database.current ? <Badge tone="primary">open</Badge> : null}
                      {database.isTemplate ? <Badge>template</Badge> : null}
                      {database.canConnect ? null : <Badge tone="warning">no connect</Badge>}
                    </span>
                    {database.comment ? (
                      <span className="block text-[11px] text-muted-foreground">
                        {database.comment}
                      </span>
                    ) : null}
                  </td>
                  <td className="px-2 py-1.5">{database.owner}</td>
                  <td className="px-2 py-1.5">{database.encoding}</td>
                  <td className="px-2 py-1.5 text-right tabular">
                    {database.sizeBytes === null ? "-" : byteSize(database.sizeBytes)}
                  </td>
                  <td className="px-3.5 py-1.5">
                    <span className="flex justify-end gap-1.5">
                      {database.current || !database.canConnect || database.isTemplate ? null : (
                        <Button size="xs" onClick={() => routes.database(database.name)}>
                          Open
                        </Button>
                      )}
                      {canBackUp ? (
                        <Button
                          size="xs"
                          variant="ghost"
                          disabled={!database.canConnect || running !== null}
                          title={
                            database.canConnect
                              ? `Download ${database.name} with pg_dump`
                              : "This user may not connect to it, so it cannot be dumped."
                          }
                          onClick={() => void backUp(database)}
                        >
                          <Download className="size-3" />
                          {running === database.name ? "Backing up…" : "Back up"}
                        </Button>
                      ) : null}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
      <PanelFooter source={databases} />
    </div>
  );
}

function attributes(role: SqlRole): string[] {
  return [
    role.superuser ? "superuser" : null,
    role.createDatabase ? "create db" : null,
    role.createRole ? "create role" : null,
    role.replication ? "replication" : null,
    role.bypassRowSecurity ? "bypass rls" : null,
    role.inherit ? null : "no inherit",
  ].filter((each): each is string => each !== null);
}

function RoleList({ query }: { query: string }) {
  const { ref } = useSqlDatabase();
  const roles = useQuery(trpc.sql.roles.queryOptions({ ref }));
  const [showSystem, setShowSystem] = React.useState(false);
  const all = roles.data ?? [];
  const shown = all.filter(
    (role) =>
      (showSystem || !role.system || query.trim() !== "") &&
      matches(query, role.name, role.comment, ...role.memberOf),
  );
  const systemCount = all.filter((role) => role.system).length;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex h-9 shrink-0 items-center gap-2 border-b border-border px-3.5 text-[12px]">
        <PanelTitle>Users and groups</PanelTitle>
        <label className="ml-auto flex items-center gap-1.5 text-muted-foreground">
          <input
            type="checkbox"
            checked={showSystem}
            onChange={(event) => setShowSystem(event.target.checked)}
          />
          Built in roles ({systemCount})
        </label>
      </div>
      <div className="min-h-0 flex-1 overflow-auto">
        {roles.isPending ? (
          <LoadingRows />
        ) : roles.isError ? (
          <ErrorState error={roles.error} onRetry={() => void roles.refetch()} />
        ) : shown.length === 0 ? (
          <p className="px-3.5 py-4 text-[12.5px] text-muted-foreground">Nothing matches.</p>
        ) : (
          <table className="w-full font-mono text-[12px]">
            <thead className="sticky top-0 bg-card text-left text-[10.5px] text-muted-foreground uppercase">
              <tr>
                <th className="px-3.5 py-1.5 font-normal">role</th>
                <th className="px-2 py-1.5 font-normal">can</th>
                <th className="px-2 py-1.5 font-normal">member of</th>
                <th className="px-2 py-1.5 font-normal">connections</th>
                <th className="px-3.5 py-1.5 font-normal">valid until</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {shown.map((role) => (
                <tr key={role.name} className={cn(role.current && "bg-primary/6")}>
                  <td className="px-3.5 py-1.5">
                    <span className="flex items-center gap-2">
                      {role.canLogin ? (
                        <KeyRound className="size-3 text-muted-foreground" aria-label="user" />
                      ) : (
                        <Users className="size-3 text-muted-foreground" aria-label="group" />
                      )}
                      {role.name}
                      {role.current ? <Badge tone="primary">you</Badge> : null}
                    </span>
                    {role.comment ? (
                      <span className="block text-[11px] text-muted-foreground">
                        {role.comment}
                      </span>
                    ) : null}
                  </td>
                  <td className="px-2 py-1.5">
                    <span className="flex flex-wrap gap-1">
                      <Badge tone={role.canLogin ? "info" : "neutral"}>
                        {role.canLogin ? "login" : "group"}
                      </Badge>
                      {attributes(role).map((each) => (
                        <Badge key={each} tone={each === "superuser" ? "warning" : "neutral"}>
                          {each}
                        </Badge>
                      ))}
                    </span>
                  </td>
                  <td className="px-2 py-1.5 text-muted-foreground">
                    {role.memberOf.length > 0 ? role.memberOf.join(", ") : "-"}
                  </td>
                  <td className="px-2 py-1.5 tabular">{role.connectionLimit ?? "unlimited"}</td>
                  <td className="px-3.5 py-1.5 text-muted-foreground">
                    {role.validUntil ?? "always"}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
      <PanelFooter source={roles} />
    </div>
  );
}

function PanelFooter({
  source,
}: {
  source: React.ComponentProps<typeof RefreshControl>["source"];
}) {
  return (
    <footer className="flex h-8 shrink-0 items-center justify-end border-t border-border px-3.5">
      <RefreshControl source={source} />
    </footer>
  );
}
