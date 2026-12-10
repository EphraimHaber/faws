import type { SqlForeignKey, SqlRelationDetail } from "@faws/kit";
import { byteSize } from "@faws/shared";
import { KeyRound } from "lucide-react";
import type * as React from "react";

import { useSqlDatabase } from "~/capabilities/sql-database/connection";
import { rowCountLabel } from "~/capabilities/sql-database/format";
import { Badge } from "~/components/ui/badge";

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="flex flex-col gap-2 px-3.5 py-3">
      <h3 className="font-mono text-[10px] tracking-[0.22em] text-muted-foreground uppercase">
        {title}
      </h3>
      {children}
    </section>
  );
}

const cell = "border-b border-border px-2 py-1 text-left align-top";

/** columns, keys, indexes and constraints of one relation. */
export function StructureView({ relation }: { relation: SqlRelationDetail }) {
  const { routes } = useSqlDatabase();
  const keyLink = (key: SqlForeignKey, side: "source" | "target") => {
    const target = side === "target" ? key.target : key.source;
    return (
      <button
        type="button"
        className="cursor-pointer font-mono text-info hover:underline"
        onClick={() => routes.table(target)}
      >
        {target.schema === relation.schema ? "" : `${target.schema}.`}
        {target.table}({(side === "target" ? key.targetColumns : key.columns).join(", ")})
      </button>
    );
  };

  return (
    <div className="min-h-0 flex-1 divide-y divide-border overflow-auto text-[12px]">
      <Section title="Summary">
        <div className="flex flex-wrap gap-x-6 gap-y-1 font-mono text-[11.5px]">
          <span>rows ≈ {rowCountLabel(relation.estimatedRows)}</span>
          {relation.sizeBytes !== null ? <span>size {byteSize(relation.sizeBytes)}</span> : null}
          <span>
            primary key {relation.primaryKey.length > 0 ? relation.primaryKey.join(", ") : "none"}
          </span>
        </div>
        {relation.comment ? <p className="text-muted-foreground">{relation.comment}</p> : null}
      </Section>

      <Section title={`Columns (${relation.columns.length})`}>
        <table className="w-full border-separate border-spacing-0 font-mono text-[11.5px]">
          <thead className="text-muted-foreground">
            <tr>
              <th className={cell}>name</th>
              <th className={cell}>type</th>
              <th className={cell}>null</th>
              <th className={cell}>default</th>
              <th className={cell}>comment</th>
            </tr>
          </thead>
          <tbody>
            {relation.columns.map((column) => (
              <tr key={column.name}>
                <td className={cell}>
                  <span className="flex items-center gap-1">
                    {column.primaryKeyPosition ? (
                      <KeyRound className="size-3 text-warning" />
                    ) : null}
                    {column.name}
                  </span>
                </td>
                <td className={cell}>
                  {column.type}
                  {column.enumValues ? (
                    <span className="block text-[10.5px] text-muted-foreground">
                      {column.enumValues.join(" | ")}
                    </span>
                  ) : null}
                </td>
                <td className={cell}>{column.nullable ? "yes" : "no"}</td>
                <td className={cell}>
                  {column.identity ? <Badge>identity</Badge> : null}
                  {column.generated ? <Badge>generated</Badge> : null} {column.default ?? ""}
                </td>
                <td className={`${cell} font-sans text-muted-foreground`}>
                  {column.comment ?? ""}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </Section>

      {relation.foreignKeys.length > 0 ? (
        <Section title="References">
          <ul className="flex flex-col gap-1 font-mono text-[11.5px]">
            {relation.foreignKeys.map((key) => (
              <li key={key.name}>
                ({key.columns.join(", ")}) → {keyLink(key, "target")}
                <span className="ml-2 text-muted-foreground">
                  on delete {key.onDelete.toLowerCase()}, on update {key.onUpdate.toLowerCase()}
                </span>
              </li>
            ))}
          </ul>
        </Section>
      ) : null}

      {relation.referencedBy.length > 0 ? (
        <Section title="Referenced by">
          <ul className="flex flex-col gap-1 font-mono text-[11.5px]">
            {relation.referencedBy.map((key) => (
              <li key={`${key.source.schema}.${key.source.table}.${key.name}`}>
                {keyLink(key, "source")} → ({key.targetColumns.join(", ")})
              </li>
            ))}
          </ul>
        </Section>
      ) : null}

      {relation.indexes.length > 0 ? (
        <Section title="Indexes">
          <ul className="flex flex-col gap-1 font-mono text-[11.5px]">
            {relation.indexes.map((index) => (
              <li key={index.name} className="flex items-baseline gap-2">
                <span>{index.definition}</span>
                {index.sizeBytes !== null ? (
                  <span className="text-muted-foreground">{byteSize(index.sizeBytes)}</span>
                ) : null}
              </li>
            ))}
          </ul>
        </Section>
      ) : null}

      {relation.constraints.length > 0 ? (
        <Section title="Constraints">
          <ul className="flex flex-col gap-1 font-mono text-[11.5px]">
            {relation.constraints.map((constraint) => (
              <li key={constraint.name}>
                <span className="text-muted-foreground">{constraint.name}</span>{" "}
                {constraint.definition}
              </li>
            ))}
          </ul>
        </Section>
      ) : null}

      {relation.viewDefinition ? (
        <Section title="Definition">
          <pre className="font-mono text-[11.5px] whitespace-pre-wrap">
            {relation.viewDefinition}
          </pre>
        </Section>
      ) : null}
    </div>
  );
}
