import * as React from "react";

import { useSessions } from "~/stores/sessions";
import { focusTerminal, mountTerminal, setRendererActive } from "~/lib/terminal/xterm";

/**
 * One terminal, attached to one div.
 *
 * The `sessionId` prop is the whole design: a component whose only identity
 * is a stable string cannot be told to rebuild, so the terminal it hosts
 * survives every re-render of everything around it. Theme, focus and sizing are
 * applied imperatively from effects rather than flowing down as props, for the
 * same reason.
 */
export function TerminalSurface({ sessionId, shown }: { sessionId: string; shown: boolean }) {
  const hostRef = React.useRef<HTMLDivElement>(null);
  const setFocused = useSessions((state) => state.setFocused);

  React.useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    mountTerminal(sessionId, host, setFocused, () => {
      if (useSessions.getState().activeId === sessionId) focusTerminal(sessionId);
    });
  }, [sessionId, setFocused]);

  // Only the panes on screen get a WebGL context; see lib/terminal/xterm.
  React.useEffect(() => {
    setRendererActive(sessionId, shown);
  }, [sessionId, shown]);

  return <div ref={hostRef} className="h-full w-full" />;
}
