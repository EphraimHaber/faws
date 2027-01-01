import { describe, expect, it } from "vitest";

import {
  applySshKeyOp,
  findPublicKeys,
  parsePublicKey,
  type SshKey,
  sshKeyListSchema,
  sshPublicKeySchema,
} from "./ssh-keys.ts";

const KEY =
  "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIG1tbW1tbW1tbW1tbW1tbW1tbW1tbW1tbW1tbW1tbW1t me@laptop";
const key = (id: string): SshKey => ({ id, name: id, publicKey: KEY, identityFile: "" });

describe("public keys", () => {
  it("reads a key and refuses what is not one", () => {
    expect(parsePublicKey(` ${KEY}\n`)).toMatchObject({
      type: "ssh-ed25519",
      comment: "me@laptop",
    });
    expect(parsePublicKey(KEY.replace("ssh-ed25519", "ssh-rsa"))).toBeNull();
    expect(parsePublicKey(`${KEY}\n${KEY}`)).toBeNull();
    expect(parsePublicKey("hello")).toBeNull();
  });

  it("says so when the private half was pasted", () => {
    const refused = sshPublicKeySchema.safeParse("-----BEGIN OPENSSH PRIVATE KEY-----\nabc");
    expect(refused.error?.issues[0]?.message).toContain("That is the private key");
  });

  it("finds keys inside cloud-init data", () => {
    expect(findPublicKeys(`user: fedora\nssh_authorized_keys:\n  - "${KEY}"\n  - ${KEY}`)).toEqual([
      KEY,
      KEY,
    ]);
  });
});

describe("the saved keys", () => {
  it("always have a default while there are any", () => {
    let ring = applySshKeyOp({ keys: [], defaultKey: "" }, { op: "save", key: key("a") });
    expect(ring.defaultKey).toBe("a");
    ring = applySshKeyOp(ring, { op: "save", key: key("b") });
    expect(ring.defaultKey).toBe("a");
    ring = applySshKeyOp(ring, { op: "default", id: "b" });
    expect(applySshKeyOp(ring, { op: "remove", id: "b" }).defaultKey).toBe("a");
    expect(
      applySshKeyOp(applySshKeyOp(ring, { op: "remove", id: "b" }), { op: "remove", id: "a" }),
    ).toEqual({ keys: [], defaultKey: "" });
  });

  it("lose only the entry that cannot be read", () => {
    expect(sshKeyListSchema.parse([key("a"), { id: "b" }])).toEqual([key("a")]);
  });
});
