import { RotateCw, Upload } from "lucide-react";
import * as React from "react";

import { Button } from "~/components/ui/button";
import type { TerminalSession } from "~/lib/terminal/sessions-model";
import { openKubeLogin } from "~/features/kube/loginDialogs";
import { kubeContextOf, useSessions } from "~/stores/sessions";
import { type DroppedFile, droppedFiles, takeDroppedEntries } from "~/lib/dropped-files";
import { printProblem } from "~/lib/terminal/xterm";
import { FileDropBar } from "./FileDropBar";
import { HostKeyPrompt } from "./HostKeyPrompt";
import { TerminalSurface } from "./TerminalSurface";

/**
 * One pane's contents: the terminal, plus whatever the session needs to say.
 *
 * Errors and exits are rendered *below* the terminal rather than replacing it.
 * An error after two hundred lines of output is usually explained by those
 * lines, and throwing them away to show a red box is the most common way a tool
 * makes a failure harder to understand than it needed to be.
 *
 * An SSH session also takes files: dropped onto the terminal, they are copied
 * to the machine over SFTP on the session's own connection.
 */
export function SessionPane({ session, shown }: { session: TerminalSession; shown: boolean }) {
  const retry = useSessions((state) => state.retry);
  const close = useSessions((state) => state.close);
  const answerPrompt = useSessions((state) => state.answerPrompt);
  const expiredContext =
    session.status === "errored" && session.error?.code === "KubeUnauthorized"
      ? kubeContextOf(session.id)
      : null;

  const acceptsFiles = session.kind === "ssh" && session.status === "ready";
  const [over, setOver] = React.useState(false);
  // A second drop can come while the first is still copying.
  const [drops, setDrops] = React.useState<
    ReadonlyArray<{ readonly id: string; readonly files: ReadonlyArray<DroppedFile> }>
  >([]);

  const dropHandlers: React.HTMLAttributes<HTMLDivElement> = {
    onDragOver: (event) => {
      if (!event.dataTransfer.types.includes("Files")) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = acceptsFiles ? "copy" : "none";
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
      if (!acceptsFiles) return;
      // Read during the event: the browser empties the list after it.
      const taken = takeDroppedEntries(event.dataTransfer);
      const names = taken.entries.map((entry) => entry.name).join(", ");
      droppedFiles(taken).then(
        (files) => {
          if (files.length > 0) {
            setDrops((before) => [...before, { id: crypto.randomUUID(), files }]);
          } else printProblem(session.id, `${names}: there are no files in it to upload`);
        },
        () => printProblem(session.id, `${names}: could not be read`),
      );
    },
  };

  return (
    <div {...dropHandlers} className="flex min-h-0 flex-1 flex-col">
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

      {drops.map(({ id, files }) => (
        <FileDropBar
          key={id}
          session={session}
          files={files}
          onDone={() => setDrops((before) => before.filter((drop) => drop.id !== id))}
        />
      ))}

      {session.status === "connecting" && session.statusMessage ? (
        <div className="shrink-0 border-b border-border/60 px-3 py-1 font-mono text-[11px] text-muted-foreground">
          {session.statusMessage}
        </div>
      ) : null}

      <div className="relative min-h-0 flex-1 p-1.5">
        <TerminalSurface sessionId={session.id} shown={shown} />
        {over ? (
          <div className="pointer-events-none absolute inset-1.5 flex items-center justify-center rounded-sm border-2 border-dashed border-primary/70 bg-background/60 text-[12px]">
            {acceptsFiles ? (
              <>
                <Upload className="mr-1.5 size-3.5" /> Copy to {session.title}
              </>
            ) : session.kind === "ssh" ? (
              "This session is not connected"
            ) : (
              "Files can be dropped onto SSH sessions only"
            )}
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
