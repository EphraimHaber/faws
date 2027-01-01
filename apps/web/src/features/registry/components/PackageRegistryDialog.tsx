import {
  PACKAGE_ECOSYSTEM_LABELS,
  PACKAGE_ECOSYSTEMS,
  type PackageEcosystem,
  type PackageRegistry,
  packageRegistryInputSchema,
  type PackageRegistryInput,
  type PackageRegistryProbe,
  PUBLIC_PACKAGE_REGISTRIES,
} from "@faws/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import * as React from "react";

import { Dialog } from "~/components/Dialog";
import {
  CheckboxField,
  Form,
  FormActions,
  FormSection,
  SelectField,
  SubmitButton,
  TextField,
  useZodForm,
} from "~/components/form";
import { Button } from "~/components/ui/button";
import { trpc } from "~/lib/trpc";

import { PlainHttpWarning, ProbeNote, RegistryError } from "./ProbeNote";

const ADDRESS_HINTS: Record<PackageEcosystem, string> = {
  npm: "The address you would give npm as --registry.",
  cargo:
    "The sparse index's address: what follows sparse+ in cargo's configuration. Git indexes are not supported.",
  pypi: "The simple index: the address you would give pip as --index-url, usually ending in /simple/.",
};

const TOKEN_HINTS: Record<PackageEcosystem, string> = {
  npm: "An access token that may publish. With a user name above, its password.",
  cargo: "Sent exactly as written. Some registries want Bearer in front of it.",
  pypi: "An API token. With a user name above, its password.",
};

/** Adding or editing an npm, Cargo or PyPI registry. */
export function PackageRegistryDialog({
  registry,
  onClose,
}: {
  registry: PackageRegistry | null;
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const [probe, setProbe] = React.useState<PackageRegistryProbe | null>(null);
  const withToken = useQuery(trpc.registry.packages.withToken.queryOptions());
  const hasToken = registry !== null && (withToken.data ?? []).includes(registry.id);
  const form = useZodForm(packageRegistryInputSchema, {
    defaultValues: {
      ...(registry ? { id: registry.id } : {}),
      name: registry?.name ?? "",
      ecosystem: registry?.ecosystem ?? "npm",
      url: registry?.url ?? "",
      uploadUrl: registry?.uploadUrl ?? "",
      username: registry?.username ?? "",
      holdsCratesIo: registry?.holdsCratesIo ?? false,
      token: "",
      clearToken: false,
    } satisfies PackageRegistryInput,
  });
  const ecosystem = form.watch("ecosystem");
  const plain = /^(?:sparse\+)?http:/i.test(form.watch("url").trim());

  const save = useMutation(
    trpc.registry.packages.save.mutationOptions({
      onSuccess: () => {
        void queryClient.invalidateQueries({ queryKey: trpc.registry.packages.pathKey() });
        onClose();
      },
    }),
  );
  const test = useMutation(trpc.registry.packages.test.mutationOptions({ onSuccess: setProbe }));

  return (
    <Dialog
      id="package-registry"
      title={registry ? `Edit ${registry.name}` : "Add a package registry"}
      onClose={onClose}
    >
      <Form form={form} onSubmit={(values) => save.mutate(values)}>
        <FormSection title="Registry">
          <div className="grid gap-3 sm:grid-cols-[1fr_9rem]">
            <TextField name="name" label="Name" placeholder="Nexus npm" autoFocus />
            <SelectField
              name="ecosystem"
              label="For"
              options={PACKAGE_ECOSYSTEMS.map((value) => ({
                value,
                label: PACKAGE_ECOSYSTEM_LABELS[value],
              }))}
            />
          </div>
          <TextField
            name="url"
            label="Address"
            placeholder={PUBLIC_PACKAGE_REGISTRIES[ecosystem]}
            hint={ADDRESS_HINTS[ecosystem]}
            mono
          />
          {plain ? <PlainHttpWarning /> : null}
          {ecosystem === "pypi" ? (
            <TextField
              name="uploadUrl"
              label="Upload address (optional)"
              hint="The address you would give twine. Left empty, it is the index without its /simple/."
              mono
            />
          ) : null}
          {ecosystem === "cargo" ? (
            <CheckboxField
              name="holdsCratesIo"
              label="crates.io dependencies are in this registry too"
              hint="For a mirror with no way out to crates.io: published crates then look for what they need here."
            />
          ) : null}
        </FormSection>

        <FormSection title="Sign in">
          <TextField
            name="username"
            label="User name (optional)"
            hint="Only for a registry that takes a user name and password rather than a token."
            mono
          />
          <TextField
            name="token"
            label="Token or password"
            hint={hasToken ? "One is stored. Leave this empty to keep it." : TOKEN_HINTS[ecosystem]}
            secret
            mono
          />
          {hasToken ? <CheckboxField name="clearToken" label="Forget the stored token" /> : null}
        </FormSection>

        {probe ? (
          <ProbeNote>
            Connected
            {probe.account
              ? `, signed in as ${probe.account}.`
              : probe.signedIn
                ? "."
                : ", without a token. Publishing usually needs one."}{" "}
            {probe.note}
          </ProbeNote>
        ) : null}
        <RegistryError error={save.error ?? test.error} />

        <FormActions>
          <Button type="button" variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button
            type="button"
            disabled={test.isPending}
            onClick={() =>
              void form.handleSubmit((values) => {
                setProbe(null);
                test.mutate(values);
              })()
            }
          >
            {test.isPending ? "Testing…" : "Test"}
          </Button>
          <SubmitButton pending={save.isPending}>Save</SubmitButton>
        </FormActions>
      </Form>
    </Dialog>
  );
}
