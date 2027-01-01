import { type KubeVirtualMachineInfo, kubeSshFormSchema } from "@faws/contracts";

import {
  Form,
  FormActions,
  SelectField,
  SubmitButton,
  TextField,
  useZodForm,
} from "~/components/form";
import { Dialog } from "~/components/Dialog";
import { Button } from "~/components/ui/button";
import { guestLoginOf } from "~/features/kube/components/VmKeysDialog";
import { useDefaultSshKey, useSshKeys } from "~/features/ssh/keys";

/**
 * Asks which guest login and key `virtctl ssh` should use before it connects.
 *
 * The login is a property of the image inside the machine, so at best it can be
 * read from the cloud-init data that made it. It is asked for, with the likely
 * one filled in, rather than guessed at silently - a wrong guess fails as an
 * authentication error that says nothing about the login.
 */
export function VmSshDialog({
  context,
  row,
  onConnect,
  onAddKey,
  onClose,
}: {
  context: string;
  row: KubeVirtualMachineInfo;
  onConnect: (user: string, identityFile: string | undefined) => void;
  onAddKey: () => void;
  onClose: () => void;
}) {
  const keys = useSshKeys();
  const defaultKey = useDefaultSshKey();
  const form = useZodForm(kubeSshFormSchema, {
    defaultValues: {
      context,
      namespace: row.namespace,
      vm: row.name,
      user: guestLoginOf(row),
      key: defaultKey?.id ?? "",
    },
  });

  return (
    <Dialog id="vm-ssh" title={`SSH into ${row.name}`} onClose={onClose}>
      <Form
        form={form}
        onSubmit={(values) => {
          const identityFile = keys.find((key) => key.id === values.key)?.identityFile;
          onConnect(values.user, identityFile || undefined);
          onClose();
        }}
      >
        <p className="truncate font-mono text-[11.5px] text-muted-foreground">
          {context} / {row.namespace} / {row.name}
        </p>

        <TextField
          name="user"
          label="Guest login"
          hint="The account inside the machine's image, not a Kubernetes user."
          mono
          autoFocus
        />

        {keys.length > 0 ? (
          <SelectField
            name="key"
            label="Key"
            options={[
              { value: "", label: "Whatever ssh-agent holds" },
              ...keys.map((key) => ({
                value: key.id,
                label: key.identityFile ? key.name : `${key.name} (from ssh-agent)`,
              })),
            ]}
          />
        ) : null}

        {row.sshKeys.length === 0 ? (
          <p className="text-[11.5px] text-warning">
            This machine was created without a key, so it may refuse yours.
          </p>
        ) : null}

        <FormActions>
          <Button type="button" variant="ghost" className="mr-auto" onClick={onAddKey}>
            Add a key to it…
          </Button>
          <Button type="button" variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <SubmitButton>Connect</SubmitButton>
        </FormActions>
      </Form>
    </Dialog>
  );
}
