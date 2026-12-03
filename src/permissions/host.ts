/**
 * The host side of private documentation: a verified identity and an access manifest decide one request. Mizzen never
 * authenticates, issues a session, or stores a password. A host adapter verifies its own credential, names the
 * audiences the identity holds, and asks this function; the answer never repeats a title, a body, or a page count.
 */
import type { AccessManifest, HostAccessDecision, HostAccessRequest } from "../contracts/permissions.ts";

/** The three policy-aware denials. */
export type AccessDenialStatus = 401 | 403 | 404;

/** A denial body that names only the status and a stable code. */
function bodyOf(status: AccessDenialStatus, code: string): string {
  return `${JSON.stringify({ error: code, status })}\n`;
}

/** Headers for a denial: never stored, and never shared across identities. */
function deniedHeaders(): Readonly<Record<string, string>> {
  return { "Cache-Control": "private, no-store", Vary: "Authorization" };
}

/**
 * The answer for a denied request, by policy: 401 when identity is required, 403 when the identity lacks an audience,
 * and 404 when the variant does not contain the resource. The body is the same shape for every resource, so a caller
 * cannot tell a private page from a missing one by its bytes or by how many resources the manifest holds.
 */
export function accessDenied(status: AccessDenialStatus): HostAccessDecision {
  const code = status === 401 ? "authentication_required" : status === 403 ? "forbidden" : "not_found";
  return { status, allowed: false, headers: deniedHeaders(), body: bodyOf(status, code) };
}

/**
 * Decides one resource for one request. A resource the manifest does not name is 404, even to an authenticated reader,
 * so an unknown path cannot become an enumeration oracle. A private resource without a verified identity is 401; a
 * verified identity missing an audience is 403; a permitted request is 200 and carries the variant's cache policy.
 */
export function decideHostAccess(manifest: AccessManifest, request: HostAccessRequest): HostAccessDecision {
  const resource = manifest.resources.find(
    (entry) => entry.kind === request.resource.kind && entry.id === request.resource.id,
  );
  if (resource === undefined) return accessDenied(404);
  if (!resource.private) {
    return {
      status: 200,
      allowed: true,
      headers: { "Cache-Control": manifest.variant.cache.directives[0] ?? "public, max-age=300" },
    };
  }
  const identity = request.identity;
  if (identity === undefined || !identity.authenticated) return accessDenied(401);
  if (!resource.audiences.every((audience) => identity.audiences.includes(audience))) return accessDenied(403);
  return {
    status: 200,
    allowed: true,
    headers: { "Cache-Control": "private, no-store", Vary: "Authorization" },
  };
}
