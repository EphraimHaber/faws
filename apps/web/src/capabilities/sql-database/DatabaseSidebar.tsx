import type { SqlRelationSummary, SqlSchemaSummary, SqlTableRef } from "@faws/kit";
import { useQuery } from "@tanstack/react-query";
import {
  ChevronRight,
  Eye,
  FolderTree,
  KeyRound,
  Network,
  Server,
  Table2,
  TerminalSquare,
  Users,
} from "lucide-react";
import * as React from "react";

import { useSqlDatabase } from "~/capabilities/sql-database/connection";
import { KIND_LABELS, rowCountLabel } from "~/capabilities/sql-database/format";
import { RefreshControl } from "~/components/refresh";
import { ErrorState } from "~/components/ui/error-state";
import { LoadingRows } from "~/components/ui/spinner";
import { trpc } from "~/lib/trpc";
import { cn } from "~/lib/utils";

type Mode = "overview" | "table" | "console" | "diagram" | "server";

function includes(text: string, needle: string): boolean {
  return text.toLowerCase().includes(needle);
}

/** the database's schemas as a tree, with its roles and the console, diagram and server views. */
export function DatabaseSidebar({
  schema,
  onSchema,
  active,
  title,
  mode,
}: {
  schema: string;
  onSchema: (schema: string) => void;
  active: SqlTableRef | null;
  title: string;
  mode: Mode;
}) {
  const { ref, routes } = useSqlDatabase();
  const ping = useQuery(trpc.sql.ping.queryOptions({ ref }));
  const databases = useQuery(trpc.sql.databases.queryOptions({ ref }));
  const schemas = useQuery(trpc.sql.schemas.queryOptions({ ref }));
  const relations = useQuery(trpc.sql.relations.queryOptions({ ref, schema: null }));
  const roles = useQuery(trpc.sql.roles.queryOptions({ ref }));
  const [query, setQuery] = React.useState("");
  const needle = query.trim().toLowerCase();

  // a schema starts open when it is the one in view; a click flips it from there
  const [flipped, setFlipped] = React.useState<ReadonlySet<string>>(new Set());
  const isOpen = (name: string) => (name === schema) !== flipped.has(name);
  const toggle = (name: string) =>
    setFlipped((current) => {
      const next = new Set(current);
      if (next.has(name)) next.delete(name);
      else next.add(name);
      return next;
    });

  const bySchema = React.useMemo(() => {
    const map = new Map<string, SqlRelationSummary[]>();
    for (const relation of relations.data ?? []) {
      const list = map.get(relation.schema) ?? [];
      list.push(relation);
      map.set(relation.schema, list);
    }
    return map;
  }, [relations.data]);

  const userSchemas = (schemas.data ?? []).filter((entry) => !entry.system);
  const systemSchemas = (schemas.data ?? []).filter((entry) => entry.system);
  const shownSchemas = userSchemas.filter(
    (entry) =>
      !needle ||
      includes(entry.name, needle) ||
      (bySchema.get(entry.name) ?? []).some((relation) => includes(relation.name, needle)),
  );
  const shownRoles = (roles.data ?? []).filter((role) =>
    needle ? includes(role.name, needle) : !role.system,
  );
  const [rolesOpen, setRolesOpen] = React.useState(false);
  const [systemOpen, setSystemOpen] = React.useState(false);

  const currentDatabase = ping.data?.database;
  const switchable = (databases.data ?? []).filter(
    (database) => database.canConnect && !database.isTemplate,
  );

  return (
    <aside className="flex w-64 shrink-0 flex-col rounded-lg border border-border bg-card">
      <header className="flex h-10 shrink-0 items-center gap-2 border-b border-border px-3">
        <button
          type="button"
          className={cn(
            "min-w-0 flex-1 cursor-pointer truncate text-left text-[13px]",
            mode === "overview" && "text-primary",
          )}
          onClick={routes.overview}
        >
          {title}
        </button>
        <RefreshControl
          source={[databases, schemas, relations, roles]}
          label="databases, schemas, tables and roles"
        />
      </header>
      <div className="flex flex-col gap-1.5 border-b border-border p-2">
        <select
          className="h-7 rounded border border-border bg-background/60 px-1.5 font-mono text-[12px]"
          value={currentDatabase ?? ""}
          onChange={(event) => routes.database(event.target.value)}
          aria-label="Database"
          title="Database on this server"
        >
          {currentDatabase && !switchable.some((database) => database.name === currentDatabase) ? (
            <option value={currentDatabase}>{currentDatabase}</option>
          ) : null}
          {switchable.map((database) => (
            <option key={database.name} value={database.name}>
              {database.name}
            </option>
          ))}
        </select>
        <div className="flex flex-col">
          <NavButton active={mode === "console"} onClick={() => routes.console()}>
            <TerminalSquare className="size-3.5" /> SQL console
          </NavButton>
          <NavButton active={mode === "diagram"} onClick={() => routes.diagram(schema)}>
            <Network className="size-3.5" /> Diagram of {schema}
          </NavButton>
          <NavButton active={mode === "server"} onClick={() => routes.server("databases")}>
            <Server className="size-3.5" /> Databases, roles and backups
          </NavButton>
        </div>
        <input
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="Find a schema, table or role"
          aria-label="Find a schema, table or role"
          className="h-7 rounded border border-border bg-background/50 px-2 text-[12px] placeholder:text-muted-foreground/55 focus:border-primary/50 focus:outline-none"
        />
      </div>
      <div className="min-h-0 flex-1 overflow-auto p-1">
        {schemas.isPending ? (
          <LoadingRows rows={8} />
        ) : schemas.isError ? (
          <ErrorState error={schemas.error} onRetry={() => void schemas.refetch()} />
        ) : (
          <>
            <SectionLabel>Schemas · {userSchemas.length}</SectionLabel>
            {shownSchemas.length === 0 ? (
              <p className="px-2 py-1.5 text-[12px] text-muted-foreground">
                {needle ? "No schema or table matches." : "No schemas of your own."}
              </p>
            ) : (
              <ul>
                {shownSchemas.map((entry) => (
                  <SchemaNode
                    key={entry.name}
                    entry={entry}
                    relations={bySchema.get(entry.name) ?? null}
                    loading={relations.isPending}
                    needle={needle}
                    expanded={needle !== "" || isOpen(entry.name)}
                    current={entry.name === schema}
                    active={active}
                    onToggle={() => toggle(entry.name)}
                    onPick={() => onSchema(entry.name)}
                  />
                ))}
              </ul>
            )}

            {systemSchemas.length > 0 && !needle ? (
              <>
                <Disclosure open={systemOpen} onToggle={() => setSystemOpen(!systemOpen)}>
                  System schemas · {systemSchemas.length}
                </Disclosure>
                {systemOpen ? (
                  <ul>
                    {systemSchemas.map((entry) => (
                      <SystemSchemaNode
                        key={entry.name}
                        entry={entry}
                        expanded={isOpen(entry.name)}
                        current={entry.name === schema}
                        active={active}
                        onToggle={() => toggle(entry.name)}
                        onPick={() => onSchema(entry.name)}
                      />
                    ))}
                  </ul>
                ) : null}
              </>
            ) : null}

            <Disclosure open={rolesOpen || needle !== ""} onToggle={() => setRolesOpen(!rolesOpen)}>
              Roles · {roles.data ? roles.data.filter((role) => !role.system).length : "…"}
            </Disclosure>
            {rolesOpen || needle !== "" ? (
              roles.isError ? (
                <p className="px-2 py-1.5 text-[12px] text-danger">{roles.error.message}</p>
              ) : shownRoles.length === 0 ? (
                <p className="px-2 py-1.5 text-[12px] text-muted-foreground">
                  {needle ? "No role matches." : "No roles of your own."}
                </p>
              ) : (
                <ul>
                  {shownRoles.map((role) => (
                    <li key={role.name}>
                      <button
                        type="button"
                        onClick={() => routes.server("roles", role.name)}
                        className="flex w-full cursor-pointer items-center gap-2 rounded py-1 pr-2 pl-5 text-left hover:bg-accent"
                        title={role.canLogin ? "A user that can sign in" : "A group role"}
                      >
                        {role.canLogin ? (
                          <KeyRound className="size-3.5 shrink-0 text-muted-foreground" />
                        ) : (
                          <Users className="size-3.5 shrink-0 text-muted-foreground" />
                        )}
                        <span className="min-w-0 flex-1 truncate font-mono text-[12px]">
                          {role.name}
                        </span>
                        {role.superuser ? (
                          <span className="font-mono text-[10px] text-warning">super</span>
                        ) : null}
                      </button>
                    </li>
                  ))}
                </ul>
              )
            ) : null}
          </>
        )}
      </div>
    </aside>
  );
}

function NavButton({
  active,
  onClick,
  children,
}: {
  active: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        "flex cursor-pointer items-center gap-2 rounded px-2 py-1 text-left text-[12.5px] hover:bg-accent",
        active && "bg-accent text-foreground",
      )}
    >
      {children}
    </button>
  );
}

function SectionLabel({ children }: { children: React.ReactNode }) {
  return (
    <p className="px-2 pt-1.5 pb-1 font-mono text-[10px] tracking-[0.18em] text-muted-foreground uppercase">
      {children}
    </p>
  );
}

function Disclosure({
  open,
  onToggle,
  children,
}: {
  open: boolean;
  onToggle: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onToggle}
      aria-expanded={open}
      className="mt-1 flex w-full cursor-pointer items-center gap-1 rounded px-1 pt-1.5 pb-1 font-mono text-[10px] tracking-[0.18em] text-muted-foreground uppercase hover:text-foreground"
    >
      <ChevronRight className={cn("size-3 transition-transform", open && "rotate-90")} />
      {children}
    </button>
  );
}

function SchemaRow({
  entry,
  expanded,
  current,
  onToggle,
  onPick,
}: {
  entry: SqlSchemaSummary;
  expanded: boolean;
  current: boolean;
  onToggle: () => void;
  onPick: () => void;
}) {
  return (
    <div className={cn("flex items-center rounded hover:bg-accent", current && "text-foreground")}>
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={expanded}
        aria-label={`${expanded ? "Collapse" : "Expand"} ${entry.name}`}
        className="cursor-pointer p-1 text-muted-foreground"
      >
        <ChevronRight className={cn("size-3 transition-transform", expanded && "rotate-90")} />
      </button>
      <button
        type="button"
        onClick={onPick}
        title={`Owned by ${entry.owner}`}
        className="flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 py-1 pr-2 text-left"
      >
        <FolderTree
          className={cn("size-3.5 shrink-0", current ? "text-primary" : "text-muted-foreground")}
        />
        <span className="min-w-0 flex-1 truncate font-mono text-[12px]">{entry.name}</span>
        <span className="shrink-0 font-mono text-[10.5px] text-muted-foreground tabular">
          {entry.relationCount}
        </span>
      </button>
    </div>
  );
}

function SchemaNode({
  entry,
  relations,
  loading,
  needle,
  expanded,
  current,
  active,
  onToggle,
  onPick,
}: {
  entry: SqlSchemaSummary;
  relations: SqlRelationSummary[] | null;
  loading: boolean;
  needle: string;
  expanded: boolean;
  current: boolean;
  active: SqlTableRef | null;
  onToggle: () => void;
  onPick: () => void;
}) {
  const list = relations ?? [];
  const shown =
    needle && !includes(entry.name, needle)
      ? list.filter((relation) => includes(relation.name, needle))
      : list;
  return (
    <li>
      <SchemaRow
        entry={entry}
        expanded={expanded}
        current={current}
        onToggle={onToggle}
        onPick={onPick}
      />
      {expanded ? (
        loading ? (
          <LoadingRows rows={3} />
        ) : (
          <RelationList relations={shown} active={active} />
        )
      ) : null}
    </li>
  );
}

/** catalog schemas are large, so their relations load only when opened. */
function SystemSchemaNode({
  entry,
  expanded,
  current,
  active,
  onToggle,
  onPick,
}: {
  entry: SqlSchemaSummary;
  expanded: boolean;
  current: boolean;
  active: SqlTableRef | null;
  onToggle: () => void;
  onPick: () => void;
}) {
  const { ref } = useSqlDatabase();
  const relations = useQuery({
    ...trpc.sql.relations.queryOptions({ ref, schema: entry.name }),
    enabled: expanded,
  });
  return (
    <li>
      <SchemaRow
        entry={entry}
        expanded={expanded}
        current={current}
        onToggle={onToggle}
        onPick={onPick}
      />
      {expanded ? (
        relations.isPending ? (
          <LoadingRows rows={3} />
        ) : relations.isError ? (
          <ErrorState error={relations.error} onRetry={() => void relations.refetch()} />
        ) : (
          <RelationList relations={relations.data} active={active} />
        )
      ) : null}
    </li>
  );
}

function RelationList({
  relations,
  active,
}: {
  relations: ReadonlyArray<SqlRelationSummary>;
  active: SqlTableRef | null;
}) {
  const { routes } = useSqlDatabase();
  if (relations.length === 0) {
    return <p className="py-1 pl-8 text-[12px] text-muted-foreground">No tables or views.</p>;
  }
  return (
    <ul>
      {relations.map((relation) => {
        const isActive = active?.schema === relation.schema && active.table === relation.name;
        const Icon =
          relation.kind === "view" || relation.kind === "materialized-view" ? Eye : Table2;
        return (
          <li key={relation.name}>
            <button
              type="button"
              onClick={() => routes.table({ schema: relation.schema, table: relation.name })}
              className={cn(
                "flex w-full cursor-pointer items-center gap-2 rounded py-1 pr-2 pl-8 text-left hover:bg-accent",
                isActive && "bg-primary/12 text-foreground",
                !relation.canSelect && "opacity-50",
              )}
              title={`${KIND_LABELS[relation.kind]}${relation.comment ? ` · ${relation.comment}` : ""}${
                relation.canSelect ? "" : " · no SELECT privilege"
              }`}
            >
              <Icon className="size-3.5 shrink-0 text-muted-foreground" />
              <span className="min-w-0 flex-1 truncate font-mono text-[12px]">{relation.name}</span>
              <span className="shrink-0 font-mono text-[10.5px] text-muted-foreground tabular">
                {rowCountLabel(relation.estimatedRows)}
              </span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}
