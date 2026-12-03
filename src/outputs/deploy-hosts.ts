/**
 * Host mappings (#1933+): pure translations of a deploy manifest into the files, public paths, and settings one host
 * needs. The engine never calls a host itself. A consumer supplies a transport, and the adapter turns each lifecycle
 * step into one transport call with the resolved credential. Tests use a fake transport, so mapping and verification
 * are exercised offline and deterministically.
 */
import type {
  DeployHostAdapter,
  DeployHostPlan,
  DeployHostPlanFile,
  DeployHostResult,
  DeployManifest,
  DeployOperation,
  DeployPreviewRef,
  DeployTarget,
} from "../contracts/output.ts";

/** One call a built-in adapter sends to the consumer's transport. */
export interface DeployTransportCall {
  readonly operation: DeployOperation;
  readonly plan: DeployHostPlan;
  readonly credential: string;
  readonly previous?: DeployPreviewRef;
}

/** The consumer's host I/O. Only this seam crosses the network. */
export interface DeployHostTransport {
  send(call: DeployTransportCall): Promise<DeployHostResult>;
}

/** Everything one host contributes: its name, credential variable, optional limits, and pure plan. */
export interface DeployHostDefinition {
  readonly name: string;
  readonly credentialEnv: string;
  readonly operations?: readonly DeployOperation[];
  plan(manifest: DeployManifest, target?: DeployTarget): DeployHostPlan;
}

/** Every operation unless a host narrows the list. */
const ALL_OPERATIONS: readonly DeployOperation[] = ["create", "update", "verify", "rollback", "delete"];

/** The public path a file is requested at: the site's base path followed by the file path. */
export function deployPublicPath(basePath: string, path: string): string {
  return basePath === "" ? `/${path}` : `${basePath}/${path}`;
}

/** The public route a deployment URL serves the site at, with exactly one trailing slash. */
export function deployRoute(url: string, basePath: string): string {
  const root = url.replace(/\/+$/, "");
  return basePath === "" ? `${root}/` : `${root}${basePath}/`;
}

/** One plan file per manifest file, in manifest order. */
export function planFiles(manifest: DeployManifest): readonly DeployHostPlanFile[] {
  return manifest.files.map((file) => ({
    path: file.path,
    publicPath: deployPublicPath(manifest.basePath, file.path),
    sha256: file.sha256,
  }));
}

/** Keeps settings deterministic and leaves out values the consumer did not set. */
export function planSettings(entries: Readonly<Record<string, string | undefined>>): Readonly<Record<string, string>> {
  const settings: Record<string, string> = {};
  for (const key of Object.keys(entries).sort()) {
    const value = entries[key];
    if (value !== undefined) settings[key] = value;
  }
  return settings;
}

/** Builds a host adapter from its definition and the consumer's transport. */
export function createHostAdapter(host: DeployHostDefinition, transport: DeployHostTransport): DeployHostAdapter {
  const send =
    (operation: DeployOperation) =>
    async (call: Parameters<DeployHostAdapter["create"]>[0]): Promise<DeployHostResult> =>
      transport.send({
        operation,
        plan: call.plan,
        credential: call.credential,
        ...(call.previous === undefined ? {} : { previous: call.previous }),
      });
  return {
    name: host.name,
    version: 1,
    credentialEnv: host.credentialEnv,
    operations: host.operations ?? ALL_OPERATIONS,
    plan: host.plan,
    create: send("create"),
    update: send("update"),
    verify: send("verify"),
    rollback: send("rollback"),
    delete: send("delete"),
  };
}

/** An `owner/name` repository, or `undefined` when the value is not one. */
function repositoryOf(value: string | undefined): { owner: string; name: string } | undefined {
  if (value === undefined) return undefined;
  const parts = value.split("/");
  if (parts.length !== 2 || parts[0] === "" || parts[1] === "") return undefined;
  return { owner: parts[0]!, name: parts[1]! };
}

/**
 * GitHub Pages publishes a project under `https://<owner>.github.io/<repository><basePath>/`. The public path of every
 * file includes the base path, because the output folder is what deploys at that address. Without an explicit
 * `repository` (in `target.repository` or an `owner/name` project) the URL is not knowable, so the plan leaves it out
 * and the consumer supplies the deployment URL.
 */
export function githubPagesPlan(manifest: DeployManifest, target: DeployTarget = {}): DeployHostPlan {
  const repository = repositoryOf(target.repository ?? target.project);
  const url =
    repository === undefined
      ? undefined
      : `https://${repository.owner}.github.io/${repository.name}${manifest.basePath === "" ? "/" : `${manifest.basePath}/`}`;
  return {
    host: "github-pages",
    ...(url === undefined ? {} : { url }),
    basePath: manifest.basePath,
    files: planFiles(manifest),
    redirects: manifest.redirects,
    headers: manifest.headers,
    settings: planSettings({
      ...(repository === undefined ? {} : { repository: `${repository.owner}/${repository.name}` }),
      branch: target.branch,
    }),
  };
}

/** The GitHub Pages adapter: `GITHUB_TOKEN` from the runtime environment, all five lifecycle steps. */
export function githubPages(transport: DeployHostTransport): DeployHostAdapter {
  return createHostAdapter({ name: "github-pages", credentialEnv: "GITHUB_TOKEN", plan: githubPagesPlan }, transport);
}

/**
 * Netlify never publishes to a knowable address: the preview URL is the one the host returns for this deploy. The plan
 * maps files and the optional site name, and deliberately leaves `url` out, so a guessed name cannot become a receipt.
 */
export function netlifyPlan(manifest: DeployManifest, target: DeployTarget = {}): DeployHostPlan {
  return {
    host: "netlify",
    basePath: manifest.basePath,
    files: planFiles(manifest),
    redirects: manifest.redirects,
    headers: manifest.headers,
    settings: planSettings({ site: target.project, branch: target.branch }),
  };
}

/** The Netlify adapter: `NETLIFY_AUTH_TOKEN`, recording only the preview URL the host returns. */
export function netlify(transport: DeployHostTransport): DeployHostAdapter {
  return createHostAdapter({ name: "netlify", credentialEnv: "NETLIFY_AUTH_TOKEN", plan: netlifyPlan }, transport);
}

/**
 * Vercel deployments are selected by explicit project, target, and alias settings. A target defaults to `preview`, so a
 * consumer that asks for production must say so; the alias is sent only when it is set.
 */
export function vercelPlan(manifest: DeployManifest, target: DeployTarget = {}): DeployHostPlan {
  return {
    host: "vercel",
    basePath: manifest.basePath,
    files: planFiles(manifest),
    redirects: manifest.redirects,
    headers: manifest.headers,
    settings: planSettings({
      alias: target.alias,
      branch: target.branch,
      project: target.project,
      target: target.target ?? "preview",
    }),
  };
}

/** The Vercel adapter: `VERCEL_TOKEN`, with project, target, and alias carried in its settings. */
export function vercel(transport: DeployHostTransport): DeployHostAdapter {
  return createHostAdapter({ name: "vercel", credentialEnv: "VERCEL_TOKEN", plan: vercelPlan }, transport);
}

/**
 * Cloudflare Pages serves one deployment URL and routes its files under the site's base path. The plan records the
 * project and branch the consumer named and every file's public route; the deployment URL itself still comes from the
 * host, and a route that cannot be verified is a failed receipt the consumer may retry.
 */
export function cloudflarePagesPlan(manifest: DeployManifest, target: DeployTarget = {}): DeployHostPlan {
  return {
    host: "cloudflare-pages",
    basePath: manifest.basePath,
    files: planFiles(manifest),
    redirects: manifest.redirects,
    headers: manifest.headers,
    settings: planSettings({ branch: target.branch, project: target.project }),
  };
}

/** The Cloudflare Pages adapter: `CLOUDFLARE_API_TOKEN`, with routes resolved from the manifest's base path. */
export function cloudflarePages(transport: DeployHostTransport): DeployHostAdapter {
  return createHostAdapter(
    { name: "cloudflare-pages", credentialEnv: "CLOUDFLARE_API_TOKEN", plan: cloudflarePagesPlan },
    transport,
  );
}
