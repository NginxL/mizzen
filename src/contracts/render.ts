import type { Page, Site } from "./content.ts";
import type { ListProps, RecordProps } from "./data.ts";
import type { Pager, Trail } from "./nav.ts";
import type { SandboxReceipt } from "./permissions.ts";
import type { SourcePos } from "./source.ts";

/** What a theme's component returns; the render host turns it into HTML. The engine does not look inside it. */
export type RenderNode = unknown;

/** A `<meta>` tag. */
export interface MetaTag {
  /** The `name` attribute, or `property` for Open Graph tags. */
  readonly name: string;
  /** The `content` attribute. */
  readonly content: string;
  /** Use `property` instead of `name`. */
  readonly property?: boolean;
}

/** A `<link>` tag. */
export interface LinkTag {
  /** The `rel` attribute. */
  readonly rel: string;
  /** The `href` attribute. */
  readonly href: string;
  /** Any other attributes, such as `hreflang`. */
  readonly attrs?: Readonly<Record<string, string>>;
}

/** A deferred `<script src>` tag. A theme prints it as `<script defer src="…">` with the attributes sorted by name. */
export interface ScriptTag {
  /** The `src` attribute: an absolute `https` URL. */
  readonly src: string;
  /** Any other attributes, such as `data-domain`. */
  readonly attrs?: Readonly<Record<string, string>>;
}

/**
 * What goes in `<head>`: set by the engine (`headMeta`), added to by the layout. The engine owns the description,
 * robots, canonical, Open Graph and Twitter tags, `og:image` (only for a page whose social image is written),
 * JSON-LD, `hreflang`, search, feed and calendar links, and analytics scripts; each appears once, so a layout prints
 * the lists as they are and adds only its own assets.
 */
export interface Head {
  /** The document title: the page's own title; the layout adds the site name if it wants one. */
  readonly title: string;
  /** Meta tags. */
  readonly meta: readonly MetaTag[];
  /** Link tags (canonical, alternates, icons). */
  readonly links: readonly LinkTag[];
  /** JSON-LD objects, written as `application/ld+json` scripts. */
  readonly jsonLd: readonly Readonly<Record<string, unknown>>[];
  /** Deferred scripts, such as the site's analytics tag. Absent or empty when the page loads none. */
  readonly scripts?: readonly ScriptTag[];
}

/** A client script for one component: a plain ES module loaded only on pages that use the component. */
export interface Island {
  /** The island's name, equal to its component's. */
  readonly name: string;
  /** URL of the module including `base`. */
  readonly src: string;
}

/**
 * A page's tool module, built for the browser. The theme loads `src` with a dynamic `import()` from its own island and
 * hands the module a `ToolContext` whose `data(name)` fetches the URL `data[name]`. Set only on a page whose front
 * matter declares a tool module.
 */
export interface ToolIsland {
  /** URL of the tool's entry module, including `base`, with a content hash in its name. */
  readonly src: string;
  /** Each declared data file's name to its URL, including `base`, in name order. */
  readonly data: Readonly<Record<string, string>>;
  /** True when the page lets the module use `fetch`. */
  readonly network: boolean;
  /** The tool contract version the build was made for. A module that declares a newer one must be refused. */
  readonly contractVersion: number;
}

/**
 * Requests a layout makes of the engine while it renders one page. They change only what the engine
 * adds around the page's own HTML, never the layout's output.
 */
export interface RenderHints {
  /**
   * Leaves the shipped `font-display: optional` faces of `family` out of this page's preload links.
   * A theme calls it when the page loads its own family in place of a shipped one: the shipped face is
   * still declared in the stylesheet and stays a fallback, but a reader does not download it before
   * the page needs it. The name compares without case, and an empty name is ignored.
   */
  skipFontPreload(family: string): void;
}

/**
 * Renders the component `name` through the site's registry, so `theme.overrides.components` apply, and returns its
 * HTML. The component's `style.css` and `client.ts` island join the page's, exactly as if the content had used it. A
 * unit calls this where it would otherwise import another unit, which would skip the override.
 *
 * @param name The component's folder name under `components/`. An unknown name is a `render.unknown-component`
 *   warning and renders as an empty string.
 * @param props The component's `props`; default none.
 * @param html The component's `html` body, already rendered; default empty.
 */
export type RenderComponent = (name: string, props?: Readonly<Record<string, unknown>>, html?: string) => string;

/** Props of a layout, which renders one whole page. */
export interface LayoutProps {
  /** The whole site model. */
  readonly site: Site;
  /** The page being rendered. */
  readonly page: Page;
  /** The page's breadcrumb. */
  readonly trail: Trail;
  /** The page's previous and next pages. */
  readonly pager: Pager;
  /** The head, to be rendered or extended. */
  readonly head: Head;
  /** Islands the page uses, to be loaded at the end of the body. */
  readonly islands: readonly Island[];
  /** Requests to the engine for this page, such as skipping a replaced font's preload. */
  readonly hints?: RenderHints;
  /** The record of a record page; unset on every other page. */
  readonly record?: RecordProps;
  /** The records, groups, and pagination of a list page; unset on every other page. */
  readonly list?: ListProps;
  /** The tool module of a page that declares one in its front matter; unset on every other page. */
  readonly tool?: ToolIsland;
  /** Renders a component by name; see {@link RenderComponent}. */
  readonly renderComponent: RenderComponent;
}

/**
 * The four states a theme renders for an Ask Docs answer. `loading` is a pending question, `answer` and `unknown` are
 * completed outcomes, and `error` is a failed call. Every state is expressible without guessing from empty text.
 */
export type AskRenderState = "loading" | "answer" | "unknown" | "error";

/** One citation a reader can follow: the block's page, its stable id, its exact span, and the URL with its anchor. */
export interface AskRenderCitation {
  readonly page: string;
  readonly block: string;
  readonly span: string;
  /** The page URL plus `#<block>`, or the page URL alone for page-level evidence. */
  readonly url: string;
  /** The label a theme shows, normally the block id. */
  readonly label: string;
}

/**
 * Props of the Ask Docs unit. Provider markup is already escaped in {@link AskRenderProps.answerHtml}, so a theme
 * prints it and never sanitizes or re-parses it.
 */
export interface AskRenderProps {
  readonly state: AskRenderState;
  readonly question: string;
  /** The answer as safe HTML: provider markup is escaped, and this is empty for every state but `answer`. */
  readonly answerHtml: string;
  readonly citations: readonly AskRenderCitation[];
  /** Page titles a reader can check next; present for `unknown`. */
  readonly suggestions: readonly string[];
  /** The message for `error`, otherwise `null`. */
  readonly error: string | null;
}

/** Props of a chrome part (header, sidebar, footer, table of contents), which the layout places. */
export interface ChromeProps {
  /** The whole site model. */
  readonly site: Site;
  /** The page being rendered. */
  readonly page: Page;
  /** The page's breadcrumb. */
  readonly trail: Trail;
  /** The page's previous and next pages. */
  readonly pager: Pager;
}

/** Props of a component used inside page content, with the props the content gave it. */
export interface ComponentProps<P extends Readonly<Record<string, unknown>> = Readonly<Record<string, unknown>>> {
  /** The attributes written on the component in the Markdown. */
  readonly props: P;
  /** The page it appears in. */
  readonly page: Page;
  /** The whole site model. */
  readonly site: Site;
  /** The component's body, already rendered to HTML. */
  readonly html: string;
  /**
   * True when the component was written as a text directive (`:name[label]{...}`), so it sits inside a paragraph;
   * false for a leaf (`::name`) or container (`:::name`) directive, an alert, a component the engine adds, and one
   * rendered through {@link ComponentProps.renderComponent}.
   */
  readonly inline: boolean;
  /** Renders another component by name through the site's registry; see {@link RenderComponent}. */
  readonly renderComponent: RenderComponent;
}

/** A layout unit: the default export of `layouts/<name>.ts`. */
export type Layout = (props: LayoutProps) => RenderNode;

/** A chrome unit: the default export of `chrome/<name>/index.ts`. */
export type Chrome = (props: ChromeProps) => RenderNode;

/** A component unit: the default export of `components/<name>/index.ts`. */
export type Component<P extends Readonly<Record<string, unknown>> = Readonly<Record<string, unknown>>> = (props: ComponentProps<P>) => RenderNode;

/** An HTTP method a playground operation may use. */
export type PlaygroundMethod = "get" | "put" | "post" | "delete" | "options" | "head" | "patch" | "trace";

/** A JSON value a schema may allow. */
export type PlaygroundValue = string | number | boolean | null | readonly PlaygroundValue[] | { readonly [key: string]: PlaygroundValue };

/** The part of a schema the playground validates and shows. */
export interface PlaygroundSchema {
  readonly type?: string | readonly string[];
  readonly format?: string;
  readonly description?: string;
  readonly enum?: readonly PlaygroundValue[];
  readonly default?: PlaygroundValue;
  readonly minimum?: number;
  readonly maximum?: number;
  readonly minLength?: number;
  readonly maxLength?: number;
  readonly pattern?: string;
  readonly required: readonly string[];
  readonly properties: readonly PlaygroundProperty[];
  readonly items?: PlaygroundSchema;
  readonly additionalProperties?: boolean | PlaygroundSchema;
}

/** One named property of a schema. */
export interface PlaygroundProperty {
  readonly name: string;
  readonly schema: PlaygroundSchema;
}

/** One parameter of a playground operation. */
export interface PlaygroundParameter {
  /** The name the document gives. */
  readonly name: string;
  readonly in: "path" | "query" | "header" | "cookie";
  readonly required: boolean;
  readonly deprecated: boolean;
  /** A human label for the form control; never empty. */
  readonly label: string;
  readonly description?: string;
  readonly schema: PlaygroundSchema;
}

/** One media type of a request body or a response. */
export interface PlaygroundMediaType {
  readonly type: string;
  readonly schema?: PlaygroundSchema;
}

/** The body a request sends. */
export interface PlaygroundBody {
  readonly required: boolean;
  readonly description?: string;
  readonly content: readonly PlaygroundMediaType[];
}

/** One response of an operation. */
export interface PlaygroundResponse {
  readonly status: string;
  readonly description: string;
  readonly content: readonly PlaygroundMediaType[];
}

/** One variable in a server URL. */
export interface PlaygroundServerVariable {
  readonly name: string;
  readonly default?: string;
  /** The values the document allows; absent when it allows any value. */
  readonly values?: readonly string[];
  readonly description?: string;
}

/** One server an operation may run on. The URL keeps `{variable}` placeholders; resolving one is a runtime step. */
export interface PlaygroundServer {
  readonly url: string;
  readonly description?: string;
  readonly variables: readonly PlaygroundServerVariable[];
}

/** One security requirement, as a descriptor: it names the scheme and never holds a credential. */
export interface PlaygroundSecurity {
  /** The scheme's key under `components.securitySchemes`. */
  readonly scheme: string;
  readonly kind: "bearer" | "basic" | "apiKey" | "oauth2" | "openIdConnect";
  /** Where an API key travels; set only for `apiKey`. */
  readonly in?: "header" | "query" | "cookie";
  /** The header, query, or cookie name of an API key; set only for `apiKey`. */
  readonly field?: string;
  /** The scopes this requirement asks for. */
  readonly scopes: readonly string[];
  readonly authorizationUrl?: string;
  readonly tokenUrl?: string;
  readonly openIdConnectUrl?: string;
}

/** The operation a playground manifest describes. */
export interface PlaygroundOperation {
  readonly id: string;
  readonly method: PlaygroundMethod;
  readonly path: string;
  readonly url: string;
  readonly title: string;
  readonly description?: string;
  readonly deprecated: boolean;
}

/**
 * One operation's interactive manifest: the versioned data a consumer renderer turns into a form, a request, and a
 * result. It is built from the reference's operation model and adds only what a renderer needs, so the operation page
 * stays the reference it already was.
 */
export interface PlaygroundManifest {
  /** The manifest version; it is {@link PLAYGROUND_CONTRACT_VERSION}, and a renderer must refuse a newer one. */
  readonly version: 1;
  readonly operation: PlaygroundOperation;
  readonly servers: readonly PlaygroundServer[];
  readonly parameters: readonly PlaygroundParameter[];
  readonly body?: PlaygroundBody;
  readonly responses: readonly PlaygroundResponse[];
  readonly security: readonly PlaygroundSecurity[];
}

/** One input problem, tied to the field it came from so a renderer can show it at that control. */
export interface PlaygroundProblem {
  /** A stable machine code, such as `playground.required`. */
  readonly code: string;
  /** The field id, `<in>:<name>` for a parameter, `body` for the body, or empty for the request as a whole. */
  readonly field: string;
  /** A sentence a reader can show beside the field. */
  readonly message: string;
}

/** The values a renderer submits. A field is keyed `<in>:<name>`; the body is its text and content type. */
export interface PlaygroundInput {
  /** The base URL, already resolved from a server template. Defaults to the manifest's first server. */
  readonly server?: string;
  readonly fields?: Readonly<Record<string, string>>;
  readonly body?: string;
  readonly contentType?: string;
  /** Credentials by security scheme name. They stay in runtime memory and never enter a manifest or a sample. */
  readonly credentials?: Readonly<Record<string, string>>;
}

/** One submitted credential, kept aside from the URL and headers until the authorized send step. */
export interface PlaygroundCredential {
  readonly scheme: string;
  readonly kind: PlaygroundSecurity["kind"];
  readonly in?: PlaygroundSecurity["in"];
  readonly field?: string;
  readonly value: string;
}

/** One request, ready for a host adapter. It holds no credential unless the caller supplied one. */
export interface PlaygroundRequest {
  readonly method: PlaygroundMethod;
  readonly url: string;
  /** Header names to values, in code-point order. */
  readonly headers: Readonly<Record<string, string>>;
  /** The request body. */
  readonly body?: string;
  readonly contentType?: string;
  /** Credentials the authorized send step attaches. A request that was never submitted carries none. */
  readonly credentials?: readonly PlaygroundCredential[];
}

/** What building a request found: a request when every declared field is valid, problems otherwise. */
export interface PlaygroundRequestResult {
  readonly request?: PlaygroundRequest;
  readonly problems: readonly PlaygroundProblem[];
}

/** The server a renderer selected and the values it resolved at run time. */
export interface PlaygroundServerSelection {
  /** The server's index in the manifest; default 0. */
  readonly index?: number;
  /** Values for the URL variables, by name. A value `${NAME}` is read from `environment`. */
  readonly values?: Readonly<Record<string, string>>;
  /** Environment values a variable may name. They are never written into a manifest or a build. */
  readonly environment?: Readonly<Record<string, string>>;
}

/** A resolved server URL, or the problems that kept it from resolving. */
export interface PlaygroundServerResult {
  readonly url?: string;
  readonly problems: readonly PlaygroundProblem[];
}

/** A language a code sample can be written in. */
export type PlaygroundLanguage = "curl" | "javascript" | "python";

/** One deterministic request sample. Its credentials are placeholders, never a submitted value. */
export interface PlaygroundCodeSample {
  readonly language: PlaygroundLanguage;
  readonly code: string;
}

/** What a host transport returns for one authorized request. */
export interface PlaygroundTransportResponse {
  readonly status: number;
  readonly headers?: Readonly<Record<string, string>>;
  /** The body text, or its bytes when the response is binary. */
  readonly body?: string | Uint8Array;
  /** The time the host measured; when absent the engine measures the adapter call. */
  readonly durationMs?: number;
}

/**
 * The host's send function. It receives the request with credentials attached, so it runs only after the host approved
 * the call. A build never invokes it and never imports a network client.
 */
export type PlaygroundTransport = (request: PlaygroundRequest) => PlaygroundTransportResponse | Promise<PlaygroundTransportResponse>;

/** What one adapter call produced: the request, the raw response or the thrown error, and the elapsed time. */
export interface PlaygroundExecution {
  /** The request as built, with credentials still separate from the URL and headers. */
  readonly request: PlaygroundRequest;
  readonly response?: PlaygroundTransportResponse;
  /** The value the transport threw, kept for classification. */
  readonly error?: unknown;
  readonly durationMs: number;
}

/** The class of a playground failure: a transport problem, or a response the document does not describe. */
export type PlaygroundFailureKind = "cors" | "network" | "timeout" | "unknown" | "status" | "media-type" | "schema" | "size";

/** One failure with a stable machine code and a sentence a reader can show. */
export interface PlaygroundFailure {
  readonly kind: PlaygroundFailureKind;
  /** A stable code, such as `playground.error.cors`. */
  readonly code: string;
  readonly message: string;
  readonly retryable: boolean;
  /** The fields that failed schema validation, when the failure is one. */
  readonly problems?: readonly PlaygroundProblem[];
}

/** The evaluated result of one adapter call: success, or one failure. Never both. */
export interface PlaygroundOutcome {
  readonly ok: boolean;
  readonly failure?: PlaygroundFailure;
  readonly problems: readonly PlaygroundProblem[];
  /** The joined response, present only when the call succeeded. */
  readonly response?: PlaygroundResponseView;
}

/** Caps on a response the renderer may hold. Values are UTF-8 bytes; defaults are 1 MiB of text and 8 MiB of binary. */
export interface PlaygroundLimits {
  readonly textBytes?: number;
  readonly binaryBytes?: number;
}

/** A binary response described for a safe download, without its bytes in the view. */
export interface PlaygroundDownload {
  /** A deterministic, sanitized file name. */
  readonly filename: string;
  readonly mediaType: string;
  readonly size: number;
  /** The SHA-256 of the bytes, so a host can verify what it downloads. */
  readonly sha256: string;
}

/** The body a renderer shows: parsed JSON, text, a download descriptor, or nothing. */
export type PlaygroundBodyView =
  | { readonly kind: "empty" }
  | { readonly kind: "json"; readonly value: PlaygroundValue }
  | { readonly kind: "text"; readonly value: string }
  | { readonly kind: "binary"; readonly download: PlaygroundDownload };

/** A runtime response joined to the operation's declared status and media type. */
export interface PlaygroundResponseView {
  readonly status: number;
  /** The declared status that matched: `200`, `2XX`, or `default`. */
  readonly declaredStatus: string;
  readonly mediaType: string;
  /** Header names to values, sorted by code point. */
  readonly headers: readonly (readonly [string, string])[];
  readonly durationMs: number;
  readonly body: PlaygroundBodyView;
}

/** One playground form control, with the ids a renderer uses for its label, hint, and errors. */
export interface PlaygroundFormField {
  /** The element id, stable for one parameter. */
  readonly id: string;
  /** The field key problems name, `<in>:<name>`. */
  readonly key: string;
  readonly label: string;
  readonly parameter: PlaygroundParameter;
  readonly value: string;
  readonly required: boolean;
  /** The element id of the errors, and the `aria-describedby` value when there are any. */
  readonly errorId: string;
  /** The element id of the hint, when a description exists. */
  readonly hintId?: string;
  /** The `aria-describedby` ids: the hint, then the errors. */
  readonly describedBy: readonly string[];
  /** One message per failed check, in the order the checks ran. */
  readonly errors: readonly string[];
}

/** The request body as a form control, with the same association data as a parameter. */
export interface PlaygroundFormBody {
  readonly id: string;
  readonly label: string;
  readonly value: string;
  readonly contentType?: string;
  readonly required: boolean;
  readonly errorId: string;
  readonly hintId?: string;
  readonly describedBy: readonly string[];
  readonly errors: readonly string[];
}

/** One server choice, as a select option. */
export interface PlaygroundServerChoice {
  readonly index: number;
  readonly label: string;
  readonly url: string;
  readonly selected: boolean;
}

/** One security descriptor as a labelled choice; it never holds a value. */
export interface PlaygroundSecurityChoice {
  readonly scheme: string;
  readonly label: string;
  readonly kind: PlaygroundSecurity["kind"];
  readonly in?: PlaygroundSecurity["in"];
  readonly field?: string;
  readonly scopes: readonly string[];
}

/** The state a renderer announces through text and tone, so color alone never conveys it. */
export type PlaygroundStatusState = "idle" | "invalid" | "running" | "success" | "error";

/** The status line: text is always present, and tone is only a visual aid. */
export interface PlaygroundStatus {
  readonly state: PlaygroundStatusState;
  readonly text: string;
  readonly tone: "neutral" | "success" | "danger";
  readonly code?: string;
}

/** The inputs a renderer builds a form from. Credentials are deliberately absent: a form shows placeholders only. */
export interface PlaygroundViewInput {
  readonly values?: Readonly<Record<string, string>>;
  readonly body?: string;
  readonly contentType?: string;
  readonly serverIndex?: number;
  /** Problems from {@link PlaygroundRequestResult}, shown at their fields and in the status. */
  readonly problems?: readonly PlaygroundProblem[];
  /** The evaluated result of a finished call, shown when present. */
  readonly outcome?: PlaygroundOutcome;
  /** True while the host's adapter is running. */
  readonly running?: boolean;
}

/** The whole accessible form and result data a consumer renderer shows. */
export interface PlaygroundView {
  readonly version: 1;
  /** The form's legend: the operation title. */
  readonly title: string;
  readonly fields: readonly PlaygroundFormField[];
  readonly body?: PlaygroundFormBody;
  readonly servers: readonly PlaygroundServerChoice[];
  readonly security: readonly PlaygroundSecurityChoice[];
  readonly status: PlaygroundStatus;
  readonly response?: PlaygroundResponseView;
}

/** One file an interactive example publishes. The URL is content-addressed, so its digest is part of its address. */
export interface ExampleAsset {
  /** The file's path inside the example folder, with `/` separators. */
  readonly path: string;
  /** Its public URL, including `base`, with the SHA-256 of its bytes in the path. */
  readonly url: string;
  /** SHA-256 of the file's bytes, as 64 lowercase hex characters. */
  readonly sha256: string;
  /** The file's byte length. */
  readonly bytes: number;
}

/** One source file of an interactive example, published with its URL. */
export interface ExampleSourceFile {
  /** The file's path inside the example folder, with `/` separators. */
  readonly path: string;
  /** The language its fence or filename names, for a syntax highlighter. */
  readonly language: string;
  /** The file's text, byte-for-byte. */
  readonly code: string;
  readonly sha256: string;
  readonly url: string;
}

/** A hosted provider an interactive example can open in. */
export type ExampleProvider = "stackblitz" | "codesandbox";

/** The four states a renderer shows for an interactive example. */
export type ExampleState = "loading" | "ready" | "failed" | "unsupported";

/** The pinned runtime of an example: its name and exact version. */
export interface ExampleRuntime {
  readonly name: string;
  readonly version: string;
}

/**
 * One provider payload, generated from the locked files and dependencies. A provider is active only when the example
 * opted in: `active` is `false` and `url` is absent otherwise, so a theme never loads a third party without consent.
 */
export interface ExampleEmbed {
  readonly version: 1;
  readonly provider: ExampleProvider;
  /** True only when the example listed the provider in its `embeds`. */
  readonly active: boolean;
  /** The endpoint a consumer submits, or opens when `url` is present. */
  readonly action: string;
  readonly method: "POST" | "GET";
  /** The project's files in path order. */
  readonly files: Readonly<Record<string, string>>;
  /** The pinned dependency versions in name order. */
  readonly dependencies: Readonly<Record<string, string>>;
  readonly runtime: ExampleRuntime;
  /** Flattened form fields, present for a provider whose endpoint takes a form post. */
  readonly fields?: Readonly<Record<string, string>>;
  /** The CodeSandbox `parameters` value, an unstable-format container a consumer passes through. */
  readonly parameters?: string;
  /** The URL an active embed or link opens; absent unless `active`. */
  readonly url?: string;
}

/** The static fallback of an interactive example: usable without JavaScript or a provider. */
export interface ExampleFallback {
  /** The author's explanation, as written. */
  readonly explanation: string;
  /** The files' code, in path order, for a static listing. */
  readonly files: readonly { readonly path: string; readonly language: string; readonly code: string }[];
  /** A complete, escaped `<figure>` a theme prints when no script or provider is available. */
  readonly html: string;
}

/** What a consumer needs to place and label an embed's frame accessibly. */
export interface ExampleFrame {
  /** The iframe `title`, which names the example. */
  readonly title: string;
  /** The iframe `tabindex`; `0` keeps the frame in the keyboard order. */
  readonly tabIndex: 0;
  /** The iframe `allow` value. */
  readonly allow: "fullscreen";
}

/** A positioned runtime failure, so a reader can find the line that failed. */
export interface ExampleError {
  readonly code: string;
  readonly message: string;
  readonly pos: SourcePos;
}

/**
 * One interactive example on a page: the public renderer payload. It carries the pinned runtime and dependencies, the
 * content-addressed files, both provider payloads, and the static fallback. A theme renders it; the engine never loads
 * a provider or a script for it.
 */
export interface InteractiveExample {
  readonly version: 1;
  readonly name: string;
  readonly language: string;
  /** The entry file's path inside the example folder. */
  readonly entry: string;
  /** The state this build can vouch for. `loading` is a renderer state before the first script runs. */
  readonly state: ExampleState;
  /** Every state the renderer may show, so a consumer handles the whole set. */
  readonly states: readonly ExampleState[];
  readonly runtime: ExampleRuntime;
  /** Pinned dependency versions in name order. */
  readonly dependencies: Readonly<Record<string, string>>;
  /** The published files in path order. */
  readonly files: readonly ExampleSourceFile[];
  /** The file digests a host can check, in path order. */
  readonly assets: readonly ExampleAsset[];
  /** One payload per provider, in provider order. */
  readonly embeds: readonly ExampleEmbed[];
  readonly fallback: ExampleFallback;
  readonly frame: ExampleFrame;
  /** Where the page declared the example. */
  readonly source: SourcePos;
  /** Present when the last locked run failed, with the runtime's own source position when it printed one. */
  readonly error?: ExampleError;
  /** The sandbox receipt of the last locked run, when one was recorded. */
  readonly receipt?: SandboxReceipt;
}
