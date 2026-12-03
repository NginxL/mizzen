/**
 * The versioned risk table for the four gateway operations.
 *
 * A risk level is declared here, never inferred from a tool name. Reserved operations change what is published or
 * run, so they need their own capability: a write grant never covers an execution or a publication.
 */
import type { AccessOperation, AccessOperationRisk } from "../contracts/permissions.ts";

/** The risk-table version this engine writes. */
export const ACCESS_RISK_VERSION = 1;

/** The declared risk of every operation, in the order a report writes them. */
export const ACCESS_OPERATION_RISK: readonly AccessOperationRisk[] = [
  { version: ACCESS_RISK_VERSION, operation: "read", risk: "low", reserved: false },
  { version: ACCESS_RISK_VERSION, operation: "propose-edit", risk: "medium", reserved: false },
  { version: ACCESS_RISK_VERSION, operation: "execute", risk: "high", reserved: true },
  { version: ACCESS_RISK_VERSION, operation: "propose-publish", risk: "high", reserved: true },
];

/** The declared risk of one operation. */
export function operationRisk(operation: AccessOperation): AccessOperationRisk {
  const entry = ACCESS_OPERATION_RISK.find((candidate) => candidate.operation === operation);
  if (entry === undefined) throw new Error(`No risk is declared for the operation \`${operation}\`.`);
  return entry;
}
