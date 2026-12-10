import type { SqlSchemaGraph } from "@faws/kit";
import { useQuery } from "@tanstack/react-query";
import { KeyRound, Maximize2 } from "lucide-react";
import * as React from "react";

import { useSqlDatabase } from "~/capabilities/sql-database/connection";
import { Button } from "~/components/ui/button";
import { ErrorState } from "~/components/ui/error-state";
import { Panel, PanelHeader, PanelSearch, PanelTitle } from "~/components/ui/panel";
import { LoadingRows } from "~/components/ui/spinner";
import { trpc } from "~/lib/trpc";
import { cn } from "~/lib/utils";

const CARD_WIDTH = 230;
const HEADER = 28;
const ROW = 19;
const MAX_ROWS = 16;
const COLUMN_GAP = 110;
const ROW_GAP = 28;

interface Node {
  readonly key: string;
  readonly schema: string;
  readonly name: string;
  readonly external: boolean;
  readonly columns: SqlSchemaGraph["relations"][number]["columns"];
  x: number;
  y: number;
  readonly height: number;
}

interface Edge {
  readonly key: string;
  readonly from: string;
  readonly to: string;
  readonly fromColumn: string;
  readonly toColumn: string;
}

function heightOf(columns: number): number {
  return HEADER + Math.min(columns, MAX_ROWS) * ROW + (columns > MAX_ROWS ? ROW : 0) + 6;
}

/**
 * places tables in columns by how far they sit from the tables they point at:
 * referenced tables on the left, the tables pointing at them to their right.
 */
export function layoutGraph(graph: SqlSchemaGraph): {
  nodes: Node[];
  edges: Edge[];
  width: number;
  height: number;
} {
  const nodes = new Map<string, Node>();
  for (const relation of graph.relations) {
    const key = `${graph.schema}.${relation.name}`;
    nodes.set(key, {
      key,
      schema: graph.schema,
      name: relation.name,
      external: false,
      columns: relation.columns,
      x: 0,
      y: 0,
      height: heightOf(relation.columns.length),
    });
  }
  const edges: Edge[] = [];
  for (const fk of graph.foreignKeys) {
    const from = `${fk.source.schema}.${fk.source.table}`;
    const to = `${fk.target.schema}.${fk.target.table}`;
    for (const [end, ref, columns] of [
      [from, fk.source, fk.columns],
      [to, fk.target, fk.targetColumns],
    ] as const) {
      if (!nodes.has(end)) {
        nodes.set(end, {
          key: end,
          schema: ref.schema,
          name: ref.table,
          external: true,
          columns: columns.map((name) => ({
            name,
            type: "",
            nullable: true,
            primaryKeyPosition: null,
          })),
          x: 0,
          y: 0,
          height: heightOf(columns.length),
        });
      }
    }
    edges.push({
      key: `${fk.name}:${from}`,
      from,
      to,
      fromColumn: fk.columns[0] ?? "",
      toColumn: fk.targetColumns[0] ?? "",
    });
  }

  const outgoing = new Map<string, string[]>();
  for (const edge of edges) {
    if (edge.from === edge.to) continue;
    outgoing.set(edge.from, [...(outgoing.get(edge.from) ?? []), edge.to]);
  }
  const layer = new Map<string, number>();
  const visiting = new Set<string>();
  const depth = (key: string): number => {
    const known = layer.get(key);
    if (known !== undefined) return known;
    if (visiting.has(key)) return 0;
    visiting.add(key);
    const targets = outgoing.get(key) ?? [];
    const value = targets.length === 0 ? 0 : 1 + Math.max(...targets.map(depth));
    visiting.delete(key);
    layer.set(key, value);
    return value;
  };
  for (const key of nodes.keys()) depth(key);

  const layers: Node[][] = [];
  for (const node of nodes.values()) {
    const index = layer.get(node.key) ?? 0;
    (layers[index] ??= []).push(node);
  }

  // each column is ordered by where its neighbours in the previous column sit, which uncrosses most edges
  const order = new Map<string, number>();
  layers.forEach((column, index) => {
    if (index === 0) column.sort((a, b) => a.name.localeCompare(b.name));
    else {
      const centre = (node: Node) => {
        const positions = edges
          .filter((edge) => edge.from === node.key && order.has(edge.to))
          .map((edge) => order.get(edge.to)!);
        return positions.length > 0
          ? positions.reduce((a, b) => a + b, 0) / positions.length
          : Number.POSITIVE_INFINITY;
      };
      column.sort((a, b) => centre(a) - centre(b) || a.name.localeCompare(b.name));
    }
    column.forEach((node, i) => order.set(node.key, i));
  });

  let height = 0;
  layers.forEach((column, index) => {
    let y = 0;
    for (const node of column) {
      node.x = index * (CARD_WIDTH + COLUMN_GAP);
      node.y = y;
      y += node.height + ROW_GAP;
    }
    height = Math.max(height, y);
  });

  return {
    nodes: [...nodes.values()],
    edges,
    width: Math.max(1, layers.length) * (CARD_WIDTH + COLUMN_GAP) - COLUMN_GAP,
    height,
  };
}

function columnY(node: Node, column: string): number {
  const index = node.columns.findIndex((entry) => entry.name === column);
  const row = index === -1 || index >= MAX_ROWS ? MAX_ROWS : index;
  return node.y + HEADER + row * ROW + ROW / 2;
}

/** the tables of one schema and the keys between them, panned with a drag and zoomed with the wheel. */
export function SchemaDiagram({ schema }: { schema: string }) {
  const { ref, routes } = useSqlDatabase();
  const graph = useQuery(trpc.sql.graph.queryOptions({ ref, schema }));
  const [find, setFind] = React.useState("");
  const [hover, setHover] = React.useState<string | null>(null);
  const [view, setView] = React.useState({ x: 20, y: 20, scale: 1 });
  const drag = React.useRef<{ x: number; y: number } | null>(null);
  const frame = React.useRef<HTMLDivElement>(null);

  const layout = React.useMemo(() => (graph.data ? layoutGraph(graph.data) : null), [graph.data]);
  const byKey = React.useMemo(
    () => new Map((layout?.nodes ?? []).map((node) => [node.key, node])),
    [layout],
  );

  const fit = React.useCallback(() => {
    const box = frame.current?.getBoundingClientRect();
    if (!box || !layout) return;
    const scale = Math.min(
      1.2,
      Math.max(
        0.2,
        Math.min((box.width - 40) / layout.width, (box.height - 40) / Math.max(layout.height, 1)),
      ),
    );
    setView({ x: 20, y: 20, scale });
  }, [layout]);
  React.useEffect(fit, [fit]);

  // centre the first table whose name matches the search
  React.useEffect(() => {
    if (!find || !layout) return;
    const match = layout.nodes.find((node) => node.name.toLowerCase().includes(find.toLowerCase()));
    const box = frame.current?.getBoundingClientRect();
    if (!match || !box) return;
    setView((current) => ({
      ...current,
      x: box.width / 2 - (match.x + CARD_WIDTH / 2) * current.scale,
      y: box.height / 3 - match.y * current.scale,
    }));
  }, [find, layout]);

  const lit = (key: string) => hover === null || hover === key;
  const needle = find.toLowerCase();

  return (
    <Panel className="flex min-h-0 flex-1 flex-col">
      <PanelHeader refresh={graph} refreshLabel="the diagram">
        <PanelTitle>Diagram</PanelTitle>
        <span className="font-mono text-[12px]">{schema}</span>
        {graph.data ? (
          <span className="text-[11px] text-muted-foreground">
            {graph.data.relations.length} relations, {graph.data.foreignKeys.length} keys
          </span>
        ) : null}
        <span className="ml-auto" />
        <PanelSearch value={find} onChange={setFind} placeholder="Find a table" />
        <Button size="icon" variant="ghost" onClick={fit} aria-label="Fit to view">
          <Maximize2 className="size-3.5" />
        </Button>
      </PanelHeader>
      {graph.isPending ? (
        <LoadingRows />
      ) : graph.isError ? (
        <ErrorState error={graph.error} onRetry={() => void graph.refetch()} />
      ) : layout && layout.nodes.length === 0 ? (
        <p className="px-3.5 py-4 text-[12.5px] text-muted-foreground">
          This schema has no tables.
        </p>
      ) : layout ? (
        <div
          ref={frame}
          className="relative min-h-0 flex-1 cursor-grab overflow-hidden bg-background/40 active:cursor-grabbing"
          onWheel={(event) => {
            const box = frame.current!.getBoundingClientRect();
            const px = event.clientX - box.left;
            const py = event.clientY - box.top;
            setView((current) => {
              const scale = Math.min(
                2.5,
                Math.max(0.15, current.scale * Math.exp(-event.deltaY * 0.0015)),
              );
              const ratio = scale / current.scale;
              return { scale, x: px - (px - current.x) * ratio, y: py - (py - current.y) * ratio };
            });
          }}
          onPointerDown={(event) => {
            if ((event.target as Element).closest("[data-card]")) return;
            drag.current = { x: event.clientX, y: event.clientY };
            (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
          }}
          onPointerMove={(event) => {
            if (!drag.current) return;
            const dx = event.clientX - drag.current.x;
            const dy = event.clientY - drag.current.y;
            drag.current = { x: event.clientX, y: event.clientY };
            setView((current) => ({ ...current, x: current.x + dx, y: current.y + dy }));
          }}
          onPointerUp={() => (drag.current = null)}
        >
          <svg className="absolute inset-0 size-full">
            <g transform={`translate(${view.x} ${view.y}) scale(${view.scale})`}>
              {layout.edges.map((edge) => {
                const from = byKey.get(edge.from);
                const to = byKey.get(edge.to);
                if (!from || !to) return null;
                const leftward = from.x >= to.x;
                const x1 = leftward ? from.x : from.x + CARD_WIDTH;
                const x2 = leftward ? to.x + CARD_WIDTH : to.x;
                const y1 = columnY(from, edge.fromColumn);
                const y2 = columnY(to, edge.toColumn);
                const bend = Math.max(40, Math.abs(x2 - x1) / 2);
                const self = edge.from === edge.to;
                const path = self
                  ? `M ${x1} ${y1} C ${x1 - 50} ${y1}, ${x1 - 50} ${y2}, ${x1} ${y2}`
                  : `M ${x1} ${y1} C ${x1 + (leftward ? -bend : bend)} ${y1}, ${x2 + (leftward ? bend : -bend)} ${y2}, ${x2} ${y2}`;
                const active = hover === edge.from || hover === edge.to;
                return (
                  <path
                    key={edge.key}
                    d={path}
                    fill="none"
                    className={cn(active ? "stroke-primary" : "stroke-muted-foreground/40")}
                    strokeWidth={active ? 2 : 1.2}
                    markerEnd="url(#faws-erd-arrow)"
                  />
                );
              })}
              <defs>
                <marker
                  id="faws-erd-arrow"
                  viewBox="0 0 8 8"
                  refX="7"
                  refY="4"
                  markerWidth="7"
                  markerHeight="7"
                  orient="auto"
                >
                  <path d="M0,0 L8,4 L0,8 z" className="fill-muted-foreground/60" />
                </marker>
              </defs>
              {layout.nodes.map((node) => (
                <foreignObject
                  key={node.key}
                  x={node.x}
                  y={node.y}
                  width={CARD_WIDTH}
                  height={node.height}
                  opacity={
                    lit(node.key) ||
                    layout.edges.some(
                      (edge) =>
                        (edge.from === hover && edge.to === node.key) ||
                        (edge.to === hover && edge.from === node.key),
                    )
                      ? 1
                      : 0.35
                  }
                >
                  <div
                    data-card
                    onPointerEnter={() => setHover(node.key)}
                    onPointerLeave={() => setHover(null)}
                    onClick={() => routes.table({ schema: node.schema, table: node.name })}
                    className={cn(
                      "flex size-full cursor-pointer flex-col overflow-hidden rounded-md border bg-card font-mono text-[11px] shadow-sm",
                      node.external ? "border-dashed border-border" : "border-border",
                      needle &&
                        node.name.toLowerCase().includes(needle) &&
                        "border-primary ring-2 ring-primary/30",
                    )}
                  >
                    <div className="flex h-7 shrink-0 items-center gap-1 border-b border-border bg-muted/60 px-2">
                      {node.external ? (
                        <span className="text-muted-foreground">{node.schema}.</span>
                      ) : null}
                      <span className="truncate font-medium">{node.name}</span>
                    </div>
                    {node.columns.slice(0, MAX_ROWS).map((column) => (
                      <div key={column.name} className="flex h-[19px] items-center gap-1 px-2">
                        {column.primaryKeyPosition ? (
                          <KeyRound className="size-2.5 shrink-0 text-warning" />
                        ) : (
                          <span className="w-2.5" />
                        )}
                        <span className="truncate">{column.name}</span>
                        <span className="ml-auto truncate pl-2 text-[10px] text-muted-foreground">
                          {column.type}
                        </span>
                      </div>
                    ))}
                    {node.columns.length > MAX_ROWS ? (
                      <div className="h-[19px] px-2 text-[10px] text-muted-foreground">
                        {node.columns.length - MAX_ROWS} more
                      </div>
                    ) : null}
                  </div>
                </foreignObject>
              ))}
            </g>
          </svg>
        </div>
      ) : null}
    </Panel>
  );
}
