# Hugo import fixture

An original, self-contained Hugo site for the `mizzen import hugo` contract and acceptance case. It has no theme
checkout, no network use, no credentials, and needs no export service: the whole input is the `source/` tree below.

Upstream formats: [Hugo configuration](https://gohugo.io/getting-started/configuration/),
[content bundles](https://gohugo.io/content-management/page-bundles/), and
[shortcodes](https://gohugo.io/content-management/shortcodes/).

## Expected inventory

| Path | Expected |
| --- | --- |
| `source/hugo.toml` | TOML configuration: `baseURL` under `/handbook/`, `contentDir` and `staticDir`, a `theme`, two taxonomies, `params`, and `markup`. Only the base URL, title, and two folders are carried; the rest is reported at its line. |
| `source/content/_index.md` | Site home page with YAML front matter and a page link. |
| `source/content/guide/index.md` | A leaf bundle: `weight`, a bundle image referenced twice (Markdown and `figure`), and a static-file link. |
| `source/content/guide/setup.md` | A page with a taxonomy list, a `figure` whose image is missing, an unmapped `youtube` shortcode, mapped `ref` and `relref`, and a paired `note` shortcode. |
| `source/content/posts/first.md` | TOML front matter: `draft`, `weight`, `aliases`, `categories`, `layout`, and `slug`. Draft becomes `published: false`; the rest has no Mizzen equivalent and is reported at its line. |
| `source/content/guide/cover.png` | A 1×1 PNG, copied beside its page as a page-bundle resource. |
| `source/static/robots.txt` | Copied to the site root. |
| `source/static/images/logo.svg` | Copied under `images/`, keeping its served path. |
| `source/assets/css/custom.css` | Unsupported: the Hugo asset pipeline is not static content. |
| `source/layouts/single.html` | Unsupported: the Lateen theme owns layouts. |
| `source/themes/docs/theme.toml` | Unsupported: the theme is not read. |
| `source/README.md` | Unsupported: outside the content and static folders. |

Totals: 1 configuration file, 4 pages, 3 copied assets, and 4 unsupported files. The pages hold 6 shortcode forms (4
mapped) and two taxonomies (`tags`, `categories`), and the import reports every setting, key, and shortcode it cannot
carry with its source line.
