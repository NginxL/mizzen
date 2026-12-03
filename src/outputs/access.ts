import type { Site } from "../contracts/content.ts";
import type { Output, OutputFile } from "../contracts/output.ts";
import { accessManifestOf } from "../permissions/visibility.ts";

/** Where the manifest lands, relative to the output folder. */
export const ACCESS_FILE = ".mizzen/access.json";

/**
 * Writes the access manifest a host enforces: every resource this variant contains, the audiences it needs, the policy
 * digest, the variant's route, and its cache boundary. A site that declares no visibility and is built for the public
 * default writes no manifest, so its output stays exactly as before.
 *
 * The manifest names only resources the variant already publishes: a private page absent from the public output is
 * absent from the public manifest too, so the file itself discloses no private title or count.
 */
export const access: Output = {
  name: "access",
  async run(site: Site): Promise<readonly OutputFile[]> {
    const manifest = accessManifestOf(site);
    if (manifest === undefined) return [];
    return [{ path: ACCESS_FILE, contents: `${JSON.stringify(manifest, null, 2)}\n` }];
  },
};
