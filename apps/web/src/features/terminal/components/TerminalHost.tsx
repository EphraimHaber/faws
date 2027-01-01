import * as React from "react";
import { createPortal } from "react-dom";

import { useTheme } from "~/contexts/ThemeContext";
import { isFinished } from "~/lib/terminal/sessions-model";
import { applyTheme, focusTerminal } from "~/lib/terminal/xterm";
import { useSessions } from "~/stores/sessions";
import { TerminalPanes } from "./TerminalPanes";

/** The element every terminal is in, carried to wherever they are shown. */
let element: HTMLDivElement | null = null;

function hostElement(): HTMLDivElement {
  if (!element) {
    element = document.createElement("div");
    element.className = "absolute inset-0";
  }
  return element;
}

/**
 * Keeps every terminal mounted for as long as its session is open.
 *
 * Rendered once in RootLayout, into an element of its own rather than into
 * the dock or the page: a route component is unmounted on navigation, and an
 * xterm instance's entire value - scrollback, cursor, an open vim, a
 * half-typed command - lives in that instance with no way to serialise and
 * restore it. A `TerminalSlot` takes that element in and lets it go again, and
 * React never learns that anything moved.
 */
export function TerminalHost() {
  const sessions = useSessions((state) => state.sessions);
  const activeId = useSessions((state) => state.activeId);
  const { theme } = useTheme();

  React.useEffect(() => {
    // `theme` is the trigger rather than an input: applyTheme reads the live
    // computed palette, which is only correct once ThemeProvider has flipped
    // the class on the document.
    applyTheme();
    // oxlint-disable-next-line react/exhaustive-effect-dependencies
  }, [theme]);

  // Coming on screen focuses it too, from TerminalSurface. Nothing re-fits
  // here on purpose: every way a pane's box can change is seen by the
  // ResizeObserver that mountTerminal installs.
  React.useEffect(() => {
    if (!activeId) return;
    // Something else in its pane may be what made it active: the question a
    // drop asks, whose Enter must not end up in the shell.
    const pane = document.activeElement?.closest<HTMLElement>("[data-pane]");
    if (pane?.dataset["pane"] !== activeId) focusTerminal(activeId);
  }, [activeId]);

  // A live session is a remote process; leaving without a word would kill it.
  const live = sessions.some((session) => !isFinished(session) && session.status === "ready");
  React.useEffect(() => {
    if (!live) return;
    const handler = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", handler);
    return () => window.removeEventListener("beforeunload", handler);
  }, [live]);

  return createPortal(<TerminalPanes />, hostElement());
}

/** Where the terminals are on screen. One at a time; the last one to appear has them. */
export function TerminalSlot() {
  const ref = React.useRef<HTMLDivElement>(null);
  React.useLayoutEffect(() => {
    const slot = ref.current;
    const host = hostElement();
    slot?.append(host);
    // Being moved takes the keyboard from it.
    const frame = requestAnimationFrame(() => {
      const { activeId } = useSessions.getState();
      if (activeId) focusTerminal(activeId);
    });
    return () => {
      cancelAnimationFrame(frame);
      if (host.parentElement === slot) host.remove();
    };
  }, []);
  return <div ref={ref} className="relative min-h-0 flex-1 overflow-hidden bg-card" />;
}
