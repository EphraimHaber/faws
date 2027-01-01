import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { expect, it } from "vitest";

import { listSshKeyFiles } from "./keyFiles.ts";

const KEY =
  "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIG1tbW1tbW1tbW1tbW1tbW1tbW1tbW1tbW1tbW1tbW1t me@laptop";

it("offers the public keys in a folder, with the private one where there is one", async () => {
  const dir = mkdtempSync(join(tmpdir(), "faws-keys-"));
  const write = (name: string, text: string) => writeFileSync(join(dir, name), text);
  write("id_ed25519", "private");
  write("id_ed25519.pub", `${KEY}\n`);
  write("yubikey.pub", KEY);
  write("broken.pub", "hello");
  write("config", "Host *");
  expect(await listSshKeyFiles(dir)).toEqual([
    { file: join(dir, "id_ed25519.pub"), publicKey: KEY, identityFile: join(dir, "id_ed25519") },
    { file: join(dir, "yubikey.pub"), publicKey: KEY, identityFile: "" },
  ]);
  expect(await listSshKeyFiles(join(dir, "missing"))).toEqual([]);
});
