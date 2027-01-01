/**
 * The registry side: the OCI Distribution API over HTTP, which every registry
 * speaks. This is the whole of what `docker push` does on the network.
 */
import { Readable } from "node:stream";

import type { RegistryConnection } from "@faws/contracts";
import type { DomainError } from "@faws/kit";

import { RegistryAuthError, RegistryRequestError } from "./errors.ts";
import { type Answer, type Call, header, messageIn, send } from "./http.ts";
import { MANIFEST_TYPES, sha256, tap, type ImageManifest, type ReadyBlob } from "./image.ts";
import { readSlice } from "./tar.ts";

/** Silence allowed while bytes are sent, and while a registry stores a large layer. */
const TRANSFER_TIMEOUT_MS = 5 * 60_000;
const ATTEMPTS = 3;

export interface RegistryLogin {
  readonly connection: Pick<RegistryConnection, "host" | "plainHttp" | "username">;
  readonly password: string | null;
  /** An OAuth token for Quay's own API, which does not take the password. */
  readonly apiToken?: string | null;
}

/** Remembered for as long as the app runs; a host does not turn into Quay. */
const quayHosts = new Map<string, boolean>();

/** Docker Hub is named by one host and served by another. */
export function apiHost(host: string): string {
  return /^(www\.|index\.)?docker\.io$/i.test(host) ? "registry-1.docker.io" : host;
}

export class RegistryClient {
  private readonly login: RegistryLogin;
  private readonly signal: AbortSignal | undefined;
  private readonly base: URL;
  private readonly scope: string | null;
  /** How the registry asked for a token, for when the one in hand expires. */
  private challenge: string | null = null;
  private authorization: { value: string; expiresAt: number } | null = null;

  /**
   * `access` is what the sign in is asked to be good for. Null takes whatever
   * scope the registry names when it asks, which is none for its front door.
   */
  constructor(
    login: RegistryLogin,
    access: { repository: string; actions: "pull" | "pull,push" } | null,
    signal?: AbortSignal,
  ) {
    this.login = login;
    this.signal = signal;
    this.base = new URL(
      `${login.connection.plainHttp ? "http" : "https"}://${apiHost(login.connection.host)}`,
    );
    this.scope = access === null ? null : `repository:${access.repository}:${access.actions}`;
  }

  /** Signs in and asks the registry's front door; resolves once it lets us in. */
  async ping(): Promise<{ signedIn: boolean; quay: boolean }> {
    const signedIn = this.basic() !== null;
    try {
      const answer = await this.call({ method: "GET", url: new URL("/v2/", this.base) });
      if (answer.status !== 200) throw this.refusal(answer, "a connection");
    } catch (err) {
      // With no account to try, being asked for one is the registry answering.
      if (signedIn || !(err instanceof RegistryAuthError)) throw err;
    }
    return { signedIn, quay: await this.isQuay() };
  }

  /** Whether Quay serves this host, quay.io or your own: only Quay signs in at `/v2/auth`. */
  async isQuay(): Promise<boolean> {
    const known = quayHosts.get(this.base.origin);
    if (known !== undefined) return known;
    const answer = await this.send({ method: "GET", url: new URL("/v2/", this.base) }, undefined);
    const quay = /realm="[^"]*\/v2\/auth"/i.test(header(answer, "www-authenticate") ?? "");
    quayHosts.set(this.base.origin, quay);
    return quay;
  }

  /** One read of Quay's own API, as JSON. Without a token it answers for public repositories. */
  async quayApi<T>(path: string): Promise<T> {
    const { apiToken } = this.login;
    const answer = await this.send(
      { method: "GET", url: new URL(`/api/v1/${path}`, this.base) },
      apiToken ? `Bearer ${apiToken}` : undefined,
    );
    if (answer.status === 401 || answer.status === 403) {
      throw new RegistryAuthError(
        apiToken
          ? `${this.name} did not accept the API token for this. It said: ${messageIn(answer.body) ?? "nothing"}`
          : `${this.name} needs an API token for this.`,
      );
    }
    if (answer.status !== 200) throw this.refusal(answer, "a request to its API");
    return this.parsed<T>(answer);
  }

  /** One page of a registry list, and where the next one is. */
  async page<T>(path: string): Promise<{ body: T; next: string | null }> {
    const url = new URL(path, this.base);
    const answer = await this.call({ method: "GET", url });
    if (answer.status !== 200) throw this.refusal(answer, "a list");
    const link = /<([^>]+)>\s*;\s*rel="?next"?/i.exec(header(answer, "link") ?? "")?.[1];
    const next = link ? new URL(link, url) : null;
    return {
      body: this.parsed<T>(answer),
      // Only ever the path: a list never continues on another host.
      next: next ? next.pathname + next.search : null,
    };
  }

  async manifest(
    repository: string,
    reference: string,
  ): Promise<{ body: Buffer; mediaType: string; digest: string }> {
    const answer = await this.call({
      method: "GET",
      url: new URL(`/v2/${repository}/manifests/${reference}`, this.base),
      headers: { accept: MANIFEST_TYPES.join(", ") },
    });
    if (answer.status !== 200) throw this.refusal(answer, `reading ${repository}:${reference}`);
    const body = Buffer.from(answer.body, "utf8");
    return {
      body,
      mediaType: (header(answer, "content-type") ?? "").split(";")[0]?.trim() ?? "",
      digest: reference.includes(":") ? reference : sha256(body),
    };
  }

  /** A small blob, such as an image's config, from wherever the registry keeps it. */
  async blob(repository: string, digest: string): Promise<string> {
    let url = new URL(`/v2/${repository}/blobs/${digest}`, this.base);
    for (let hop = 0; hop < 5; hop += 1) {
      const answer = await this.call({ method: "GET", url });
      if (answer.status === 200) return answer.body;
      if (answer.status < 300 || answer.status >= 400)
        throw this.refusal(answer, "an image config");
      url = this.location(answer, url);
    }
    throw new RegistryRequestError(`${this.name} kept redirecting an image config.`, 310);
  }

  private parsed<T>(answer: Answer): T {
    try {
      return JSON.parse(answer.body) as T;
    } catch {
      throw new RegistryRequestError(`${this.name} answered with something other than JSON.`, 200);
    }
  }

  /** The digest a tag names now; null when there is no such tag, "" when it will not say. */
  async tagDigest(repository: string, tag: string): Promise<string | null> {
    const answer = await this.call({
      method: "HEAD",
      url: new URL(`/v2/${repository}/manifests/${tag}`, this.base),
      headers: { accept: MANIFEST_TYPES.join(", ") },
    });
    if (answer.status === 404) return null;
    if (answer.status !== 200) throw this.refusal(answer, `reading ${repository}:${tag}`);
    return header(answer, "docker-content-digest") ?? "";
  }

  /** Sends one blob unless the registry has it; says whether it did already. */
  async pushBlob(
    repository: string,
    blob: ReadyBlob,
    onSent: (bytes: number) => void,
  ): Promise<{ existed: boolean }> {
    for (let attempt = 1; ; attempt += 1) {
      try {
        onSent(0);
        return await this.tryBlob(repository, blob, onSent);
      } catch (err) {
        const status = err instanceof RegistryRequestError ? err.httpStatus : 0;
        const passing = status === null || status === 429 || status >= 500;
        if (!passing || attempt >= ATTEMPTS || this.signal?.aborted) throw err;
        await pause(1000 * 2 ** (attempt - 1), this.signal);
      }
    }
  }

  private async tryBlob(
    repository: string,
    blob: ReadyBlob,
    onSent: (bytes: number) => void,
  ): Promise<{ existed: boolean }> {
    const head = await this.call({
      method: "HEAD",
      url: new URL(`/v2/${repository}/blobs/${blob.digest}`, this.base),
    });
    // Some registries redirect a HEAD to where the blob is stored.
    if (head.status === 200 || head.status === 307 || head.status === 302) return { existed: true };
    if (head.status !== 404) throw this.refusal(head, `pushing to ${repository}`);

    const opened = await this.call({
      method: "POST",
      url: new URL(`/v2/${repository}/blobs/uploads/`, this.base),
      headers: { "content-length": "0" },
    });
    if (opened.status !== 202) throw this.refusal(opened, `pushing to ${repository}`);

    // One PATCH with everything and an empty PUT to close, as Docker does it:
    // the sequence every registry is tested against.
    const patched = await this.call({
      method: "PATCH",
      url: this.location(opened),
      headers: { "content-type": "application/octet-stream" },
      timeout: TRANSFER_TIMEOUT_MS,
      body: {
        size: blob.slice.size,
        open: () => {
          let sent = 0;
          const counter = tap((chunk) => onSent((sent += chunk.length)));
          const source = readSlice(blob.slice);
          source.on("error", (err) => counter.destroy(err));
          counter.on("close", () => source.destroy());
          return source.pipe(counter);
        },
      },
    });
    if (patched.status !== 202 && patched.status !== 204) {
      throw this.refusal(patched, `a layer for ${repository}`);
    }

    const close = this.location(patched);
    close.searchParams.set("digest", blob.digest);
    const closed = await this.call({
      method: "PUT",
      url: close,
      headers: { "content-length": "0" },
      timeout: TRANSFER_TIMEOUT_MS,
    });
    if (closed.status !== 201 && closed.status !== 204) {
      throw this.refusal(closed, `a layer for ${repository}`);
    }
    return { existed: false };
  }

  async putManifest(repository: string, reference: string, manifest: ImageManifest): Promise<void> {
    const answer = await this.call({
      method: "PUT",
      url: new URL(`/v2/${repository}/manifests/${reference}`, this.base),
      headers: { "content-type": manifest.mediaType },
      timeout: TRANSFER_TIMEOUT_MS,
      body: { size: manifest.body.length, open: () => Readable.from([manifest.body]) },
    });
    if (answer.status !== 201 && answer.status !== 200) {
      throw this.refusal(answer, `the manifest for ${repository}:${reference}`);
    }
  }

  /** Where an upload continues. Relative, or absolute and sometimes on another host. */
  private location(answer: Answer, from: URL = this.base): URL {
    const value = header(answer, "location");
    if (!value) {
      throw new RegistryRequestError(`${this.name} did not say where to continue.`, answer.status);
    }
    const url = new URL(value, from);
    // A registry behind a TLS proxy may believe it is plain http. Following
    // that would send the sign in and the image unencrypted.
    if (this.base.protocol === "https:" && url.protocol === "http:") {
      if (url.hostname !== this.base.hostname) {
        throw new RegistryRequestError(
          `${this.name} pointed at ${url.host} without encryption, which was refused.`,
          answer.status,
        );
      }
      return new URL(url.pathname + url.search, this.base);
    }
    return url;
  }

  private get name(): string {
    return this.login.connection.host;
  }

  private async call(call: Call): Promise<Answer> {
    // The sign in is the registry's; an upload sent elsewhere is signed by its URL.
    const ours = call.url.host === this.base.host;
    const current = this.authorization;
    if (ours && current && current.expiresAt < Date.now()) await this.signInAgain();
    const first = await this.send(call, ours ? this.authorization?.value : undefined);
    if (first.status !== 401 || !ours) return first;

    const signedIn = await this.answerChallenge(first);
    return signedIn ? this.send(call, this.authorization?.value) : first;
  }

  private async signInAgain(): Promise<void> {
    this.authorization = null;
    if (this.challenge) await this.bearer(this.challenge);
  }

  private async answerChallenge(answer: Answer): Promise<boolean> {
    const challenge = header(answer, "www-authenticate") ?? "";
    if (/\bbearer\b/i.test(challenge)) {
      this.challenge = challenge;
      await this.bearer(challenge);
      return true;
    }
    const basic = this.basic();
    // Already sent and refused, or nothing to send.
    if (basic === null || this.authorization?.value === basic) return false;
    this.authorization = { value: basic, expiresAt: Infinity };
    return true;
  }

  private basic(): string | null {
    const { username } = this.login.connection;
    if (!username || this.login.password === null) return null;
    return `Basic ${Buffer.from(`${username}:${this.login.password}`).toString("base64")}`;
  }

  /** Trades the user name and password for a short-lived token, as the registry asks. */
  private async bearer(challenge: string): Promise<void> {
    const fields = new Map(
      [...challenge.matchAll(/(\w+)="([^"]*)"/g)].map((match) => [match[1] ?? "", match[2] ?? ""]),
    );
    const unusable = () =>
      new RegistryRequestError(`${this.name} asked for a sign in faws does not understand.`, 401);
    let url: URL;
    try {
      url = new URL(fields.get("realm") ?? "");
    } catch {
      throw unusable();
    }
    if (
      url.protocol !== "https:" &&
      !(url.protocol === "http:" && this.base.protocol === "http:")
    ) {
      throw unusable();
    }
    const service = fields.get("service");
    if (service) url.searchParams.set("service", service);
    const scope = this.scope ?? fields.get("scope");
    if (scope) url.searchParams.set("scope", scope);
    const basic = this.basic();
    if (basic) url.searchParams.set("account", this.login.connection.username);

    const answer = await this.send({ method: "GET", url }, basic ?? undefined);
    if (answer.status !== 200) {
      if (answer.status === 401 || answer.status === 403) throw this.signInRefused(answer);
      throw this.refusal(answer, "a sign in");
    }
    let token: { token?: unknown; access_token?: unknown; expires_in?: unknown };
    try {
      token = JSON.parse(answer.body) as typeof token;
    } catch {
      throw unusable();
    }
    const value = token.token ?? token.access_token;
    if (typeof value !== "string" || value === "") throw unusable();
    // A minute is what the protocol says when a registry does not.
    const seconds = typeof token.expires_in === "number" ? token.expires_in : 60;
    this.authorization = {
      value: `Bearer ${value}`,
      expiresAt: Date.now() + Math.max(5, seconds * 0.8) * 1000,
    };
  }

  private signInRefused(answer: Answer): RegistryAuthError {
    const said = messageIn(answer.body);
    return new RegistryAuthError(
      (this.basic() === null
        ? `${this.name} needs a user name and password.`
        : `${this.name} did not accept the user name and password.`) +
        (said ? ` It said: ${said}` : ""),
    );
  }

  private refusal(answer: Answer, what: string): DomainError {
    const said = messageIn(answer.body);
    if (answer.status === 401 || answer.status === 403) {
      if (this.scope === null || this.basic() === null) return this.signInRefused(answer);
      return new RegistryAuthError(
        `${this.name} refused ${what}. Check that the account has access and that the organization or project exists.${said ? ` It said: ${said}` : ""}`,
      );
    }
    return new RegistryRequestError(
      `${this.name} refused ${what} (${answer.status})${said ? `: ${said}` : "."}`,
      answer.status,
    );
  }

  private send(call: Call, authorization: string | undefined): Promise<Answer> {
    return send(call, authorization, this.signal);
  }
}

function pause(ms: number, signal: AbortSignal | undefined): Promise<void> {
  return new Promise((resolve, reject) => {
    const stop = () => {
      clearTimeout(timer);
      reject(signal?.reason instanceof Error ? signal.reason : new Error("Cancelled."));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", stop);
      resolve();
    }, ms);
    signal?.addEventListener("abort", stop, { once: true });
  });
}
