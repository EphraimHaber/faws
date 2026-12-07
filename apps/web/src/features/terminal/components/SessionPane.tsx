import { RotateCw, Upload } from "lucide-react";
import * as React from "react";

import { Button } from "~/components/ui/button";
import { cn } from "~/lib/utils";
import type { TerminalSession } from "~/lib/terminal/sessions-model";
import { openKubeLogin } from "~/features/kube/loginDialogs";
import { kubeContextOf, useSessions } from "~/stores/sessions";
import { type DroppedFile, droppedFiles, takeDroppedEntries } from "~/lib/dropped-files";
import { FileDropBar } from "./FileDropBar";
import { HostKeyPrompt } from "./HostKeyPrompt";
import { TerminalSurface } from "./TerminalSurface";

/**
 * One tab's contents: the terminal, plus whatever the session needs to say.
 *
 * Errors and exits are rendered *below* the terminal rather than replacing it.
 * An error after two hundred lines of output is usually explained by those
 * lines, and throwing them away to show a red box is the most common way a tool
 * makes a failure harder to understand than it needed to be.
 *
 * An SSH session also takes files: dropped onto the terminal, they are copied
 * to the machine over SFTP on the session's own connection.
 */
export function SessionPane({ session, active }: { session: TerminalSession; active: boolean }) {
  const retry = useSessions((state) => state.retry);
  const close = useSessions((state) => state.close);
  const answerPrompt = useSessions((state) => state.answerPrompt);
  const expiredContext =
    session.status === "errored" && session.error?.code === "KubeUnauthorized"
      ? kubeContextOf(session.id)
      : null;

  const acceptsFiles = session.kind === "ssh" && session.status === "ready";
  const [over, setOver] = React.useState(false);
  const [dropped, setDropped] = React.useState<ReadonlyArray<DroppedFile> | null>(null);

  const dropHandlers: React.HTMLAttributes<HTMLDivElement> = acceptsFiles
    ? {
        onDragOver: (event) => {
          if (!event.dataTransfer.types.includes("Files")) return;
          event.preventDefault();
          event.dataTransfer.dropEffect = "copy";
          setOver(true);
        },
        onDragLeave: (event) => {
          if (event.currentTarget.contains(event.relatedTarget as Node | null)) return;
          setOver(false);
        },
        onDrop: (event) => {
          if (!event.dataTransfer.types.includes("Files")) return;
          event.preventDefault();
          setOver(false);
          // Read during the event: the browser empties the list after it.
          const taken = takeDroppedEntries(event.dataTransfer);
          void droppedFiles(taken).then((files) => {
            if (files.length > 0) setDropped(files);
          });
        },
      }
    : {};

  return (
    <div
      {...dropHandlers}
      // Hidden panes keep their layout box: `display: none` measures 0x0, which
      // makes the fit addon propose nonsense and silences the ResizeObserver
      // that would otherwise recover when the tab comes back.
      className={cn("absolute inset-0 flex flex-col", !active && "invisible")}
      aria-hidden={!active}
    >
      {session.prompt?.kind === "hostkey" ? (
        <HostKeyPrompt
          prompt={session.prompt}
          onRespond={(trust) =>
            answerPrompt(session.id, {
              promptId: session.prompt?.promptId ?? "",
              trust,
              cancelled: trust === "reject",
            })
          }
        />
      ) : null}

      {dropped ? (
        <FileDropBar session={session} files={dropped} onDone={() => setDropped(null)} />
      ) : null}

      {session.status === "connecting" && session.statusMessage ? (
        <div className="shrink-0 border-b border-border/60 px-3 py-1 font-mono text-[11px] text-muted-foreground">
          {session.statusMessage}
        </div>
      ) : null}

      <div className="relative min-h-0 flex-1 p-1.5">
        <TerminalSurface sessionId={session.id} active={active} />
        {over ? (
          <div className="pointer-events-none absolute inset-1.5 flex items-center justify-center rounded-sm border-2 border-dashed border-primary/70 bg-background/60 text-[12px]">
            <Upload className="mr-1.5 size-3.5" /> Copy to {session.title}
          </div>
        ) : null}
      </div>

      {session.status === "errored" && session.error ? (
        <div className="shrink-0 border-t border-danger/40 bg-danger/5 px-3 py-2">
          <div className="flex items-start gap-2">
            <div className="min-w-0 flex-1">
              <p className="font-mono text-[11px] font-medium text-danger">{session.error.code}</p>
              <p className="mt-0.5 text-[11.5px] leading-relaxed text-foreground/90">
                {session.error.userMessage}
              </p>
            </div>
            {expiredContext ? (
              <Button variant="default" onClick={() => openKubeLogin(expiredContext)}>
                Log in again
              </Button>
            ) : null}
            <Button onClick={() => retry(session.id)} title="Connect again">
              <RotateCw className="size-3" /> Retry
            </Button>
          </div>
        </div>
      ) : null}

      {session.status === "exited" && session.exit ? (
        <div className="flex shrink-0 items-center gap-2 border-t border-border px-3 py-1.5 font-mono text-[11px] text-muted-foreground">
          <span>
            exited
            {session.exit.code === null ? "" : ` (code ${session.exit.code})`}
            {session.exit.reason ? ` - ${session.exit.reason}` : ""}
          </span>
          <Button className="ml-auto" variant="ghost" onClick={() => retry(session.id)}>
            <RotateCw className="size-3" /> Restart
          </Button>
          <Button variant="ghost" onClick={() => close(session.id)}>
            Close
          </Button>
        </div>
      ) : null}
    </div>
  );
}
