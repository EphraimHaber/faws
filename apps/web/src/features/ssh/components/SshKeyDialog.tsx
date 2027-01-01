import { parsePublicKey, type SshKey, sshKeyFormSchema } from "@faws/contracts";
import { useMutation, useQuery } from "@tanstack/react-query";

import { Dialog } from "~/components/Dialog";
import {
  Form,
  FormActions,
  FormError,
  SubmitButton,
  TextAreaField,
  TextField,
  useZodForm,
} from "~/components/form";
import { Button } from "~/components/ui/button";
import { keySummary, useSshKeys } from "~/features/ssh/keys";
import { trpc } from "~/lib/trpc";

/** Saves a public key, pasted or picked from ~/.ssh, and where its private half is. */
export function SshKeyDialog({
  editing,
  onSaved,
  onClose,
}: {
  editing: SshKey | null;
  onSaved?: (key: SshKey) => void;
  onClose: () => void;
}) {
  const saved = useSshKeys();
  const files = useQuery(trpc.exec.sshKeyFiles.queryOptions());
  const form = useZodForm(sshKeyFormSchema, {
    defaultValues: {
      name: editing?.name ?? "",
      publicKey: editing?.publicKey ?? "",
      identityFile: editing?.identityFile ?? "",
    },
  });
  const save = useMutation(
    trpc.exec.keys.save.mutationOptions({
      onSuccess: (key) => {
        onSaved?.(key);
        onClose();
      },
    }),
  );
  const blobs = new Set(saved.map((key) => parsePublicKey(key.publicKey)?.blob));
  const offered = (files.data ?? []).filter(
    (entry) => !blobs.has(parsePublicKey(entry.publicKey)?.blob),
  );

  return (
    <Dialog
      id="ssh-key"
      title={editing ? `Edit ${editing.name}` : "Add an SSH key"}
      onClose={onClose}
    >
      <Form
        form={form}
        onSubmit={(values) => save.mutate({ ...(editing ? { id: editing.id } : {}), ...values })}
      >
        {!editing && offered.length > 0 ? (
          <div className="flex flex-col gap-1.5">
            <p className="text-[12px] text-muted-foreground">Found in ~/.ssh:</p>
            <div className="flex flex-wrap gap-1.5">
              {offered.map((entry) => (
                <Button
                  key={entry.file}
                  type="button"
                  size="xs"
                  title={keySummary(entry.publicKey)}
                  onClick={() => {
                    const fill = { shouldDirty: true, shouldValidate: true };
                    const name =
                      entry.file
                        .split(/[\\/]/)
                        .at(-1)
                        ?.replace(/\.pub$/, "") ?? "";
                    if (!form.getValues("name")) form.setValue("name", name, fill);
                    form.setValue("publicKey", entry.publicKey, fill);
                    form.setValue("identityFile", entry.identityFile, fill);
                  }}
                >
                  {entry.file.split(/[\\/]/).at(-1)}
                </Button>
              ))}
            </div>
          </div>
        ) : null}
        <TextField name="name" label="Name" placeholder="Laptop" autoFocus />
        <TextAreaField
          name="publicKey"
          label="Public key"
          hint="One line, from the file ending in .pub."
          placeholder="ssh-ed25519 AAAA… you@laptop"
          rows={3}
        />
        <TextField
          name="identityFile"
          label="Private key file (optional)"
          hint="Its path on this machine, which is all that is saved. Leave empty if ssh-agent holds the key."
          placeholder="~/.ssh/id_ed25519"
          mono
        />
        <FormError error={save.error} />
        <FormActions>
          <Button type="button" variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <SubmitButton>{editing ? "Save" : "Add key"}</SubmitButton>
        </FormActions>
      </Form>
    </Dialog>
  );
}
