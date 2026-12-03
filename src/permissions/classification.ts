/**
 * Data classification for reads.
 *
 * A resource without a classification is public. A policy that names no classification reads public content only,
 * so a restricted or secret resource is denied until the policy says otherwise. The order is fixed, from the most
 * publishable to the most sensitive.
 */
import type { AccessClassification, AccessPolicy } from "../contracts/permissions.ts";

/** The classifications, from public to secret, in the order a report writes them. */
export const ACCESS_CLASSIFICATIONS: readonly AccessClassification[] = [
  "public",
  "internal",
  "restricted",
  "secret",
];

/** The known classifications among a list, in its order; the schema already refuses an unknown one. */
export function classificationList(values: readonly string[]): readonly AccessClassification[] {
  return values.filter((value): value is AccessClassification =>
    (ACCESS_CLASSIFICATIONS as readonly string[]).includes(value),
  );
}

/** True when the policy may read this classification; absent means public only. */
export function classificationAllowed(policy: AccessPolicy, classification: AccessClassification = "public"): boolean {
  return (policy.read.classifications ?? ["public"]).includes(classification);
}
