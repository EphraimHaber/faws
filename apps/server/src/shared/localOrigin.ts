/**
 * Loopback only.
 *
 * `origin: true` reflects whatever asked, which was survivable while the API
 * could only read an inventory. It can now delete objects, so a page that
 * guesses this port is no longer harmless: the allowlist is what keeps the
 * answer to a drive by request a refusal.
 */
export function isLocalOrigin(origin: string): boolean {
  try {
    const { hostname } = new URL(origin);
    return hostname === "127.0.0.1" || hostname === "localhost" || hostname === "[::1]";
  } catch {
    return false;
  }
}
