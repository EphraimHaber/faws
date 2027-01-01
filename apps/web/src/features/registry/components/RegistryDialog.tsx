import {
  registryConnectionInputSchema,
  type RegistryConnection,
  type RegistryConnectionInput,
  type RegistryProbe,
} from "@faws/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import * as React from "react";

import { Dialog } from "~/components/Dialog";
import {
  CheckboxField,
  Form,
  FormActions,
  FormSection,
  SubmitButton,
  TextField,
  useZodForm,
} from "~/components/form";
import { Button } from "~/components/ui/button";
import { trpc } from "~/lib/trpc";

import { PlainHttpWarning, ProbeNote, RegistryError } from "./ProbeNote";

function defaultsFor(connection: RegistryConnection | null): RegistryConnectionInput {
  return {
    ...(connection ? { id: connection.id } : {}),
    name: connection?.name ?? "",
    host: connection?.host ?? "",
    namespace: connection?.namespace ?? "",
    username: connection?.username ?? "",
    plainHttp: connection?.plainHttp ?? false,
    password: "",
    clearPassword: false,
    apiToken: "",
    clearApiToken: false,
  };
}

/** Adding or editing a container registry. A stored password is never shown, only that there is one. */
export function RegistryDialog({
  connection,
  onClose,
}: {
  connection: RegistryConnection | null;
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const [probe, setProbe] = React.useState<RegistryProbe | null>(null);
  const credentials = useQuery(trpc.registry.credentials.queryOptions());
  const stored = credentials.data?.find((entry) => entry.id === connection?.id);
  const form = useZodForm(registryConnectionInputSchema, {
    defaultValues: defaultsFor(connection),
  });
  const plainHttp = form.watch("plainHttp");

  const save = useMutation(
    trpc.registry.save.mutationOptions({
      onSuccess: () => {
        void queryClient.invalidateQueries({ queryKey: trpc.registry.pathKey() });
        onClose();
      },
    }),
  );
  const test = useMutation(trpc.registry.test.mutationOptions({ onSuccess: setProbe }));

  return (
    <Dialog
      id="container-registry"
      title={connection ? `Edit ${connection.name}` : "Add a container registry"}
      onClose={onClose}
    >
      <Form form={form} onSubmit={(values) => save.mutate(values)}>
        <FormSection title="Registry">
          <TextField name="name" label="Name" placeholder="Quay (production)" autoFocus />
          <TextField
            name="host"
            label="Host"
            placeholder="quay.example.com"
            hint="quay.io, your own Quay, docker.io, or any other registry; add :port if it has one."
            mono
          />
          <TextField
            name="namespace"
            label="Organization (optional)"
            placeholder="quayorg"
            hint="Put in front of an image's name when nothing else says where it goes."
            mono
          />
          <CheckboxField name="plainHttp" label="Connect without encryption (http)" />
          {plainHttp ? <PlainHttpWarning /> : null}
        </FormSection>

        <FormSection title="Sign in">
          <TextField
            name="username"
            label="User name"
            placeholder="quayorg+robot"
            hint="A Quay robot account is written organization+name. Leave empty for a registry open to all."
            mono
          />
          <TextField
            name="password"
            label="Password or token"
            hint={
              stored?.hasPassword
                ? "One is stored. Leave this empty to keep it."
                : "Kept outside the settings file and never sent back to this window."
            }
            secret
            mono
          />
          {stored?.hasPassword ? (
            <CheckboxField name="clearPassword" label="Forget the stored password" />
          ) : null}
          <TextField
            name="apiToken"
            label="Quay API token (optional)"
            hint={
              stored?.hasApiToken
                ? "One is stored. Leave this empty to keep it."
                : "Only for Quay: an organization's OAuth application makes one. It adds private repositories' dates, sizes and descriptions."
            }
            secret
            mono
          />
          {stored?.hasApiToken ? (
            <CheckboxField name="clearApiToken" label="Forget the stored API token" />
          ) : null}
        </FormSection>

        {probe ? (
          <ProbeNote>
            {probe.quay ? "Connected to Quay" : "Connected"}
            {probe.signedIn ? " and signed in." : ", without signing in."}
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
