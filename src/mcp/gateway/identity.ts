/**
 * The gateway's credential boundary: a server resolves the reference a caller sent to a stable identity, and the
 * session keeps that identity for its whole life. A reference is a key id or fingerprint, never the secret.
 */
import type { AgentIdentity } from "../../contracts/permissions.ts";

/** Resolves a credential reference to the identity it names; `undefined` refuses the reference. */
export type CredentialVerifier = (credential: string) => AgentIdentity | undefined;

/** Reads the credential reference a caller sent under `_meta.mizzen.credential`, or `undefined`. */
export function credentialOf(params: Record<string, unknown>): string | undefined {
  const meta = params._meta;
  if (typeof meta !== "object" || meta === null || Array.isArray(meta)) return undefined;
  const mizzen = (meta as Record<string, unknown>).mizzen;
  if (typeof mizzen !== "object" || mizzen === null || Array.isArray(mizzen)) return undefined;
  const credential = (mizzen as Record<string, unknown>).credential;
  return typeof credential === "string" && credential.trim() !== "" ? credential.trim() : undefined;
}
