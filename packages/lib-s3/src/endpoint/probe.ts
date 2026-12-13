/**
 * Testing an endpoint before trusting it with anything.
 *
 * The handshake is made once with verification forced off, not to accept the
 * certificate but to be able to show it: an operator deciding whether to add a
 * CA or pin a fingerprint needs to see the subject, the issuer and the
 * fingerprint of what is actually answering, and a connection that is refused
 * before that point shows them nothing to decide with. Nothing here writes a
 * trust decision anywhere; it reports, and the decision is saved separately.
 */
import { isIP } from "node:net";
import * as tls from "node:tls";

import { ListBucketsCommand } from "@aws-sdk/client-s3";
import type { S3ConnectionInput, S3ConnectionProbe, S3ProbeTls } from "@faws/contracts";

import { credentialFor, draftConnection, mergeCredential } from "./connections.ts";
import { buildEndpointClient, normalizeFingerprint, tlsOptionsFor } from "./endpointClient.ts";

/** Long enough for a busy endpoint, short enough to fail a wrong host fast. */
const TIMEOUT_MS = 8000;

function distinguishedName(parts: tls.PeerCertificate["subject"] | undefined): string {
  if (!parts) return "";
  return Object.entries(parts)
    .map(([key, value]) => `${key}=${Array.isArray(value) ? value.join("+") : String(value)}`)
    .join(", ");
}

async function probeTls(
  endpoint: URL,
  options: tls.ConnectionOptions,
  pinnedSha256: string | null,
): Promise<S3ProbeTls> {
  // A URL keeps an IPv6 host in brackets, which neither connect nor isIP take.
  const host = endpoint.hostname.replace(/^\[(.*)\]$/, "$1");
  return new Promise((resolve, reject) => {
    const socket = tls.connect(
      {
        host,
        port: Number(endpoint.port || 443),
        // SNI carries names only; Node refuses an IP address as the servername.
        ...(isIP(host) ? {} : { servername: host }),
        ...options,
        rejectUnauthorized: false,
      },
      () => {
        const cert = socket.getPeerCertificate();
        const fingerprint = cert.fingerprint256 ?? "";
        // The same comparison the agent makes, so the verdict shown here and
        // the handshake that follows cannot disagree about one certificate.
        const pinMatches =
          pinnedSha256 !== null &&
          normalizeFingerprint(fingerprint) === normalizeFingerprint(pinnedSha256);

        resolve({
          // A pin answers the question the chain would otherwise answer, so a
          // certificate that matches one is trusted whether or not a CA vouches
          // for it - that is what pinning a self signed certificate is for.
          trusted: pinnedSha256 === null ? socket.authorized : pinMatches,
          error:
            pinnedSha256 !== null && !pinMatches
              ? "The certificate does not match the pinned fingerprint."
              : (socket.authorizationError?.message ??
                (socket.authorizationError ? String(socket.authorizationError) : null)),
          subject: distinguishedName(cert.subject),
          issuer: distinguishedName(cert.issuer),
          validFrom: cert.valid_from ?? "",
          validTo: cert.valid_to ?? "",
          fingerprintSha256: fingerprint,
          // An issuer equal to the subject is the whole of what "self signed"
          // means here, and it is the case a CA file cannot fix.
          selfSigned: distinguishedName(cert.issuer) === distinguishedName(cert.subject),
        });
        socket.destroy();
      },
    );

    socket.setTimeout(TIMEOUT_MS, () => {
      socket.destroy(new Error(`No answer from ${endpoint.host} within ${TIMEOUT_MS / 1000}s.`));
    });
    socket.on("error", reject);
  });
}

export async function probeConnection(input: S3ConnectionInput): Promise<S3ConnectionProbe> {
  const connection = await draftConnection(input);
  // What the form holds, over what is stored: a test is only worth anything if
  // it tests the keys about to be saved.
  const supplied =
    connection.credentials.mode === "stored"
      ? mergeCredential(input, await credentialFor(connection))
      : null;
  const endpoint = new URL(connection.endpoint);

  let tlsResult: S3ProbeTls | null = null;
  let reachable = endpoint.protocol === "http:";

  if (endpoint.protocol === "https:") {
    try {
      const options = await tlsOptionsFor(connection, supplied);
      tlsResult = await probeTls(endpoint, options, connection.tls.pinnedSha256);
      reachable = true;
    } catch (err) {
      return {
        reachable: false,
        tls: null,
        s3: {
          ok: false,
          bucketCount: null,
          error: err instanceof Error ? err.message : String(err),
          code: (err as { code?: string }).code ?? null,
        },
      };
    }
  }

  const client = await buildEndpointClient(connection, supplied);
  try {
    const result = await client.send(new ListBucketsCommand({}));
    return {
      reachable: true,
      tls: tlsResult,
      s3: { ok: true, bucketCount: (result.Buckets ?? []).length, error: null, code: null },
    };
  } catch (err) {
    return {
      reachable,
      tls: tlsResult,
      s3: {
        ok: false,
        bucketCount: null,
        error: err instanceof Error ? err.message : String(err),
        code: (err as { name?: string }).name ?? null,
      },
    };
  } finally {
    client.destroy();
  }
}
