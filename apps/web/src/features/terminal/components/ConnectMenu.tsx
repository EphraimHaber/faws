import { useHotkeys } from "@tanstack/react-hotkeys";
import { Columns2, Plus, Rows2 } from "lucide-react";
import * as React from "react";

import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { MachineDialog } from "~/features/ssh/components/MachineDialog";
import { type SshPlace, useSshPlaces } from "~/features/ssh/places";
import type { Side } from "~/lib/terminal/layout";
import { recentActions } from "~/stores/recents";
import { useOverlay } from "~/stores/overlays";
import { useSessions } from "~/stores/sessions";

/** From here on a list is quicker to search than to read. */
const SEARCH_FROM = 9;

/**
 * The plus beside the tabs: every saved machine and `~/.ssh/config` host, one
 * click from a new tab, or from half of the pane in front.
 */
export function ConnectMenu() {
  const [anchor, setAnchor] = React.useState<DOMRect | null>(null);
  const [adding, setAdding] = React.useState(false);
  const [filter, setFilter] = React.useState("");
  const list = React.useRef<HTMLDivElement>(null);
  const places = useSshPlaces();
  const activeId = useSessions((state) => state.activeId);
  const open = useSessions((state) => state.open);
  const setDialog = useSessions((state) => state.setDialog);
  const { isTop } = useOverlay("terminal-connect", anchor !== null);

  const close = () => {
    setAnchor(null);
    setFilter("");
  };
  useHotkeys([{ hotkey: "Escape", callback: close, options: { ignoreInputs: false } }], {
    enabled: anchor !== null && isTop,
  });

  const connect = (place: SshPlace, side?: Side) => {
    close();
    open(place.target, side && activeId ? { beside: activeId, side } : undefined);
    recentActions.record(place.ref);
  };

  const wanted = filter.trim().toLowerCase();
  const found = places.filter((place) =>
    `${place.name} ${place.address}`.toLowerCase().includes(wanted),
  );

  return (
    <>
      <Button
        variant="ghost"
        aria-label="New connection"
        title="New connection"
        aria-expanded={anchor !== null}
        onClick={(event) => setAnchor(anchor ? null : event.currentTarget.getBoundingClientRect())}
      >
        <Plus className="size-3.5" />
      </Button>

      {anchor ? (
        <>
          <button
            type="button"
            aria-label="Close the connections menu"
            className="fixed inset-0 z-40 cursor-default"
            onClick={close}
          />
          <div
            ref={list}
            role="dialog"
            aria-label="New connection"
            style={{
              top: anchor.bottom + 6,
              left: Math.max(8, Math.min(anchor.left, window.innerWidth - 360)),
              maxHeight: Math.max(160, window.innerHeight - anchor.bottom - 20),
            }}
            className="fixed z-50 flex min-w-64 max-w-[22rem] flex-col rounded-lg border border-border bg-popover p-1 text-[12.5px] shadow-xl"
            onKeyDown={(event) => {
              const step = event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0;
              if (step === 0) return;
              event.preventDefault();
              const rows = [
                ...(list.current?.querySelectorAll<HTMLElement>("input, [data-row]") ?? []),
              ];
              const at = rows.indexOf(document.activeElement as HTMLElement);
              rows[(at + step + rows.length) % rows.length]?.focus();
            }}
          >
            {places.length >= SEARCH_FROM ? (
              <Input
                autoFocus
                aria-label="Find a machine"
                placeholder="Find a machine…"
                value={filter}
                onChange={(event) => setFilter(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter" && found[0]) connect(found[0]);
                }}
                className="mb-1 shrink-0"
              />
            ) : null}
            <ul className="min-h-0 overflow-auto">
              {found.map((place, index) => (
                <li key={place.key} className="group flex items-center rounded hover:bg-accent">
                  <button
                    type="button"
                    data-row
                    autoFocus={index === 0 && places.length < SEARCH_FROM}
                    onClick={() => connect(place)}
                    className="flex min-w-0 flex-1 cursor-pointer items-baseline gap-3 rounded px-2.5 py-1.5 text-left focus-visible:bg-accent focus-visible:outline-none"
                  >
                    <span className="truncate">{place.name}</span>
                    <span className="truncate font-mono text-[11px] text-muted-foreground">
                      {place.address}
                    </span>
                  </button>
                  {activeId ? (
                    <span className="flex shrink-0 pr-1 opacity-0 group-focus-within:opacity-100 group-hover:opacity-100">
                      <SplitButton
                        label={`Open ${place.name} to the right`}
                        onClick={() => connect(place, "right")}
                      >
                        <Columns2 className="size-3" />
                      </SplitButton>
                      <SplitButton
                        label={`Open ${place.name} below`}
                        onClick={() => connect(place, "bottom")}
                      >
                        <Rows2 className="size-3" />
                      </SplitButton>
                    </span>
                  ) : null}
                </li>
              ))}
              {found.length === 0 ? (
                <li className="px-2.5 py-1.5 text-muted-foreground">
                  {places.length === 0 ? "No machines saved yet." : "Nothing matches."}
                </li>
              ) : null}
            </ul>
            <div className="mt-1 flex shrink-0 flex-col border-t border-border pt-1 text-muted-foreground">
              {(
                [
                  ["Add a machine…", () => setAdding(true)],
                  ["Instance, pod or another host…", () => setDialog("ssh")],
                ] as const
              ).map(([label, act]) => (
                <button
                  key={label}
                  type="button"
                  data-row
                  onClick={() => {
                    close();
                    act();
                  }}
                  className="cursor-pointer rounded px-2.5 py-1.5 text-left hover:bg-accent hover:text-foreground focus-visible:bg-accent focus-visible:outline-none"
                >
                  {label}
                </button>
              ))}
            </div>
          </div>
        </>
      ) : null}
      {adding ? <MachineDialog draft={{ kind: "new" }} onClose={() => setAdding(false)} /> : null}
    </>
  );
}

function SplitButton({
  label,
  onClick,
  children,
}: {
  label: string;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      onClick={onClick}
      className="grid size-6 cursor-pointer place-items-center rounded text-muted-foreground hover:bg-muted hover:text-foreground"
    >
      {children}
    </button>
  );
}
