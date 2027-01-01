import { kubeLabelSchema } from "@faws/contracts";
import { useQuery } from "@tanstack/react-query";
import { Boxes, Check, Ship, X } from "lucide-react";
import * as React from "react";

import {
  forgetNamespace,
  kubeNamespacesQuery,
  rememberNamespace,
  useKubeScope,
  useRememberedNamespaces,
} from "~/stores/scope";
import { trpc } from "~/lib/trpc";
import { cn } from "~/lib/utils";

/**
 * Which context and namespace the Kubernetes pages are reading.
 *
 * It sits in these pages' own header rather than in the title bar, following
 * the rule `ConnectionPicker` states: a scope that moves only some pages must
 * not sit where it appears to scope the whole app. Here there is a second
 * reason on top of that one - the title bar holds profile and region, so
 * anything put beside them reads as AWS, and a Kubernetes context is the one
 * thing in this app that is emphatically not.
 */
export function KubeScopePicker() {
  const { context, namespace, setContext, setNamespace } = useKubeScope();
  const [open, setOpen] = React.useState<"context" | "namespace" | null>(null);

  const contexts = useQuery({ ...trpc.kubernetes.contexts.queryOptions(), retry: false });
  if (contexts.isError || (contexts.isSuccess && contexts.data.length === 0)) return null;

  return (
    <div className="flex items-center gap-1.5">
      <Chip
        icon={Ship}
        label={context || "no context"}
        title="Which context these pages read"
        open={open === "context"}
        onToggle={() => setOpen((prev) => (prev === "context" ? null : "context"))}
      >
        {(contexts.data ?? []).map((entry) => (
          <Choice
            key={entry.name}
            label={entry.name}
            detail={entry.server ?? entry.clusterName}
            selected={entry.name === context}
            onSelect={() => {
              setContext(entry.name);
              setOpen(null);
            }}
          />
        ))}
      </Chip>

      <span aria-hidden className="text-muted-foreground/40">
        /
      </span>

      <Chip
        icon={Boxes}
        label={namespace}
        title="Which namespace these pages read"
        open={open === "namespace"}
        onToggle={() => setOpen((prev) => (prev === "namespace" ? null : "namespace"))}
      >
        <NamespaceChoices
          context={context}
          current={namespace}
          onSelect={(name) => {
            setNamespace(name);
            setOpen(null);
          }}
        />
      </Chip>
    </div>
  );
}

/**
 * The namespaces to choose from, and a box to type one into.
 *
 * Typing is not a convenience: a role that can do everything in one namespace
 * is often not allowed to list them, and then its name is something only the
 * person knows. A typed one is remembered for its context.
 */
function NamespaceChoices({
  context,
  current,
  onSelect,
}: {
  context: string;
  current: string;
  onSelect: (namespace: string) => void;
}) {
  const [typed, setTyped] = React.useState("");
  const namespaces = useQuery({ ...kubeNamespacesQuery(context), enabled: context.length > 0 });
  const remembered = useRememberedNamespaces(context);

  const listed = namespaces.data?.namespaces ?? [];
  const names = new Set(listed.map((entry) => entry.name));
  const extra = [...new Set([...remembered, current])].filter((name) => name && !names.has(name));
  const needle = typed.trim().toLowerCase();
  const fits = (name: string) => name.includes(needle);
  const isNew = needle !== "" && !names.has(needle) && !extra.includes(needle);
  const valid = kubeLabelSchema.safeParse(needle).success;

  const choose = () => {
    const first = listed.find((entry) => fits(entry.name))?.name ?? extra.find(fits);
    const exact = names.has(needle) || extra.includes(needle);
    if (exact) onSelect(needle);
    else if (first) onSelect(first);
    else if (valid) {
      rememberNamespace(context, needle);
      onSelect(needle);
    }
  };

  return (
    <div className="flex flex-col">
      <input
        value={typed}
        onChange={(event) => setTyped(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter") choose();
        }}
        placeholder="Find or type a namespace"
        aria-label="Find or type a namespace"
        spellCheck={false}
        autoComplete="off"
        // The list was just opened to choose from; typing is how that starts.
        autoFocus
        className="mb-1 h-7 shrink-0 rounded border border-border bg-card px-2 font-mono text-[11.5px] focus:border-primary/50 focus:outline-none"
      />
      {isNew && valid ? (
        <Choice
          label={`Use ${needle}`}
          detail="Kept in this list for the context"
          selected={false}
          onSelect={() => {
            rememberNamespace(context, needle);
            onSelect(needle);
          }}
        />
      ) : null}
      {listed
        .filter((entry) => fits(entry.name))
        .map((entry) => (
          <Choice
            key={entry.name}
            label={entry.name}
            detail={entry.phase ?? ""}
            selected={entry.name === current}
            onSelect={() => onSelect(entry.name)}
          />
        ))}
      {extra.filter(fits).map((name) => (
        <span key={name} className="flex items-center">
          <Choice
            label={name}
            detail={remembered.includes(name) ? "typed by hand" : "in view"}
            selected={name === current}
            onSelect={() => onSelect(name)}
          />
          {remembered.includes(name) ? (
            <button
              type="button"
              aria-label={`Forget ${name}`}
              title="Take it out of this list"
              onClick={() => forgetNamespace(context, name)}
              className="grid size-6 shrink-0 cursor-pointer place-items-center rounded text-muted-foreground hover:bg-accent hover:text-foreground"
            >
              <X className="size-3" />
            </button>
          ) : null}
        </span>
      ))}
      <p className="px-2 py-1.5 text-[11px] text-muted-foreground">
        {namespaces.isPending
          ? "Looking…"
          : namespaces.isError
            ? namespaces.error.message
            : namespaces.data.source === "kubeconfig"
              ? "This login may not list namespaces, so type the one you work in."
              : namespaces.data.source === "projects"
                ? "The projects this login belongs to."
                : `${listed.length} namespace${listed.length === 1 ? "" : "s"}`}
      </p>
    </div>
  );
}

function Chip({
  icon: Icon,
  label,
  title,
  open,
  onToggle,
  children,
}: {
  icon: typeof Ship;
  label: string;
  title: string;
  open: boolean;
  onToggle: () => void;
  children: React.ReactNode;
}) {
  return (
    <div className="relative">
      <button
        type="button"
        onClick={onToggle}
        title={title}
        className="flex h-7 cursor-pointer items-center gap-1.5 rounded-md border border-border px-2 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
      >
        <Icon className="size-3.5 opacity-70" strokeWidth={1.8} />
        <span className="max-w-40 truncate text-[11.5px] text-foreground">{label}</span>
      </button>

      {open ? (
        <>
          <button
            type="button"
            aria-label="Close list"
            className="fixed inset-0 z-40 cursor-default"
            onClick={onToggle}
          />
          <div className="absolute top-8 left-0 z-50 max-h-80 w-72 overflow-auto rounded-lg border border-border bg-popover p-1 shadow-xl">
            {children}
          </div>
        </>
      ) : null}
    </div>
  );
}

function Choice({
  label,
  detail,
  selected,
  onSelect,
}: {
  label: string;
  detail: string;
  selected: boolean;
  onSelect: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onSelect}
      className="flex w-full min-w-0 cursor-pointer items-center gap-2 rounded px-2 py-1.5 text-left transition-colors hover:bg-accent"
    >
      <Check className={cn("size-3 shrink-0", selected ? "text-primary" : "opacity-0")} />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[12px]">{label}</span>
        <span className="block truncate font-mono text-[10.5px] text-muted-foreground">
          {detail}
        </span>
      </span>
    </button>
  );
}
