# Safe MDX subset

Put a `.mdx` file in the site's source directory to publish it as a page. For example, `guide/index.mdx` answers at `/guide/`. Use YAML front matter, Markdown, and the following built-in components:

```mdx
import { Badge, Note } from 'mizzen:components';

# Install the CLI

Release status: <Badge label="Stable" />

<Note text="Keep a copy of the original configuration." />
```

| Form | Output |
| --- | --- |
| `<Badge label="…" />` | Strong text, inline or in its own paragraph. |
| `<Note text="…" />` | A blockquote on its own line. |

Each component is self-closing, on one line, with exactly one nonempty quoted string prop. The names are always available. An optional single-line named import can list either or both from `mizzen:components`; aliases and other import sources are unsupported. This import is a declaration only: the build never loads a module for it.

Markdown links can point to another source page or use `http`, `https`, or `mailto` for navigation. Images, including references, must use local paths made of ordinary filename segments (ASCII letters, digits, underscores, dots, and hyphens), without a query or fragment. External imports and media, JSX outside the table, exports, and JavaScript expressions are reported as errors before the page renders. Code samples are inert; executable `test` fences and interactive `example` front matter are rejected. Mizzen's Markdown directives, includes, and Markdown hooks do not run on MDX bodies.

Use `mizzen surface <dir> --json` to preview the documentation surface without writing files. Invalid MDX pages are omitted and `findings` gives their diagnostic codes and source positions. `mizzen check <dir>` also reports those errors.

Use `mizzen import mdx <dir>` to preview a migration. Add `--out <dir>` to generate a project with approved `.mdx` pages and rewritten links. An unsupported construct is a positioned error and blocks project generation. Existing framework importers keep their own conversion rules.
