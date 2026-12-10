import {
  parsePostgresUrl,
  postgresConnectionInputSchema,
  type PostgresConnection,
  type PostgresConnectionInput,
  type PostgresProbe,
} from "@faws/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CircleCheck, CircleX, ShieldAlert } from "lucide-react";
import * as React from "react";

import {
  CheckboxField,
  Form,
  FormActions,
  FormError,
  FormSection,
  SelectField,
  SubmitButton,
  TextField,
  useZodForm,
} from "~/components/form";
import { Dialog } from "~/components/Dialog";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { trpc } from "~/lib/trpc";

function defaultsFor(connection: PostgresConnection | null): PostgresConnectionInput {
  if (!connection) {
    return {
      name: "",
      host: "",
      port: 5432,
      database: "postgres",
      user: "postgres",
      password: "",
      clearPassword: false,
      sslMode: "verify-full",
    };
  }
  return {
    id: connection.id,
    name: connection.name,
    host: connection.host,
    port: connection.port,
    database: connection.database,
    user: connection.user,
    password: "",
    clearPassword: false,
    sslMode: connection.sslMode,
  };
}

/** adding or editing a saved database. the stored password is never shown, only whether one exists. */
export function ConnectionDialog({
  connection,
  onClose,
}: {
  connection: PostgresConnection | null;
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const [probe, setProbe] = React.useState<PostgresProbe | null>(null);
  const [pasted, setPasted] = React.useState("");
  const credentials = useQuery(trpc.postgres.credentials.queryOptions());
  const hasPassword =
    connection !== null &&
    (credentials.data ?? []).some((entry) => entry.id === connection.id && entry.hasPassword);

  const form = useZodForm(postgresConnectionInputSchema, {
    defaultValues: defaultsFor(connection),
  });
  const sslMode = form.watch("sslMode");

  const save = useMutation(
    trpc.postgres.save.mutationOptions({
      onSuccess: () => {
        void queryClient.invalidateQueries();
        onClose();
      },
    }),
  );
  const test = useMutation(
    trpc.postgres.test.mutationOptions({ onSuccess: (result) => setProbe(result) }),
  );

  const runTest = () =>
    void form.handleSubmit((values) => {
      setProbe(null);
      test.mutate(values);
    })();

  const applyUrl = (text: string) => {
    setPasted(text);
    const parsed = parsePostgresUrl(text);
    if (!parsed) return;
    for (const [key, value] of Object.entries(parsed)) {
      form.setValue(key as keyof PostgresConnectionInput, value as never, { shouldDirty: true });
    }
    if (!form.getValues("name") && parsed.database) {
      form.setValue("name", `${parsed.database} on ${parsed.host ?? "localhost"}`, {
        shouldDirty: true,
      });
    }
  };

  return (
    <Dialog
      id="postgres-connection"
      title={connection ? `Edit ${connection.name}` : "Add a PostgreSQL database"}
      onClose={onClose}
    >
      <Form form={form} onSubmit={(values) => save.mutate(values)}>
        {connection ? null : (
          <label className="mb-3 flex flex-col gap-1 text-[12px]">
            <span className="text-muted-foreground">Connection string (optional)</span>
            <Input
              value={pasted}
              onChange={(event) => applyUrl(event.target.value)}
              placeholder="postgres://user:password@host:5432/database?sslmode=require"
              className="font-mono"
              spellCheck={false}
              autoComplete="off"
            />
          </label>
        )}

        <FormSection title="Server">
          <TextField name="name" label="Name" placeholder="orders (staging)" autoFocus />
          <div className="grid gap-3 sm:grid-cols-[1fr_7rem]">
            <TextField name="host" label="Host" placeholder="db.internal" mono />
            <TextField name="port" label="Port" mono />
          </div>
          <TextField name="database" label="Database" mono />
        </FormSection>

        <FormSection title="Sign in">
          <TextField name="user" label="User" mono />
          <TextField
            name="password"
            label="Password"
            hint={
              hasPassword
                ? "One is stored. Leave this empty to keep it."
                : "Kept outside the settings file and never sent back to this window."
            }
            secret
            mono
          />
          {hasPassword ? (
            <CheckboxField name="clearPassword" label="Forget the stored password" />
          ) : null}
        </FormSection>

        <FormSection title="TLS">
          <SelectField
            name="sslMode"
            label="Encryption"
            options={[
              { value: "verify-full", label: "Verify the certificate and host name" },
              { value: "require", label: "Encrypt without checking the certificate" },
              { value: "disable", label: "No encryption" },
            ]}
          />
          {sslMode === "verify-full" ? null : (
            <p className="flex items-start gap-2 rounded-md border border-warning/35 bg-warning/8 px-2.5 py-2 text-[11.5px] text-foreground">
              <ShieldAlert className="mt-px size-3.5 shrink-0 text-warning" strokeWidth={1.7} />
              {sslMode === "require"
                ? "Traffic is encrypted, but anything between you and the server could present its own certificate. Add the server's CA under Settings > Trust to verify instead."
                : "The password and every row travel in plain text. Use this only on a network you control, such as localhost."}
            </p>
          )}
        </FormSection>

        {probe ? <ProbeResult probe={probe} /> : null}
        <FormError error={save.error ?? test.error} />

        <FormActions>
          <Button type="button" variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button type="button" variant="outline" onClick={runTest} disabled={test.isPending}>
            {test.isPending ? "Testing…" : "Test"}
          </Button>
          <SubmitButton pending={save.isPending}>Save</SubmitButton>
        </FormActions>
      </Form>
    </Dialog>
  );
}

function ProbeResult({ probe }: { probe: PostgresProbe }) {
  return probe.ok ? (
    <p className="mb-3 flex items-start gap-2 rounded-md border border-success/35 bg-success/8 px-2.5 py-2 text-[11.5px]">
      <CircleCheck className="mt-px size-3.5 shrink-0 text-success" strokeWidth={1.7} />
      <span className="font-mono">{probe.version}</span>
    </p>
  ) : (
    <p className="mb-3 flex items-start gap-2 rounded-md border border-danger/35 bg-danger/8 px-2.5 py-2 text-[11.5px]">
      <CircleX className="mt-px size-3.5 shrink-0 text-danger" strokeWidth={1.7} />
      <span>
        {probe.error}
        {probe.code ? (
          <span className="ml-1 font-mono text-muted-foreground">({probe.code})</span>
        ) : null}
      </span>
    </p>
  );
}
