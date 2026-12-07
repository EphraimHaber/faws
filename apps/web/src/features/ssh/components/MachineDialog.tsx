import {
  parseJumpList,
  type SshMachine,
  sshMachineFormSchema,
  type SshMachineFormValues,
} from "@faws/contracts";
import { useMutation } from "@tanstack/react-query";

import {
  Form,
  FormActions,
  FormError,
  FormSection,
  NumberField,
  SubmitButton,
  TextAreaField,
  TextField,
  useZodForm,
} from "~/components/form";
import { Dialog } from "~/components/Dialog";
import { Button } from "~/components/ui/button";
import { trpc } from "~/lib/trpc";

/** What the dialog opens on: a saved machine to edit, or a draft to add (possibly prefilled). */
export type MachineDraft =
  | { readonly kind: "edit"; readonly machine: SshMachine }
  | { readonly kind: "new"; readonly prefill?: Partial<SshMachineFormValues> };

/**
 * Adding or editing an SSH machine.
 *
 * No key and no password: the machine authenticates with ssh-agent and the
 * keys ~/.ssh already holds, as `ssh` on the command line would.
 */
export function MachineDialog({ draft, onClose }: { draft: MachineDraft; onClose: () => void }) {
  const editing = draft.kind === "edit" ? draft.machine : null;
  const form = useZodForm(sshMachineFormSchema, {
    defaultValues: editing
      ? {
          name: editing.name,
          host: editing.host,
          user: editing.user,
          port: editing.port,
          jump: editing.jump.join(", "),
          notes: editing.notes,
        }
      : {
          name: "",
          host: "",
          user: "",
          port: 22,
          jump: "",
          notes: "",
          ...(draft.kind === "new" ? draft.prefill : {}),
        },
  });

  const save = useMutation(trpc.exec.machines.save.mutationOptions({ onSuccess: onClose }));

  return (
    <Dialog
      id="ssh-machine"
      title={editing ? `Edit ${editing.name}` : "Add an SSH machine"}
      onClose={onClose}
    >
      <Form
        form={form}
        onSubmit={(values) =>
          save.mutate({
            ...(editing ? { id: editing.id } : {}),
            name: values.name,
            host: values.host,
            user: values.user,
            port: values.port,
            jump: parseJumpList(values.jump),
            notes: values.notes,
          })
        }
      >
        <FormSection title="Machine">
          <TextField name="name" label="Name" placeholder="Build box" autoFocus />
          <TextField
            name="host"
            label="Host"
            hint="A hostname, an address, or a Host from your ~/.ssh/config."
            placeholder="build.lab.internal"
            mono
          />
          <div className="flex flex-wrap gap-3">
            <TextField
              name="user"
              label="User"
              hint="Blank lets ~/.ssh/config decide."
              placeholder="ubuntu"
              mono
              className="w-48"
            />
            <NumberField name="port" label="Port" min={1} max={65535} className="w-24" />
          </div>
          <TextField
            name="jump"
            label="Jump hosts"
            hint="Outermost first, as ProxyJump writes them: user@bastion:2222, inner. Blank uses ~/.ssh/config."
            placeholder="ops@bastion.example.com"
            mono
          />
        </FormSection>

        <FormSection title="Notes">
          <TextAreaField name="notes" label="Notes" hint="What it is for, who owns it." rows={3} />
        </FormSection>

        <p className="text-[11.5px] text-muted-foreground">
          Keys come from ssh-agent and ~/.ssh, as they do for ssh itself. Nothing secret is saved
          here.
        </p>

        <FormError error={save.error} />
        <FormActions>
          <Button type="button" variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <SubmitButton>{editing ? "Save" : "Add machine"}</SubmitButton>
        </FormActions>
      </Form>
    </Dialog>
  );
}
