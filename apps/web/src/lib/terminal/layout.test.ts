import { describe, expect, it } from "vitest";

import {
  arrange,
  insertBeside,
  type Layout,
  layoutSchema,
  paneBeside,
  panesOf,
  removePane,
  replacePane,
  resizeSplit,
  sideAt,
} from "./layout.ts";

/** `a` on the left; `b` above `c` on the right. */
const three: Layout = insertBeside(insertBeside("a", "a", "b", "right"), "b", "c", "bottom");

describe("splitting", () => {
  it("halves the pane it is asked to, on the side it is asked for", () => {
    expect(Object.fromEntries(arrange(three).panes)).toEqual({
      a: { x: 0, y: 0, width: 50, height: 100 },
      b: { x: 50, y: 0, width: 50, height: 50 },
      c: { x: 50, y: 50, width: 50, height: 50 },
    });
    expect(panesOf(insertBeside("a", "a", "b", "left"))).toEqual(["b", "a"]);
    expect(panesOf(insertBeside("a", "a", "b", "top"))).toEqual(["b", "a"]);
  });

  it("takes a whole arrangement as readily as one pane", () => {
    expect(panesOf(insertBeside("x", "x", three, "right"))).toEqual(["x", "a", "b", "c"]);
  });

  it("gives a closed pane's room to its neighbour", () => {
    const left = removePane(three, "b");
    expect(Object.fromEntries(arrange(left!).panes)).toEqual({
      a: { x: 0, y: 0, width: 50, height: 100 },
      c: { x: 50, y: 0, width: 50, height: 100 },
    });
    expect(removePane("a", "a")).toBeNull();
    expect(removePane(three, "nope")).toBe(three);
  });

  it("keeps the place of a pane that reconnected", () => {
    expect(panesOf(replacePane(three, "b", "b2"))).toEqual(["a", "b2", "c"]);
  });
});

it("resizes the split a divider belongs to", () => {
  const { dividers } = arrange(three);
  expect(dividers.map(({ path, direction }) => [path, direction])).toEqual([
    ["", "row"],
    ["1", "column"],
  ]);
  const { panes } = arrange(resizeSplit(three, "1", 0.25));
  expect(panes.get("b")?.height).toBe(25);
  expect(panes.get("a")?.width).toBe(50);
});

it("finds the pane on a side", () => {
  expect(paneBeside(three, "c", "left")).toBe("a");
  expect(paneBeside(three, "c", "top")).toBe("b");
  expect(paneBeside(three, "c", "right")).toBeNull();
  // Both are beside it; the taller one is the one meant.
  expect(paneBeside(resizeSplit(three, "1", 0.25), "a", "right")).toBe("c");
});

it("knows which side a drop is on", () => {
  expect(sideAt(10, 100, 400, 200)).toBe("left");
  expect(sideAt(390, 100, 400, 200)).toBe("right");
  expect(sideAt(200, 5, 400, 200)).toBe("top");
  expect(sideAt(200, 195, 400, 200)).toBe("bottom");
});

it("survives being stored", () => {
  expect(layoutSchema.parse(JSON.parse(JSON.stringify(three)))).toEqual(three);
  expect(layoutSchema.safeParse({ direction: "row", first: "a" }).success).toBe(false);
});
