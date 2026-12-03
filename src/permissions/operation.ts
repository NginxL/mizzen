/**
 * The four gateway operations and the one capability each requires.
 *
 * An operation is decided by its mapped capability, never by the tool that carries it: a read-only actor that calls
 * a tool named like a read still needs `write` for a proposed edit and `publish` for a proposed publication.
 */
import type {
  AccessCapability,
  AccessOperation,
  AccessOperationDecision,
  AccessOperationRequest,
  AccessPolicy,
} from "../contracts/permissions.ts";
import { decideAccess } from "./evaluate.ts";
import { operationRisk } from "./risk.ts";

/** The operations, in the order a decision or report writes them. */
export const ACCESS_OPERATIONS: readonly AccessOperation[] = [
  "read",
  "propose-edit",
  "execute",
  "propose-publish",
];

/** The one capability an operation requires. */
export function operationCapability(operation: AccessOperation): AccessCapability {
  switch (operation) {
    case "read":
      return "read";
    case "propose-edit":
      return "write";
    case "execute":
      return "execute";
    case "propose-publish":
      return "publish";
  }
}

/** Decides an operation through the capability it requires, and names both in the result. */
export function decideOperation(policy: AccessPolicy, request: AccessOperationRequest): AccessOperationDecision {
  const capability = operationCapability(request.operation);
  return {
    ...decideAccess(policy, { ...request, capability }),
    operation: request.operation,
    risk: operationRisk(request.operation).risk,
  };
}
