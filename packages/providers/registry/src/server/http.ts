/** One HTTP request to a registry, with its failures in words a person can act on. */
import http from "node:http";
import https from "node:https";
import type { Readable } from "node:stream";

import { EndpointTrustError } from "@faws/contracts";
import { DomainError } from "@faws/kit";
import { trustReason } from "@faws/shared";

import { RegistryRequestError } from "./errors.ts";

const TIMEOUT_MS = 30_000;
const MAX_ANSWER = 4 * 1024 * 1024;

export interface Answer {
  readonly status: number;
  readonly statusText: string;
  readonly headers: http.IncomingHttpHeaders;
  readonly body: string;
}

export interface Call {
  readonly method: "GET" | "HEAD" | "POST" | "PATCH" | "PUT";
  readonly url: URL;
  readonly headers?: Record<string, string>;
  /** Called once per attempt, so a request can be sent again after a 401. */
  readonly body?: { readonly size: number; open(): Readable };
  readonly timeout?: number;
  /** Bytes of answer worth reading; past it the request fails. */
  readonly maxAnswer?: number;
}

export async function send(
  call: Call,
  authorization: string | undefined,
  signal?: AbortSignal,
): Promise<Answer> {
  try {
    return await request(call, authorization, signal);
  } catch (err) {
    if (err instanceof DomainError || signal?.aborted) throw err;
    const trust = trustReason(err);
    if (trust) throw new EndpointTrustError(call.url.origin, trust);
    throw new RegistryRequestError(`${call.url.host} could not be reached: ${reasonOf(err)}`, null);
  }
}

function request(
  call: Call,
  authorization: string | undefined,
  signal: AbortSignal | undefined,
): Promise<Answer> {
  return new Promise((resolve, reject) => {
    const body = call.body?.open();
    const req = (call.url.protocol === "http:" ? http : https).request(call.url, {
      method: call.method,
      headers: {
        "user-agent": "faws",
        ...call.headers,
        ...(call.body ? { "content-length": String(call.body.size) } : {}),
        ...(authorization ? { authorization } : {}),
      },
      timeout: call.timeout ?? TIMEOUT_MS,
      ...(signal ? { signal } : {}),
    });
    const limit = call.maxAnswer ?? MAX_ANSWER;
    let answered = false;
    req.on("timeout", () => req.destroy(new Error("it stopped answering")));
    req.on("error", (err) => {
      body?.destroy();
      // A registry may refuse an upload and hang up while bytes are still
      // going out; its answer is what explains that, not the broken pipe.
      if (!answered) reject(err);
    });
    req.on("response", (res) => {
      answered = true;
      const chunks: Buffer[] = [];
      let size = 0;
      res.on("data", (chunk: Buffer) => {
        size += chunk.length;
        if (size <= limit) chunks.push(chunk);
        else res.destroy(new Error("it sent more than faws reads"));
      });
      res.on("error", reject);
      res.on("end", () => {
        if (!req.writableFinished) req.destroy();
        body?.destroy();
        resolve({
          status: res.statusCode ?? 0,
          statusText: res.statusMessage ?? "",
          headers: res.headers,
          body: Buffer.concat(chunks).toString("utf8"),
        });
      });
    });
    if (!body) {
      req.end();
      return;
    }
    body.on("error", (err) => req.destroy(err));
    body.pipe(req);
  });
}

export function header(answer: Answer, name: string): string | null {
  const value = answer.headers[name];
  return (Array.isArray(value) ? value[0] : value) ?? null;
}

/** The registry's own words, from the error shape the API defines or a plain message. */
export function messageIn(body: string): string | null {
  try {
    const json = JSON.parse(body) as {
      errors?: Array<{ code?: unknown; message?: unknown; detail?: unknown }>;
      error?: unknown;
      message?: unknown;
      details?: unknown;
    };
    const [first] = json.errors ?? [];
    for (const candidate of [
      first?.message,
      first?.detail,
      json.message,
      json.error,
      json.details,
      first?.code,
    ]) {
      if (typeof candidate === "string" && candidate) return candidate.slice(0, 300);
    }
  } catch {
    // A proxy's HTML page says nothing worth repeating.
  }
  return null;
}

function reasonOf(err: unknown): string {
  // Trying several addresses fails with an error that has no message of its own.
  if (err instanceof AggregateError) return reasonOf(err.errors[0]);
  return err instanceof Error ? err.message : String(err);
}
