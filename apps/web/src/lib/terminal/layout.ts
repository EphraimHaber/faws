/**
 * How the panes of one terminal tab are arranged, as plain data.
 *
 * A pane is a session's id. A split holds two of anything, side by side or one
 * above the other, so any arrangement is a tree of halves and closing a pane
 * simply gives its half to the other.
 *
 * The tree is only ever turned into rectangles, never into nested elements: a
 * terminal that changed parent would be a new component, and everything it was
 * in the middle of would be lost.
 */
import { z } from "zod";

export type Pane = string;

export interface Split {
  readonly direction: "row" | "column";
  /** The first half's share, between 0 and 1. */
  readonly ratio: number;
  readonly first: Layout;
  readonly second: Layout;
}

export type Layout = Pane | Split;

export type Side = "left" | "right" | "top" | "bottom";

export const layoutSchema: z.ZodType<Layout> = z.lazy(() =>
  z.union([
    z.string().min(1),
    z.object({
      direction: z.enum(["row", "column"]),
      ratio: z.number().min(0).max(1),
      first: layoutSchema,
      second: layoutSchema,
    }),
  ]),
);

/** In percent of the tab. */
export interface Rect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface Divider {
  /** The halves to follow from the top to reach the split: `0` the first, `1` the second. */
  readonly path: string;
  readonly direction: Split["direction"];
  readonly ratio: number;
  /** What the split covers, both halves together. */
  readonly area: Rect;
}

export function panesOf(layout: Layout): Pane[] {
  return typeof layout === "string"
    ? [layout]
    : [...panesOf(layout.first), ...panesOf(layout.second)];
}

/** The layout with one pane exchanged for something else, or for nothing. */
function exchange(layout: Layout, id: Pane, next: Layout | null): Layout | null {
  if (typeof layout === "string") return layout === id ? next : layout;
  const first = exchange(layout.first, id, next);
  const second = exchange(layout.second, id, next);
  if (first === null || second === null) return first ?? second;
  return first === layout.first && second === layout.second ? layout : { ...layout, first, second };
}

export function removePane(layout: Layout, id: Pane): Layout | null {
  return exchange(layout, id, null);
}

export function replacePane(layout: Layout, id: Pane, next: Pane): Layout {
  return exchange(layout, id, next) ?? next;
}

/** Halves a pane, and puts `added` on one side of it. */
export function insertBeside(layout: Layout, id: Pane, added: Layout, side: Side): Layout {
  const before = side === "left" || side === "top";
  return (
    exchange(layout, id, {
      direction: side === "left" || side === "right" ? "row" : "column",
      ratio: 0.5,
      first: before ? added : id,
      second: before ? id : added,
    }) ?? added
  );
}

export function resizeSplit(layout: Layout, path: string, ratio: number): Layout {
  if (typeof layout === "string") return layout;
  if (path === "") return { ...layout, ratio };
  const half = path[0] === "0" ? "first" : "second";
  return { ...layout, [half]: resizeSplit(layout[half], path.slice(1), ratio) };
}

const WHOLE: Rect = { x: 0, y: 0, width: 100, height: 100 };

export function arrange(layout: Layout): {
  readonly panes: ReadonlyMap<Pane, Rect>;
  readonly dividers: readonly Divider[];
} {
  const panes = new Map<Pane, Rect>();
  const dividers: Divider[] = [];
  const place = (node: Layout, area: Rect, path: string) => {
    if (typeof node === "string") {
      panes.set(node, area);
      return;
    }
    const { direction, ratio } = node;
    dividers.push({ path, direction, ratio, area });
    if (direction === "row") {
      const width = area.width * ratio;
      place(node.first, { ...area, width }, `${path}0`);
      place(node.second, { ...area, x: area.x + width, width: area.width - width }, `${path}1`);
    } else {
      const height = area.height * ratio;
      place(node.first, { ...area, height }, `${path}0`);
      place(node.second, { ...area, y: area.y + height, height: area.height - height }, `${path}1`);
    }
  };
  place(layout, WHOLE, "");
  return { panes, dividers };
}

/** The pane next to one on a side, the one most level with it where there are several. */
export function paneBeside(layout: Layout, id: Pane, side: Side): Pane | null {
  const { panes } = arrange(layout);
  const from = panes.get(id);
  if (!from) return null;
  const sideways = side === "left" || side === "right";
  const [start, size, acrossStart, acrossSize] = sideways
    ? (["x", "width", "y", "height"] as const)
    : (["y", "height", "x", "width"] as const);
  const before = side === "left" || side === "top";
  let best: { id: Pane; shared: number } | null = null;
  for (const [other, rect] of panes) {
    const gap = before
      ? from[start] - (rect[start] + rect[size])
      : rect[start] - (from[start] + from[size]);
    if (Math.abs(gap) > 0.01) continue;
    const shared =
      Math.min(from[acrossStart] + from[acrossSize], rect[acrossStart] + rect[acrossSize]) -
      Math.max(from[acrossStart], rect[acrossStart]);
    if (shared > 0.01 && shared > (best?.shared ?? 0)) best = { id: other, shared };
  }
  return best?.id ?? null;
}

/** Which half of a pane a point is over, for dropping something there. */
export function sideAt(x: number, y: number, width: number, height: number): Side {
  const across = x / width - 0.5;
  const down = y / height - 0.5;
  if (Math.abs(across) >= Math.abs(down)) return across < 0 ? "left" : "right";
  return down < 0 ? "top" : "bottom";
}
