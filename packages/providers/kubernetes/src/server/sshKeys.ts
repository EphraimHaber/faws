/**
 * Putting an SSH key on a KubeVirt machine that already exists.
 *
 * cloud-init reads its keys once, on a machine's first boot, so changing those
 * does nothing afterwards. What works later is the guest agent: KubeVirt
 * watches a secret named in the machine's `accessCredentials` and writes the
 * keys in it to a login's `authorized_keys`. Two things follow from how it does
 * that, and shape everything here:
 *
 * - The secret is mounted when the machine starts. One that already watches a
 *   secret follows changes to it while running; any other needs a restart.
 * - The file is replaced, not added to. So the keys the machine was given
 *   before are copied in with the new one, and when they cannot be read
 *   nothing is changed.
 */
import { createHash } from "node:crypto";

import {
  findPublicKeys,
  type KubeVmKeyOutcome,
  type KubeVmKeySource,
  parsePublicKey,
} from "@faws/contracts";
import { assertMutable } from "@faws/kit/guard";

import type {
  AccessCredential,
  VirtualMachine,
  VirtualMachineInstance,
  VirtualMachineInstanceSpec,
} from "./api/kubevirt.gen.ts";
import { KubeRequestError } from "./errors.ts";
import { type KubeRequest, kubeRequest } from "./request.ts";
import type { KubeScope, ListOf } from "./resources.ts";

interface Secret {
  readonly data?: Readonly<Record<string, string>>;
}

type Spec = VirtualMachineInstanceSpec | undefined;

/** The cloud-init sources of a machine: written in it, or in a secret. */
function cloudInit(spec: Spec): { readonly texts: string[]; readonly secrets: string[] } {
  const sources = (spec?.volumes ?? []).flatMap(
    (volume) => volume.cloudInitNoCloud ?? volume.cloudInitConfigDrive ?? [],
  );
  return {
    texts: sources.flatMap((source) => [
      ...(source.userData ? [source.userData] : []),
      ...(source.userDataBase64 ? [decode(source.userDataBase64)] : []),
    ]),
    secrets: sources.flatMap((source) => source.secretRef?.name ?? []),
  };
}

function decode(base64: string): string {
  return Buffer.from(base64, "base64").toString("utf8");
}

function secretOf(credential: AccessCredential): string | null {
  return credential.sshPublicKey?.source?.secret?.secretName ?? null;
}

function agentUsers(credential: AccessCredential): readonly string[] {
  return credential.sshPublicKey?.propagationMethod?.qemuGuestAgent?.users ?? [];
}

export function keySourcesOf(spec: Spec): KubeVmKeySource[] {
  const credentials = (spec?.accessCredentials ?? [])
    .filter((credential) => credential.sshPublicKey)
    .map<KubeVmKeySource>((credential) => ({
      secret: secretOf(credential),
      via: credential.sshPublicKey?.propagationMethod?.qemuGuestAgent ? "agent" : "firstBoot",
      users: agentUsers(credential),
    }));
  const inline = cloudInit(spec).texts.some((text) => findPublicKeys(text).length > 0);
  return inline ? [...credentials, { secret: null, via: "firstBoot", users: [] }] : credentials;
}

/** The `user:` cloud-init makes, or the first one under `users:`. */
export function loginOf(spec: Spec): string | null {
  for (const text of cloudInit(spec).texts) {
    const found =
      /^user:[ \t]*["']?([a-z_][a-z0-9_-]*)/m.exec(text) ??
      /^[ \t]*-[ \t]*name:[ \t]*["']?([a-z_][a-z0-9_-]*)/m.exec(text);
    if (found?.[1]) return found[1];
  }
  return null;
}

const hash = (text: string) => createHash("sha256").update(text).digest("hex").slice(0, 8);

/** Short enough that KubeVirt can name a volume after it. */
export function keySecretName(machine: string, user: string): string {
  const stem = machine.slice(0, 30).replace(/[^a-z0-9]+$/, "");
  return `${stem}-ssh-${hash(`${machine}/${user}`)}`;
}

/** The entries of a secret's `data`, each named after the key in it. */
function keyEntries(keys: readonly string[]): Record<string, string> {
  return Object.fromEntries(
    keys.map((key) => [
      `faws-${hash(parsePublicKey(key)?.blob ?? key)}`,
      Buffer.from(`${key}\n`).toString("base64"),
    ]),
  );
}

export async function addSshKey(
  scope: KubeScope,
  name: string,
  user: string,
  publicKey: string,
): Promise<{ outcome: KubeVmKeyOutcome }> {
  assertMutable("kubevirt:addSshKey");
  const key = publicKey.trim();
  const blob = parsePublicKey(key)?.blob;
  const namespaced = (api: string, rest: string) =>
    `${api}/namespaces/${encodeURIComponent(scope.namespace)}/${rest}`;
  const machines = namespaced("/apis/kubevirt.io/v1", "virtualmachines");
  const ask = async <T>(request: KubeRequest) => JSON.parse(await kubeRequest(scope, request)) as T;
  const readSecret = (secret: string) =>
    absent(ask<Secret>({ verb: "get", path: namespaced("/api/v1", `secrets/${secret}`) }));

  const list = (await ask<ListOf<VirtualMachine>>({ verb: "get", path: machines })).items ?? [];
  const machine = list.find((item) => item.metadata?.name === name);
  if (!machine) throw new KubeRequestError(`There is no virtual machine named ${name}.`);
  const instance = await absent(
    ask<VirtualMachineInstance>({
      verb: "get",
      path: namespaced("/apis/kubevirt.io/v1", `virtualmachineinstances/${name}`),
    }),
  );
  const spec = machine.spec?.template?.spec;
  const credentials = spec?.accessCredentials ?? [];

  /** When a key in this secret reaches the login. */
  const outcome = (secret: string): KubeVmKeyOutcome => {
    if (!instance) return "nextStart";
    const watched = (instance.spec?.accessCredentials ?? []).some(
      (credential) => secretOf(credential) === secret && agentUsers(credential).includes(user),
    );
    return watched ? "live" : "restart";
  };

  const followed = credentials.flatMap((credential) => {
    const secret = secretOf(credential);
    return secret && agentUsers(credential).includes(user)
      ? [{ secret, users: agentUsers(credential) }]
      : [];
  });
  for (const { secret } of followed) {
    const held = await readSecret(secret);
    if (keysIn(held).some((text) => parsePublicKey(text)?.blob === blob)) {
      const when = outcome(secret);
      return { outcome: when === "live" ? "present" : when };
    }
  }

  // A secret is only added to when this login on this machine is all it is
  // for: one shared with other machines would let the key into those as well.
  const shared = (secret: string) =>
    list.some(
      (other) =>
        other.metadata?.name !== name &&
        (other.spec?.template?.spec?.accessCredentials ?? []).some(
          (credential) => secretOf(credential) === secret,
        ),
    );
  const own = followed.find(({ secret, users }) => users.length === 1 && !shared(secret));
  if (own) {
    await ask({
      verb: "patch",
      resource: `secrets/${own.secret}`,
      body: { data: keyEntries([key]) },
    });
    return { outcome: outcome(own.secret) };
  }

  // The agent is about to own this login's authorized_keys, so what the
  // machine was first given goes in too.
  const initial = cloudInit(spec);
  const before = initial.texts.flatMap(findPublicKeys);
  for (const secret of new Set([
    ...credentials
      .filter((credential) => !agentUsers(credential).length)
      .flatMap((credential) => secretOf(credential) ?? []),
    ...initial.secrets,
  ])) {
    before.push(...keysIn(await readSecret(secret)));
  }

  const secret = keySecretName(name, user);
  const data = keyEntries([...before, key]);
  if (await readSecret(secret)) {
    await ask({ verb: "patch", resource: `secrets/${secret}`, body: { data } });
  } else {
    await ask({
      verb: "create",
      path: namespaced("/api/v1", "secrets"),
      body: {
        apiVersion: "v1",
        kind: "Secret",
        metadata: {
          name: secret,
          namespace: scope.namespace,
          labels: { "app.kubernetes.io/managed-by": "faws" },
          // Deleted with the machine.
          ownerReferences: [
            {
              apiVersion: "kubevirt.io/v1",
              kind: "VirtualMachine",
              name,
              uid: machine.metadata?.uid,
            },
          ],
        },
        type: "Opaque",
        data,
      },
    });
  }
  await ask({
    verb: "patch",
    resource: `virtualmachines.kubevirt.io/${name}`,
    body: {
      // A merge patch replaces the whole list, so it must be the list just read.
      metadata: { resourceVersion: machine.metadata?.resourceVersion },
      spec: {
        template: {
          spec: {
            accessCredentials: [
              ...credentials,
              {
                sshPublicKey: {
                  source: { secret: { secretName: secret } },
                  propagationMethod: { qemuGuestAgent: { users: [user] } },
                },
              },
            ],
          },
        },
      },
    },
  });
  return { outcome: outcome(secret) };
}

function keysIn(secret: Secret | null): string[] {
  return Object.values(secret?.data ?? {}).flatMap((value) => findPublicKeys(decode(value)));
}

/** Null for something that is not there; any other refusal stands. */
async function absent<T>(asked: Promise<T>): Promise<T | null> {
  try {
    return await asked;
  } catch (err) {
    if (err instanceof KubeRequestError && /not ?found/i.test(err.message)) return null;
    throw err;
  }
}
