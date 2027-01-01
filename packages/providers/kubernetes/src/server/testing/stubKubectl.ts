import * as fs from "node:fs/promises";
import * as path from "node:path";

/**
 * A kubectl that knows only what faws asks of it beyond lists: the kubeconfig
 * (which has to be written as JSON), and `--raw` requests and merge patches, sent to the fake server with
 * the login given.
 */
export async function writeStubKubectl(
  dir: string,
  login: { readonly url: string; readonly token: string; readonly ca: string },
): Promise<string> {
  const file = path.join(dir, "kubectl");
  await fs.writeFile(
    file,
    `#!${process.execPath}
const https = require("node:https");
const login = ${JSON.stringify(login)};
const words = process.argv.slice(2);
const value = (flag) => words.find((word) => word.startsWith(flag + "="))?.slice(flag.length + 1);
const after = (word) => words[words.indexOf(word) + 1];
const verb = ["get", "create", "replace", "patch"].find((word) => words.includes(word));
const methods = { get: "GET", create: "POST", replace: "PUT", patch: "PATCH" };

function send(path, body) {
  const request = https.request(new URL(path, login.url), {
    method: methods[verb],
    ca: login.ca,
    headers: { authorization: "Bearer " + login.token },
  }, (response) => {
    let text = "";
    response.on("data", (chunk) => (text += chunk));
    response.on("end", () => {
      if (response.statusCode < 400) return process.stdout.write(text);
      const { reason, message } = JSON.parse(text);
      process.stderr.write("Error from server (" + reason + "): " + message);
      process.exitCode = 1;
    });
  });
  request.end(body);
}

if (words.includes("view")) {
  process.stdout.write(require("node:fs").readFileSync(process.env.KUBECONFIG, "utf8"));
} else if (verb === "patch") {
  const [kind, name] = after("patch").split("/");
  const [plural, ...group] = kind.split(".");
  const namespace = value("--namespace") ?? after("--namespace");
  send("/apis/" + group.join(".") + "/v1/namespaces/" + namespace + "/" + plural + "/" + name, value("--patch"));
} else if (verb === "get") {
  send(after("--raw"));
} else {
  let body = "";
  process.stdin.on("data", (chunk) => (body += chunk));
  process.stdin.on("end", () => send(after("--raw"), body));
}
`,
    { mode: 0o755 },
  );
  return file;
}
