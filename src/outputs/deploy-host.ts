/**
 * The consumer-host adapter contract (#1924): create, update, verify, rollback, and delete, with the credential read
 * only from an explicit runtime environment.
 *
 * One lifecycle step resolves the credential, refuses an unverified build, checks the operation against the adapter's
 * capabilities and, for rollback or delete, against an approval bound to this preview and this build hash. A host
 * failure becomes a failed receipt, never a passing one. The credential is never written into a receipt, a plan, or a
 * preview reference; an error message is scrubbed before it is carried.
 */
import type {
  DeployApproval,
  DeployHostAdapter,
  DeployHostCall,
  DeployHostPlan,
  DeployHostResult,
  DeployOperation,
  DeployOutcome,
  DeployPreviewRef,
  DeployProblem,
  DeployReceipt,
  DeployRequest,
  DeployRuntime,
  DeployStatus,
  PreviewSnapshot,
} from "../contracts/output.ts";
import { preflightDeploy } from "./deploy-manifest.ts";

/** The adapter contract version this module calls. */
export const DEPLOY_ADAPTER_VERSION = 1;

/**
 * Reads an adapter's credential from the runtime environment it was given, and nowhere else. An empty variable is a
 * missing credential: a host call without one is refused before anything is planned or uploaded.
 */
export function deployCredential(
  adapter: Pick<DeployHostAdapter, "credentialEnv">,
  env: Readonly<Record<string, string | undefined>>,
): string | undefined {
  const value = env[adapter.credentialEnv];
  return value === undefined || value === "" ? undefined : value;
}

/** Removes the credential from a message a host or adapter produced. */
function redact(text: string, credential: string): string {
  return credential === "" ? text : text.split(credential).join("[redacted]");
}

/** Collects a receipt's shared fields and the problems a step accumulated. */
interface Draft {
  readonly request: DeployRequest;
  readonly adapter: DeployHostAdapter;
  readonly problems: DeployProblem[];
}

/** A preview id a request names: the earlier receipt's, or the one an approval covers. */
function previewIdOf(request: DeployRequest): string | undefined {
  return request.previous?.id ?? request.approval?.preview;
}

/** The status a successful step records. */
function statusOf(operation: DeployOperation): DeployStatus {
  switch (operation) {
    case "create":
      return "created";
    case "update":
      return "updated";
    case "verify":
      return "verified";
    case "rollback":
      return "rolled-back";
    case "delete":
      return "deleted";
  }
}

/** Builds a failed outcome and no preview. */
function failed(draft: Draft, retryable: boolean): DeployOutcome {
  const { request, adapter, problems } = draft;
  const preview = previewIdOf(request);
  return {
    receipt: {
      version: 1,
      operation: request.operation,
      host: adapter.name,
      ...(preview === undefined ? {} : { preview }),
      status: "failed",
      url: null,
      commit: request.commit,
      buildHash: request.manifest.buildHash,
      task: request.task,
      verified: false,
      retryable,
      problems,
    },
  };
}

/** Refuses an operation that would touch production or a snapshot the approval does not name. */
function checkDestructive(draft: Draft): void {
  const { request, problems } = draft;
  const { previous, approval, expectedBuildHash } = request;
  if (request.manifest.environment !== "preview") {
    problems.push({
      code: "deploy.environment",
      message: `A ${request.operation} only targets a preview, never a production deployment.`,
    });
  }
  if (previous === undefined) {
    problems.push({ code: "deploy.preview-missing", message: `A ${request.operation} needs the earlier preview receipt.` });
    return;
  }
  if (expectedBuildHash === undefined) {
    problems.push({ code: "deploy.build-hash", message: `A ${request.operation} must name the build hash it addresses.` });
  } else if (expectedBuildHash !== previous.buildHash) {
    problems.push({
      code: "deploy.build-hash",
      message: "The build hash does not match the preview's last recorded build.",
    });
  }
  if (request.operation === "rollback" && request.manifest.buildHash === previous.buildHash) {
    problems.push({ code: "deploy.nothing-to-roll-back", message: "The target build is already the preview's build." });
  }
  if (approval === undefined) {
    problems.push({ code: "deploy.approval", message: `A ${request.operation} needs an approval.` });
    return;
  }
  const named = expectedBuildHash ?? previous.buildHash;
  if (
    approval.approvedBy.trim() === "" ||
    approval.operation !== request.operation ||
    approval.preview !== previous.id ||
    approval.buildHash !== named
  ) {
    problems.push({
      code: "deploy.approval",
      message: `The approval must name this ${request.operation}, preview "${previous.id}", and build "${named}".`,
    });
  }
}

/** Refuses a verification that does not address the preview's recorded build. */
function checkVerify(draft: Draft): void {
  const { request, adapter, problems } = draft;
  const previous = request.previous;
  if (previous === undefined) {
    problems.push({ code: "deploy.preview-missing", message: "A verification needs the earlier preview receipt." });
    return;
  }
  if (previous.host !== adapter.name) {
    problems.push({ code: "deploy.host-mismatch", message: "The preview was published by a different host adapter." });
  }
  if (previous.buildHash !== request.manifest.buildHash) {
    problems.push({ code: "deploy.build-hash", message: "The verification does not target the preview's recorded build." });
  }
}

/** Turns a host result into the receipt and preview a step leaves behind. */
function finished(
  draft: Draft,
  plan: DeployHostPlan,
  result: DeployHostResult,
  credential: string,
): DeployOutcome {
  const { request, adapter } = draft;
  if (!result.ok) {
    for (const problem of result.problems ?? []) {
      draft.problems.push({ ...problem, message: redact(problem.message, credential) });
    }
    if (result.message !== undefined) {
      draft.problems.push({ code: "deploy.host", message: redact(result.message, credential) });
    }
    if (draft.problems.length === 0) {
      draft.problems.push({ code: "deploy.host", message: "The host refused the operation." });
    }
    return failed(draft, result.retryable ?? true);
  }

  const previous = request.previous;
  if (
    request.operation === "verify" &&
    result.url !== undefined &&
    previous !== undefined &&
    result.url !== previous.url
  ) {
    draft.problems.push({
      code: "deploy.url-mismatch",
      message: "The verified URL is not the URL the receipt recorded for this preview.",
    });
    return failed(draft, true);
  }

  const url =
    request.operation === "delete"
      ? null
      : (result.url ?? plan.url ?? (request.operation === "create" || request.operation === "update" ? null : previous?.url ?? null));
  const previewId = result.id ?? previewIdOf(request);
  const verified = request.operation === "verify";
  const receipt: DeployReceipt = {
    version: 1,
    operation: request.operation,
    host: adapter.name,
    ...(previewId === undefined ? {} : { preview: previewId }),
    status: statusOf(request.operation),
    url,
    commit: request.commit,
    buildHash: request.manifest.buildHash,
    task: request.task,
    verified,
    retryable: false,
    ...(request.operation === "rollback" && request.expectedBuildHash !== undefined
      ? { previousBuildHash: request.expectedBuildHash }
      : {}),
    problems: [],
  };
  if (url === null || previewId === undefined || request.operation === "delete") return { receipt };
  return {
    receipt,
    preview: {
      id: previewId,
      host: adapter.name,
      buildHash: request.manifest.buildHash,
      commit: request.commit,
      task: request.task,
      url,
      verified,
    },
  };
}

/**
 * Runs one lifecycle step for one adapter. Every refusal happens before the adapter is called, so a missing credential,
 * an unverified build, a wrong approval, or an operation the host does not support never reaches the host.
 */
export async function deployPreview(
  adapter: DeployHostAdapter,
  request: DeployRequest,
  runtime: DeployRuntime,
): Promise<DeployOutcome> {
  const draft: Draft = { request, adapter, problems: [] };

  if (request.task.trim() === "") {
    draft.problems.push({ code: "deploy.task", message: "A deploy request must name its task." });
  }
  if (request.commit.trim() === "") {
    draft.problems.push({ code: "deploy.commit", message: "A deploy request must name its commit." });
  } else if (request.manifest.commit !== undefined && request.manifest.commit !== request.commit) {
    draft.problems.push({ code: "deploy.commit", message: "The manifest's commit is not the request's commit." });
  }

  const preflight = preflightDeploy(request.manifest, request.evidence);
  draft.problems.push(...preflight.problems);

  if (!adapter.operations.includes(request.operation)) {
    draft.problems.push({
      code: "deploy.operation",
      message: `"${adapter.name}" does not support ${request.operation}.`,
    });
  }

  const credential = deployCredential(adapter, runtime.env);
  if (credential === undefined) {
    draft.problems.push({
      code: "deploy.credentials",
      message: `"${adapter.credentialEnv}" is not set in the runtime environment; no host call was made.`,
    });
  }

  if (request.operation === "verify") checkVerify(draft);
  if (request.operation === "rollback" || request.operation === "delete") checkDestructive(draft);

  if (draft.problems.length > 0 || credential === undefined) return failed(draft, false);

  let plan: DeployHostPlan;
  try {
    plan = adapter.plan(request.manifest, request.target);
  } catch (error) {
    draft.problems.push({ code: "deploy.plan", message: redact((error as Error).message, credential) });
    return failed(draft, false);
  }

  const call: DeployHostCall = {
    plan,
    credential,
    operation: request.operation,
    ...(previewIdOf(request) === undefined ? {} : { preview: previewIdOf(request)! }),
    ...(request.previous === undefined ? {} : { previous: request.previous }),
  };
  let result: DeployHostResult;
  try {
    result = await adapter[request.operation](call);
  } catch (error) {
    draft.problems.push({ code: "deploy.host", message: redact((error as Error).message, credential) });
    return failed(draft, true);
  }
  return finished(draft, plan, result, credential);
}

/** The one approval a destructive operation requires; exported so a consumer builds the same shape the guard reads. */
export function deployApprovalOf(
  approvedBy: string,
  operation: DeployOperation,
  preview: DeployPreviewRef,
  buildHash: string,
): DeployApproval {
  return { approvedBy, operation, preview: preview.id, buildHash };
}

/**
 * The build-bound preview a diff or a report may use. It reads the URL only from the receipt, and only once a
 * verification has passed: a missing or failed verification is exposed as `url: null` with `verified: false`, so no
 * report can turn an unchecked upload into a preview link.
 */
export function previewSnapshot(receipt: DeployReceipt): PreviewSnapshot {
  const usable = receipt.verified && receipt.url !== null && receipt.status !== "deleted";
  return {
    ...(receipt.preview === undefined ? {} : { preview: receipt.preview }),
    host: receipt.host,
    url: usable ? receipt.url : null,
    verified: receipt.verified,
    buildHash: receipt.buildHash,
    commit: receipt.commit,
    task: receipt.task,
    status: receipt.status,
  };
}
