import type * as React from "react";

/** The drag payload type for a terminal, so a dropped file or column is not one. */
export const PANE_DRAG_TYPE = "application/x-faws-terminal";

export interface PaneDrag {
  readonly id: string;
  /** Everything in its tab, rather than the one pane. */
  readonly whole: boolean;
}

export function startPaneDrag(event: React.DragEvent, drag: PaneDrag): void {
  event.dataTransfer.setData(PANE_DRAG_TYPE, JSON.stringify(drag));
  event.dataTransfer.effectAllowed = "move";
}

export function readPaneDrag(event: React.DragEvent): PaneDrag | null {
  const data = event.dataTransfer.getData(PANE_DRAG_TYPE);
  return data ? (JSON.parse(data) as PaneDrag) : null;
}
