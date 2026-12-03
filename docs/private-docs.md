# Private documentation

A site can mark a page, a collection, or a block `public`, `private`, or audience-specific. A build is restricted to a
set of audiences; the default build has none, so it contains only public content. Mizzen decides what a variant
contains and writes the manifest a host enforces. It never authenticates a reader or runs a session server.

## Visibility

```yaml
# mizzen.yml
visibility: [staff]        # site default; absent means public
collections:
  reports:
    source: _data/reports.yml
    template: _templates/report.md
    permalink: /reports/{id}/
    visibility: [internal] # collection default; a page wins over it
```

```yaml
---
title: Release plan
visibility: [staff, finance] # every audience must be held; `private` means nobody
---
```

A page resolves its own `visibility`, then its collection's, then the site's, and finally `public`. A value the schema
cannot read is an error and is treated as `private`. A private page keeps its URL in `urls.lock.json`, so a later
change can redirect it, but it is absent from the variant's pages, navigation, search, feeds, API, sitemap, raw data,
page JSON, source maps, `llms.txt`, and access manifest. A public page that linked to a hidden page keeps the link's
text and loses the address.

A block narrows the page it sits in:

```markdown
:::private
Only a reader who may see the whole page never sees this block.
:::

:::audience{name="internal"}
Published to a reader who holds `internal`.
:::
```

## Build a variant

```bash
mizzen build --audience internal
mizzen build --audience internal --audience finance
```

Repeat `--audience` when a reader must hold several audiences. Without it, the build is the public default. Give each
variant its own output folder or base, and do not serve one variant from another variant's URL.

## Access manifest

A site that declares visibility writes `.mizzen/access.json`:

```json
{
  "version": 1,
  "policy": "<sha256 of every visibility rule>",
  "variant": {
    "audience": ["internal"],
    "route": "/",
    "cache": { "scope": "audience", "key": "<sha256>", "directives": ["private, no-store"] }
  },
  "denied": { "status": 404, "body": "{\"error\":\"not_found\",\"status\":404}\n" },
  "resources": [
    { "kind": "page", "id": "/reports/q1/", "url": "/reports/q1/", "source": "reports/q1.md", "audiences": ["internal"], "private": true }
  ]
}
```

Every resource the variant contains is listed; a resource it does not contain is absent, so the file discloses no
private title or count. `policy` is the same in every variant of one policy, and `variant.cache.key` differs per
audience, so two variants never share a cache entry. The public default's entry says `public, max-age=300`; an audience
variant says `private, no-store`. A preview build says `scope: "preview"` and is private too, keyed by its canonical
base and commit, so a preview never comes from a public cache entry or shares one with another preview.

A preview applies the same audience and redaction rules as a normal build. The next build after a role or resource
removal carries the new policy digest and a new cache key; the manifest no longer names the removed resource, so a host
answers its previous address with the same 404 it gives any unknown path. A public page that linked to it loses the
address on that build.

## Host adapter

A host verifies its own credential, then hands the identity and the requested resource to `decideHostAccess` from
`src/permissions/host.ts`; the `AccessManifest`, `HostIdentity`, `HostAccessRequest`, and `HostAccessDecision` types are
published from `@velella/mizzen/contracts`:

```ts
import { decideHostAccess } from "./permissions/host.ts";
import manifest from "./dist/.mizzen/access.json" with { type: "json" };

const decision = decideHostAccess(manifest, {
  identity: { authenticated: true, audiences: ["internal"] },
  resource: { kind: "page", id: "/reports/q1/" },
});
// 200 allowed, 401 when no verified identity, 403 when an audience is missing, 404 for a resource the variant omits.
```

A denied response carries a safe JSON body with a status and a stable code. It never repeats a title, a body, a page
count, or the address of another resource. Attach the decision's headers to the response; a private answer is
`Cache-Control: private, no-store` and `Vary: Authorization`.

The `headers` output adds these directives to `_headers` when the build carries an access manifest and `api.headers`
is on, or when the site declares visibility. A site without visibility keeps its previous `_headers` behavior.
