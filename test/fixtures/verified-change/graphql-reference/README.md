# GraphQL reference fixture

A small, self-contained GraphQL SDL source for the `030-graphql-reference` epic. `source/v1/` and `source/v2/`
contain two versions of the same schema. The fixture is original, needs no credentials or network access, and is
readable without a GraphQL service or an export tool.

Format references: [GraphQL schema and types](https://graphql.org/learn/schema/),
[deprecation](https://spec.graphql.org/draft/#sec--deprecated), and
[GraphQL Markdown](https://graphql-markdown.dev/docs/intro).

## Expected inventory

| Source | Types and operations | Cases covered |
| --- | --- | --- |
| `source/v1/schema.graphql` | `Query`, `Document`, `User`; `document` and `documents` queries | object links from `Query` to `Document` and from `Document` to `User`; non-null list and field types |
| `source/v2/schema.graphql` | `Query`, `Document`, `User`; `document` and `search` queries | the new `search` query and `summary` field; `Document.excerpt` deprecated with a reason; `User.displayName` and the reverse `User.documents` link |

Both versions use an explicit schema root and only built-in scalar types (`ID` and `String`). The linked types form a
small graph: queries return documents, a document has an author, and a user can list documents.
