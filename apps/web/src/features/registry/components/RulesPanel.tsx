import {
  registryRulesInputSchema,
  type RegistryConnection,
  type RegistryRule,
} from "@faws/contracts";
import { useMutation } from "@tanstack/react-query";
import { ArrowRight, Plus, X } from "lucide-react";
import * as React from "react";

import { FormError } from "~/components/form";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { Panel, PanelHeader, PanelTitle } from "~/components/ui/panel";
import { trpc } from "~/lib/trpc";

/** Which images go under which organization or project, tried from the top. */
export function RulesPanel({
  registry,
  onClose,
}: {
  registry: RegistryConnection;
  onClose: () => void;
}) {
  const [rules, setRules] = React.useState<RegistryRule[]>(() =>
    registry.rules.length > 0 ? [...registry.rules] : [{ pattern: "", namespace: "" }],
  );
  const save = useMutation(trpc.registry.saveRules.mutationOptions({ onSuccess: onClose }));
  const filled = rules.filter((rule) => rule.pattern.trim() || rule.namespace.trim());
  const checked = registryRulesInputSchema.safeParse({ id: registry.id, rules: filled });
  const problem = (index: number, field: string) =>
    checked.success
      ? null
      : (checked.error.issues.find(
          (issue) => issue.path[1] === filled.indexOf(rules[index]!) && issue.path[2] === field,
        )?.message ?? null);
  const change = (index: number, patch: Partial<RegistryRule>) =>
    setRules((all) => all.map((rule, at) => (at === index ? { ...rule, ...patch } : rule)));

  return (
    <Panel className="shrink-0">
      <PanelHeader>
        <PanelTitle>Where images go on {registry.name}</PanelTitle>
      </PanelHeader>
      <div className="flex flex-col gap-2.5 p-3.5">
        <p className="max-w-3xl text-[12px] text-muted-foreground">
          The first pattern that fits an image&apos;s name, or the path of its file, decides where
          it goes. <code className="font-mono text-foreground">base/*</code> fits both the image{" "}
          <code className="font-mono text-foreground">registry.local/base/ubi9:1</code> and the file{" "}
          <code className="font-mono text-foreground">images/base/ubi9.tar</code>. The rest go under{" "}
          <code className="font-mono text-foreground">
            {registry.namespace || "their own name"}
          </code>
          .
        </p>
        {rules.map((rule, index) => {
          const wrong = problem(index, "pattern") ?? problem(index, "namespace");
          return (
            // The order is the meaning, and rows have nothing else to be told apart by.
            // eslint-disable-next-line react/no-array-index-key
            <div key={index} className="flex flex-col gap-1">
              <div className="flex max-w-3xl items-center gap-2">
                <Input
                  value={rule.pattern}
                  onChange={(event) => change(index, { pattern: event.target.value })}
                  placeholder="base/*"
                  aria-label={`Pattern ${index + 1}`}
                  className="font-mono"
                  spellCheck={false}
                />
                <ArrowRight
                  className="size-3.5 shrink-0 text-muted-foreground"
                  aria-label="goes to"
                />
                <span className="shrink-0 font-mono text-[12px] text-muted-foreground">
                  {registry.host}/
                </span>
                <Input
                  value={rule.namespace}
                  onChange={(event) => change(index, { namespace: event.target.value })}
                  placeholder="quayorg/base"
                  aria-label={`Destination ${index + 1}`}
                  className="font-mono"
                  spellCheck={false}
                />
                <Button
                  size="icon"
                  variant="ghost"
                  aria-label={`Remove rule ${index + 1}`}
                  onClick={() => setRules((all) => all.filter((_, at) => at !== index))}
                >
                  <X className="size-3" />
                </Button>
              </div>
              {wrong && rule.pattern && rule.namespace ? (
                <p className="text-[11.5px] text-danger">{wrong}</p>
              ) : null}
            </div>
          );
        })}
        <FormError error={save.error} />
        <div className="flex items-center gap-2">
          <Button onClick={() => setRules((all) => [...all, { pattern: "", namespace: "" }])}>
            <Plus className="size-3" /> Add a rule
          </Button>
          <Button
            variant="default"
            disabled={!checked.success || save.isPending}
            onClick={() => save.mutate({ id: registry.id, rules: filled })}
          >
            Save
          </Button>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
        </div>
      </div>
    </Panel>
  );
}
