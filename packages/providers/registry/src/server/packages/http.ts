/**
 * What the three package clients share: the saved sign in, reading JSON, and
 * following a redirect without carrying the token to another host.
 */
import type { PackageRegistry } from "@faws/contracts";
import type { DomainError } from "@faws/kit";

import { RegistryAuthError, RegistryRequestError } from "../errors.ts";
import { type Answer, type Call, header, messageIn, send } from "../http.ts";

/** Search answers and whole-package documents run to tens of megabytes. */
const MAX_ANSWER = 96 * 1024 * 1024;

export interface PackageLogin {
  readonly registry: Pick<
    PackageRegistry,
    "name" | "ecosystem" | "url" | "uploadUrl" | "username" | "holdsCratesIo"
  >;
  readonly token: string | null;
}

export class PackageHttp {
  readonly login: PackageLogin;
  readonly signal: AbortSignal | undefined;

  constructor(login: PackageLogin, signal: AbortSignal | undefined) {
    this.login = login;
    this.signal = signal;
  }

  /** The registry's address with a path below it, whatever slash it was saved with. */
  url(path: string, base: string = this.login.registry.url): URL {
    return new URL(path, base.endsWith("/") ? base : `${base}/`);
  }

  basic(user = this.login.registry.username): string | null {
    const { token } = this.login;
    if (!user || token === null) return null;
    return `Basic ${Buffer.from(`${user}:${token}`).toString("base64")}`;
  }

  async get(
    url: URL,
    authorization: string | null,
    headers: Record<string, string> = {},
    /** Return a redirect to another host instead of following it. */
    stay = false,
  ): Promise<Answer> {
    let current = url;
    for (let hop = 0; hop < 6; hop += 1) {
      const ours = current.origin === url.origin;
      const answer = await this.send(
        { method: "GET", url: current, headers, maxAnswer: MAX_ANSWER },
        ours ? authorization : null,
      );
      if (![301, 302, 303, 307, 308].includes(answer.status)) return answer;
      const next = header(answer, "location");
      if (!next) return answer;
      const target = new URL(next, current);
      if (stay && target.origin !== url.origin) return answer;
      if (current.protocol === "https:" && target.protocol !== "https:") {
        throw new RegistryRequestError(
          `${url.host} pointed at ${target.host} without encryption, which was refused.`,
          answer.status,
        );
      }
      current = target;
    }
    throw new RegistryRequestError(`${url.host} kept redirecting.`, 310);
  }

  send(call: Call, authorization: string | null): Promise<Answer> {
    return send(call, authorization ?? undefined, this.signal);
  }

  json<T>(answer: Answer): T {
    try {
      return JSON.parse(answer.body) as T;
    } catch {
      throw new RegistryRequestError(
        `${this.host} answered with something other than JSON. Check the registry's address.`,
        answer.status,
      );
    }
  }

  get host(): string {
    return new URL(this.login.registry.url).host;
  }

  refusal(answer: Answer, what: string): DomainError {
    const said = messageIn(answer.body) ?? plain(answer);
    if (answer.status === 401 || answer.status === 403) {
      return new RegistryAuthError(
        this.login.token === null
          ? `${this.host} needs a token for ${what}.${said ? ` It said: ${said}` : ""}`
          : `${this.host} refused ${what} with this token.${said ? ` It said: ${said}` : ""}`,
        answer.status === 401,
      );
    }
    return new RegistryRequestError(
      `${this.host} refused ${what} (${answer.status})${said ? `: ${said}` : "."}`,
      answer.status,
    );
  }
}

/** PyPI explains itself in the status line, and small servers in a line of text. */
function plain(answer: Answer): string | null {
  const type = header(answer, "content-type") ?? "";
  const body = answer.body.trim();
  if (/text\/plain/i.test(type) && body.length > 0 && body.length < 500) return body;
  return /^(?:unauthorized|forbidden|bad request|not found|conflict|internal server error)?$/i.test(
    answer.statusText,
  )
    ? null
    : answer.statusText;
}
