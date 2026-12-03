/**
 * The interactive playground manifest of one OpenAPI operation (#1863).
 *
 * It reuses the reference's operation model, so a page keeps the operation it already showed. The manifest adds the
 * fields a renderer needs to build a form, resolve a server, and describe a response, and it is versioned by
 * {@link PLAYGROUND_CONTRACT_VERSION}. It holds descriptors only: no credential, no environment value, and no network
 * call is part of a build.
 */
import { createHash } from "node:crypto";
import type {
  PlaygroundBody,
  PlaygroundBodyView,
  PlaygroundCodeSample,
  PlaygroundCredential,
  PlaygroundDownload,
  PlaygroundExecution,
  PlaygroundFailure,
  PlaygroundFormBody,
  PlaygroundFormField,
  PlaygroundInput,
  PlaygroundLanguage,
  PlaygroundLimits,
  PlaygroundManifest,
  PlaygroundMediaType,
  PlaygroundOperation,
  PlaygroundOutcome,
  PlaygroundParameter,
  PlaygroundProblem,
  PlaygroundRequest,
  PlaygroundRequestResult,
  PlaygroundResponse,
  PlaygroundResponseView,
  PlaygroundSchema,
  PlaygroundSecurity,
  PlaygroundSecurityChoice,
  PlaygroundServer,
  PlaygroundServerChoice,
  PlaygroundServerResult,
  PlaygroundServerSelection,
  PlaygroundStatus,
  PlaygroundTransport,
  PlaygroundValue,
  PlaygroundView,
  PlaygroundViewInput,
} from "../contracts/render.ts";
import { PLAYGROUND_CONTRACT_VERSION } from "../contracts/version.ts";
import type { ApiMediaType, ApiOperation, ApiSchema, ApiSecurity, ApiServer } from "./read.ts";

/** A form label from a field name: delimiters become spaces and each word starts with a capital. */
export function playgroundLabel(name: string): string {
  const words = name
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .split(/[^A-Za-z0-9]+/)
    .filter((word) => word !== "");
  const label = words.join(" ");
  return label === "" ? name : label[0]!.toUpperCase() + label.slice(1);
}

/** The schema as the playground validates it. */
function schemaOf(schema: ApiSchema): PlaygroundSchema {
  return {
    ...(schema.type === undefined ? {} : { type: schema.type }),
    ...(schema.format === undefined ? {} : { format: schema.format }),
    ...(schema.description === undefined ? {} : { description: schema.description }),
    ...(schema.enum === undefined ? {} : { enum: schema.enum }),
    ...(schema.default === undefined ? {} : { default: schema.default }),
    ...(schema.minimum === undefined ? {} : { minimum: schema.minimum }),
    ...(schema.maximum === undefined ? {} : { maximum: schema.maximum }),
    ...(schema.minLength === undefined ? {} : { minLength: schema.minLength }),
    ...(schema.maxLength === undefined ? {} : { maxLength: schema.maxLength }),
    ...(schema.pattern === undefined ? {} : { pattern: schema.pattern }),
    required: schema.required,
    properties: schema.properties.map((property) => ({ name: property.name, schema: schemaOf(property.schema) })),
    ...(schema.items === undefined ? {} : { items: schemaOf(schema.items) }),
    ...(schema.additionalProperties === undefined
      ? {}
      : {
          additionalProperties:
            typeof schema.additionalProperties === "boolean"
              ? schema.additionalProperties
              : schemaOf(schema.additionalProperties),
        }),
  };
}

/** One media type, with its schema when it declares one. */
function mediaOf(media: ApiMediaType): PlaygroundMediaType {
  return { type: media.type, ...(media.schema === undefined ? {} : { schema: schemaOf(media.schema) }) };
}

/** The body the renderer offers. */
function bodyOf(operation: ApiOperation): PlaygroundBody | undefined {
  const body = operation.requestBody;
  if (body === undefined) return undefined;
  return {
    required: body.required,
    ...(body.description === undefined ? {} : { description: body.description }),
    content: body.content.map(mediaOf),
  };
}

/** One form field per declared parameter, in the reference's order (path, query, header, cookie), each with a label. */
function parameterOf(parameter: ApiOperation["parameters"][number]): PlaygroundParameter {
  return {
    name: parameter.name,
    in: parameter.in,
    required: parameter.required,
    deprecated: parameter.deprecated,
    label: playgroundLabel(parameter.name),
    ...(parameter.description === undefined ? {} : { description: parameter.description }),
    schema: schemaOf(parameter.schema),
  };
}

/** One response, joining its status and description to the media types it declares. */
function responseOf(response: ApiOperation["responses"][number]): PlaygroundResponse {
  return { status: response.status, description: response.description, content: response.content.map(mediaOf) };
}

/** One server, keeping its URL template and the variables a caller resolves at run time. */
function serverOf(server: ApiServer): PlaygroundServer {
  return {
    url: server.url,
    ...(server.description === undefined ? {} : { description: server.description }),
    variables: server.variables.map((variable) => ({
      name: variable.name,
      ...(variable.default === undefined ? {} : { default: variable.default }),
      ...(variable.values === undefined ? {} : { values: variable.values }),
      ...(variable.description === undefined ? {} : { description: variable.description }),
    })),
  };
}

/** One security scheme as a descriptor: name, kind, location, and URLs, never a secret. */
function securityOf(security: ApiSecurity): PlaygroundSecurity {
  return {
    scheme: security.name,
    kind: security.kind,
    ...(security.in === undefined ? {} : { in: security.in }),
    ...(security.field === undefined ? {} : { field: security.field }),
    scopes: security.scopes,
    ...(security.authorizationUrl === undefined ? {} : { authorizationUrl: security.authorizationUrl }),
    ...(security.tokenUrl === undefined ? {} : { tokenUrl: security.tokenUrl }),
    ...(security.openIdConnectUrl === undefined ? {} : { openIdConnectUrl: security.openIdConnectUrl }),
  };
}

/** The operation a playground describes, without the page's own text. */
function operationOf(operation: ApiOperation): PlaygroundOperation {
  return {
    id: operation.id,
    method: operation.method,
    path: operation.path,
    url: operation.url,
    title: operation.title,
    ...(operation.description === undefined ? {} : { description: operation.description }),
    deprecated: operation.deprecated,
  };
}

/**
 * Builds the versioned interactive view of `operation` from the reference model. Every list keeps the model's order,
 * so the same document gives the same manifest.
 */
export function buildPlaygroundManifest(operation: ApiOperation): PlaygroundManifest {
  const body = bodyOf(operation);
  return {
    version: PLAYGROUND_CONTRACT_VERSION,
    operation: operationOf(operation),
    servers: operation.servers.map(serverOf),
    parameters: operation.parameters.map(parameterOf),
    ...(body === undefined ? {} : { body }),
    responses: operation.responses.map(responseOf),
    security: operation.security.map(securityOf),
  };
}

/** The stable id of a parameter's form field and problems. */
export function playgroundFieldKey(parameter: Pick<PlaygroundParameter, "in" | "name">): string {
  return `${parameter.in}:${parameter.name}`;
}
/** The body's field id. */
export const PLAYGROUND_BODY_FIELD = "body";

function problem(code: string, field: string, message: string): PlaygroundProblem {
  return { code, field, message };
}

function schemaTypes(schema: PlaygroundSchema): readonly string[] {
  if (typeof schema.type === "string") return [schema.type];
  return schema.type ?? [];
}

function isJsonObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function matchesType(type: string, value: unknown): boolean {
  switch (type) {
    case "string":
      return typeof value === "string";
    case "integer":
      return typeof value === "number" && Number.isInteger(value);
    case "number":
      return typeof value === "number" && Number.isFinite(value);
    case "boolean":
      return typeof value === "boolean";
    case "array":
      return Array.isArray(value);
    case "object":
      return isJsonObject(value);
    case "null":
      return value === null;
    default:
      return true;
  }
}

/** The enum values compared as JSON, so `1` and `"1"` stay different. */
function isAllowedValue(schema: PlaygroundSchema, value: unknown): boolean {
  if (schema.enum === undefined) return true;
  const serialized = JSON.stringify(value);
  return schema.enum.some((allowed) => JSON.stringify(allowed) === serialized);
}

/** A submitted text as the schema's scalar type, or `undefined` when it is not that type. */
function coerceScalar(text: string, schema: PlaygroundSchema): string | number | boolean | undefined {
  const types = schemaTypes(schema);
  if (types.includes("integer")) {
    return /^-?\d+$/.test(text) ? Number(text) : undefined;
  }
  if (types.includes("number")) {
    if (text.trim() === "") return undefined;
    const value = Number(text);
    return Number.isFinite(value) ? value : undefined;
  }
  if (types.includes("boolean")) {
    return text === "true" ? true : text === "false" ? false : undefined;
  }
  if (types.includes("string") || types.length === 0) return text;
  return undefined;
}

/** Checks one submitted scalar against its declared schema and records every failure at `field`. */
function checkScalar(text: string, schema: PlaygroundSchema, label: string, field: string, problems: PlaygroundProblem[]): void {
  const value = coerceScalar(text, schema);
  if (value === undefined) {
    problems.push(problem("playground.type", field, `"${label}" is not ${schemaTypes(schema).join(" or ")}.`));
    return;
  }
  if (!isAllowedValue(schema, value)) {
    problems.push(problem("playground.enum", field, `"${label}" must be one of ${(schema.enum ?? []).map((item) => JSON.stringify(item)).join(", ")}.`));
  }
  if (typeof value === "number") {
    if (schema.minimum !== undefined && value < schema.minimum) {
      problems.push(problem("playground.minimum", field, `"${label}" must be at least ${schema.minimum}.`));
    }
    if (schema.maximum !== undefined && value > schema.maximum) {
      problems.push(problem("playground.maximum", field, `"${label}" must be at most ${schema.maximum}.`));
    }
  }
  if (typeof value === "string") {
    if (schema.minLength !== undefined && value.length < schema.minLength) {
      problems.push(problem("playground.min-length", field, `"${label}" must be at least ${schema.minLength} characters.`));
    }
    if (schema.maxLength !== undefined && value.length > schema.maxLength) {
      problems.push(problem("playground.max-length", field, `"${label}" must be at most ${schema.maxLength} characters.`));
    }
    if (schema.pattern !== undefined) {
      let matches = true;
      try {
        matches = new RegExp(schema.pattern, "u").test(value);
      } catch {
        matches = true;
      }
      if (!matches) problems.push(problem("playground.pattern", field, `"${label}" does not match ${schema.pattern}.`));
    }
  }
}

/** Checks a parsed body value against its schema, at `field` and below. */
export function checkPlaygroundValue(
  schema: PlaygroundSchema,
  value: unknown,
  field: string,
  problems: PlaygroundProblem[] = [],
): readonly PlaygroundProblem[] {
  const types = schemaTypes(schema);
  if (types.length > 0 && !types.some((type) => matchesType(type, value))) {
    problems.push(problem("playground.type", field, `The value must be ${types.join(" or ")}.`));
    return problems;
  }
  if (!isAllowedValue(schema, value)) {
    problems.push(problem("playground.enum", field, `The value must be one of ${(schema.enum ?? []).map((item) => JSON.stringify(item)).join(", ")}.`));
  }
  if (typeof value === "number") {
    if (schema.minimum !== undefined && value < schema.minimum) {
      problems.push(problem("playground.minimum", field, `The value must be at least ${schema.minimum}.`));
    }
    if (schema.maximum !== undefined && value > schema.maximum) {
      problems.push(problem("playground.maximum", field, `The value must be at most ${schema.maximum}.`));
    }
  }
  if (typeof value === "string") {
    if (schema.minLength !== undefined && value.length < schema.minLength) {
      problems.push(problem("playground.min-length", field, `The value must be at least ${schema.minLength} characters.`));
    }
    if (schema.maxLength !== undefined && value.length > schema.maxLength) {
      problems.push(problem("playground.max-length", field, `The value must be at most ${schema.maxLength} characters.`));
    }
    if (schema.pattern !== undefined) {
      try {
        if (!new RegExp(schema.pattern, "u").test(value)) {
          problems.push(problem("playground.pattern", field, `The value does not match ${schema.pattern}.`));
        }
      } catch {
        // A pattern the engine cannot compile is the document's problem, not the value's.
      }
    }
  }
  if (Array.isArray(value) && schema.items !== undefined) {
    for (const [index, item] of value.entries()) {
      checkPlaygroundValue(schema.items, item, `${field}[${index}]`, problems);
    }
  }
  if (isJsonObject(value)) {
    for (const required of schema.required) {
      if (!(required in value)) problems.push(problem("playground.required", `${field}.${required}`, `Property "${required}" is required.`));
    }
    for (const property of schema.properties) {
      if (property.name in value) checkPlaygroundValue(property.schema, value[property.name], `${field}.${property.name}`, problems);
    }
    if (schema.additionalProperties === false) {
      const declared = new Set(schema.properties.map((property) => property.name));
      for (const name of Object.keys(value)) {
        if (!declared.has(name)) problems.push(problem("playground.unknown-field", `${field}.${name}`, `Property "${name}" is not declared.`));
      }
    }
  }
  return problems;
}

function byCodePoint(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** The URL with every `{name}` path variable replaced and the query parameters appended, in name order. */
function urlOf(server: string, path: string, parameters: readonly PlaygroundParameter[], fields: Readonly<Record<string, string>>): string {
  const base = server.endsWith("/") ? server.slice(0, -1) : server;
  const route = path.replace(/\{([^}]+)\}/g, (whole, name: string) => {
    const value = fields[`path:${name}`];
    return value === undefined ? whole : encodeURIComponent(value);
  });
  const query = parameters
    .filter((parameter) => parameter.in === "query" && fields[`query:${parameter.name}`] !== undefined)
    .map((parameter): [string, string] => [parameter.name, fields[`query:${parameter.name}`]!])
    .sort(([a], [b]) => byCodePoint(a, b))
    .map(([name, value]) => `${encodeURIComponent(name)}=${encodeURIComponent(value)}`);
  return `${base}${route}${query.length === 0 ? "" : `?${query.join("&")}`}`;
}

/**
 * Builds one request from the manifest and the renderer's inputs. Declared parameters and the body are checked before
 * anything is sent: a missing, mistyped, out-of-range, or undeclared value yields a problem at its own field and no
 * request, so a host never sends a request the document does not describe.
 */
export function buildPlaygroundRequest(manifest: PlaygroundManifest, input: PlaygroundInput = {}): PlaygroundRequestResult {
  const problems: PlaygroundProblem[] = [];
  const fields = input.fields ?? {};
  const declared = new Set<string>();
  for (const parameter of manifest.parameters) {
    const key = playgroundFieldKey(parameter);
    declared.add(key);
    const text = fields[key];
    if (text === undefined || text === "") {
      if (parameter.required) problems.push(problem("playground.required", key, `"${parameter.label}" is required.`));
      continue;
    }
    checkScalar(text, parameter.schema, parameter.label, key, problems);
  }
  for (const key of Object.keys(fields)) {
    if (!declared.has(key)) problems.push(problem("playground.unknown-field", key, `"${key}" is not a declared field.`));
  }

  const credentials: PlaygroundCredential[] = [];
  const schemes = new Map(manifest.security.map((security) => [security.scheme, security]));
  for (const [scheme, value] of Object.entries(input.credentials ?? {})) {
    const security = schemes.get(scheme);
    if (security === undefined) {
      problems.push(problem("playground.unknown-credential", `security:${scheme}`, `"${scheme}" is not a declared security scheme.`));
      continue;
    }
    if (value === "") continue;
    credentials.push({
      scheme,
      kind: security.kind,
      ...(security.in === undefined ? {} : { in: security.in }),
      ...(security.field === undefined ? {} : { field: security.field }),
      value,
    });
  }

  let body = input.body;
  let contentType = input.contentType;
  if (manifest.body !== undefined) {
    const media = manifest.body;
    if (body === undefined || body.trim() === "") {
      if (media.required) problems.push(problem("playground.required", PLAYGROUND_BODY_FIELD, "The request body is required."));
      body = undefined;
      contentType = undefined;
    } else {
      const type = contentType ?? media.content[0]?.type;
      contentType = type;
      const declaredMedia = type === undefined ? undefined : media.content.find((entry) => entry.type === type);
      if (declaredMedia === undefined) {
        problems.push(problem("playground.content-type", PLAYGROUND_BODY_FIELD, `"${type ?? ""}" is not a declared request type.`));
      } else if (type !== undefined && type.includes("json") && declaredMedia.schema !== undefined) {
        let parsed: unknown;
        try {
          parsed = JSON.parse(body);
        } catch {
          problems.push(problem("playground.body-json", PLAYGROUND_BODY_FIELD, "The request body is not valid JSON."));
          parsed = undefined;
        }
        if (parsed !== undefined) checkPlaygroundValue(declaredMedia.schema, parsed, PLAYGROUND_BODY_FIELD, problems);
      }
    }
  } else if (body !== undefined && body.trim() !== "") {
    problems.push(problem("playground.unknown-field", PLAYGROUND_BODY_FIELD, "The operation declares no request body."));
  }

  const server = input.server ?? manifest.servers[0]?.url;
  if (server === undefined || server === "") {
    problems.push(problem("playground.server", "", "Choose a server before sending."));
  }
  if (problems.length > 0 || server === undefined) return { problems };

  const headers: Record<string, string> = {};
  for (const parameter of manifest.parameters) {
    if (parameter.in !== "header") continue;
    const value = fields[`header:${parameter.name}`];
    if (value !== undefined && value !== "") headers[parameter.name] = value;
  }
  if (body !== undefined && contentType !== undefined) headers["Content-Type"] = contentType;
  const sortedHeaders: Record<string, string> = {};
  for (const name of Object.keys(headers).sort(byCodePoint)) sortedHeaders[name] = headers[name]!;

  const request: PlaygroundRequest = {
    method: manifest.operation.method,
    url: urlOf(server, manifest.operation.path, manifest.parameters, fields),
    headers: sortedHeaders,
    ...(body === undefined ? {} : { body }),
    ...(contentType === undefined ? {} : { contentType }),
    ...(credentials.length === 0 ? {} : { credentials }),
  };
  return { request, problems: [] };
}

/**
 * Attaches the submitted credentials to one request for the authorized send step, then drops the separate values. This
 * is the only function that puts a secret into a URL or header: a manifest, a code sample, and a message never see it.
 */
export function applyPlaygroundCredentials(request: PlaygroundRequest): PlaygroundRequest {
  const headers: Record<string, string> = { ...request.headers };
  const cookies: string[] = [];
  let url = request.url;
  for (const credential of request.credentials ?? []) {
    const field = credential.field ?? "X-API-Key";
    if (credential.kind === "apiKey") {
      if (credential.in === "query") {
        const parsed = new URL(url);
        parsed.searchParams.set(field, credential.value);
        url = parsed.toString();
      } else if (credential.in === "cookie") {
        cookies.push(`${field}=${credential.value}`);
      } else {
        headers[field] = credential.value;
      }
    } else if (credential.kind === "basic") {
      headers.Authorization = `Basic ${Buffer.from(credential.value, "utf8").toString("base64")}`;
    } else {
      headers.Authorization = `Bearer ${credential.value}`;
    }
  }
  if (cookies.length > 0) headers.Cookie = cookies.join("; ");
  const sorted: Record<string, string> = {};
  for (const name of Object.keys(headers).sort(byCodePoint)) sorted[name] = headers[name]!;
  const { credentials: _credentials, ...rest } = request;
  return { ...rest, url, headers: sorted };
}

/**
 * The request as a host may log it: credentials are dropped, every header value is replaced by `<redacted>`, and every
 * query value is replaced the same way. Log the built request or this result; never the applied one.
 */
export function redactPlaygroundRequest(request: PlaygroundRequest): PlaygroundRequest {
  const headers: Record<string, string> = {};
  for (const name of Object.keys(request.headers)) headers[name] = "<redacted>";
  let url = request.url;
  try {
    const parsed = new URL(url);
    for (const name of [...parsed.searchParams.keys()]) parsed.searchParams.set(name, "<redacted>");
    url = parsed.toString();
  } catch {
    // A relative URL is left as it is; no credential is in it unless a caller put one there.
  }
  const { credentials: _credentials, ...rest } = request;
  return { ...rest, url, headers };
}

/** The placeholder a scheme's sample shows in place of a credential. */
function credentialPlaceholder(credential: PlaygroundCredential): string {
  if (credential.kind === "apiKey") return "<API_KEY>";
  if (credential.kind === "basic") return "<BASIC_CREDENTIALS>";
  return "<BEARER_TOKEN>";
}

/** The request as a sample shows it: credentials become placeholders, all in memory and never the submitted value. */
function sampleRequest(request: PlaygroundRequest): { url: string; headers: readonly [string, string][]; body?: string } {
  const headers: Record<string, string> = { ...request.headers };
  const cookies: string[] = [];
  let url = request.url;
  for (const credential of request.credentials ?? []) {
    const field = credential.field ?? "X-API-Key";
    const placeholder = credentialPlaceholder(credential);
    if (credential.kind === "apiKey") {
      if (credential.in === "query") {
        url = `${url}${url.includes("?") ? "&" : "?"}${encodeURIComponent(field)}=${placeholder}`;
      } else if (credential.in === "cookie") {
        cookies.push(`${field}=${placeholder}`);
      } else {
        headers[field] = placeholder;
      }
    } else if (credential.kind === "basic") {
      headers.Authorization = `Basic ${placeholder}`;
    } else {
      headers.Authorization = `Bearer ${placeholder}`;
    }
  }
  if (cookies.length > 0) headers.Cookie = cookies.join("; ");
  return {
    url,
    headers: Object.keys(headers)
      .sort(byCodePoint)
      .map((name): [string, string] => [name, headers[name]!]),
    ...(request.body === undefined ? {} : { body: request.body }),
  };
}

/** A POSIX shell word: single quotes, with an embedded quote closed and reopened. */
function shellWord(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

function curlSample(url: string, method: string, headers: readonly [string, string][], body: string | undefined): string {
  const args = [`--request ${method.toUpperCase()}`, `--url ${shellWord(url)}`];
  for (const [name, value] of headers) args.push(`--header ${shellWord(`${name}: ${value}`)}`);
  if (body !== undefined) args.push(`--data ${shellWord(body)}`);
  return ["curl \\", ...args.map((argument, index) => `  ${argument}${index === args.length - 1 ? "" : " \\"}`)].join("\n");
}

function javascriptSample(url: string, method: string, headers: readonly [string, string][], body: string | undefined): string {
  const lines = [
    `const response = await fetch(${JSON.stringify(url)}, {`,
    `  method: ${JSON.stringify(method.toUpperCase())},`,
    "  headers: {",
    ...headers.map(([name, value], index) => `    ${JSON.stringify(name)}: ${JSON.stringify(value)}${index === headers.length - 1 ? "" : ","}`),
    "  }" + (body === undefined ? "" : ","),
    ...(body === undefined ? [] : [`  body: ${JSON.stringify(body)}`]),
    "});",
    "const result = await response.text();",
    "console.log(response.status, result);",
  ];
  return lines.join("\n");
}

function pythonSample(url: string, method: string, headers: readonly [string, string][], body: string | undefined): string {
  const lines = [
    "import urllib.request",
    "",
    "request = urllib.request.Request(",
    `    ${JSON.stringify(url)},`,
    `    method=${JSON.stringify(method.toUpperCase())},`,
    "    headers={",
    ...headers.map(([name, value], index) => `        ${JSON.stringify(name)}: ${JSON.stringify(value)}${index === headers.length - 1 ? "" : ","}`),
    "    }" + (body === undefined ? "" : ","),
    ...(body === undefined ? [] : [`    data=${JSON.stringify(body)}.encode("utf-8")`]),
    ")",
    "with urllib.request.urlopen(request) as response:",
    "    print(response.status)",
    "    print(response.read().decode(\"utf-8\"))",
  ];
  return lines.join("\n");
}

/**
 * Renders one request in the configured languages, most specific first in the order asked. Placeholder credentials are
 * written where a real one would travel, so a sample is runnable and still safe to copy into a page.
 */
export function renderPlaygroundCodeSamples(
  request: PlaygroundRequest,
  languages: readonly PlaygroundLanguage[] = ["curl"],
): readonly PlaygroundCodeSample[] {
  const sample = sampleRequest(request);
  const method = request.method.toUpperCase();
  return languages.map((language): PlaygroundCodeSample => {
    if (language === "curl") return { language, code: curlSample(sample.url, method, sample.headers, sample.body) };
    if (language === "javascript") return { language, code: javascriptSample(sample.url, method, sample.headers, sample.body) };
    return { language, code: pythonSample(sample.url, method, sample.headers, sample.body) };
  });
}

/**
 * Sends one explicit request through the host's adapter, attaching its credentials only for the call. The engine never
 * creates a transport, so a documentation build stays offline; a failure is returned, not thrown, for classification.
 */
export async function executePlaygroundRequest(
  request: PlaygroundRequest,
  transport: PlaygroundTransport,
): Promise<PlaygroundExecution> {
  const applied = applyPlaygroundCredentials(request);
  const started = performance.now();
  try {
    const response = await transport(applied);
    return { request, response, durationMs: response.durationMs ?? Math.round(performance.now() - started) };
  } catch (error) {
    return { request, error, durationMs: Math.round(performance.now() - started) };
  }
}

/** The variable's value: an explicit one, a `${NAME}` read from the environment, else the document's default. */
function serverVariableValue(
  name: string,
  declared: PlaygroundServer["variables"][number],
  selection: PlaygroundServerSelection,
  problems: PlaygroundProblem[],
): string | undefined {
  const field = `server:${name}`;
  let value = selection.values?.[name];
  if (value !== undefined) {
    const reference = /^\$\{([A-Za-z_][A-Za-z0-9_]*)\}$/.exec(value);
    if (reference !== null) {
      const fromEnvironment = selection.environment?.[reference[1]!];
      if (fromEnvironment === undefined) {
        problems.push(problem("playground.environment", field, `Environment value "${reference[1]}" is not set.`));
        return undefined;
      }
      value = fromEnvironment;
    }
  } else {
    value = declared.default;
  }
  if (value === undefined || value === "") {
    problems.push(problem("playground.server-variable", field, `Server variable "${name}" has no value.`));
    return undefined;
  }
  if (declared.values !== undefined && !declared.values.includes(value)) {
    problems.push(
      problem("playground.server-value", field, `Server variable "${name}" must be one of ${declared.values.join(", ")}.`),
    );
    return undefined;
  }
  return value;
}

/**
 * Resolves one manifest server's URL. Values come from the caller's explicit selection, from an environment declaration
 * such as `${PET_REGION}`, or from the document's default; a value outside the declared set is refused. This is a host
 * runtime step: the build only ever writes the template and its public defaults.
 */
export function resolvePlaygroundServer(
  manifest: PlaygroundManifest,
  selection: PlaygroundServerSelection = {},
): PlaygroundServerResult {
  const index = selection.index ?? 0;
  const server = manifest.servers[index];
  const problems: PlaygroundProblem[] = [];
  if (server === undefined || !Number.isInteger(index) || index < 0) {
    return { problems: [problem("playground.server", "", "Choose one of the declared servers.")] };
  }
  const url = server.url.replace(/\{([^}]+)\}/g, (whole, name: string) => {
    const declared = server.variables.find((variable) => variable.name === name);
    if (declared === undefined) return whole;
    const value = serverVariableValue(name, declared, selection, problems);
    return value === undefined ? whole : encodeURIComponent(value);
  });
  if (problems.length > 0 || /\{[^}]+\}/.test(url)) return { problems };
  return { url, problems: [] };
}

/** The declared response a status selects: an exact code, a range such as `2XX`, else `default`. */
export function declaredPlaygroundResponse(manifest: PlaygroundManifest, status: number): PlaygroundResponse | undefined {
  const exact = String(status);
  const range = `${Math.floor(status / 100)}XX`;
  return (
    manifest.responses.find((response) => response.status === exact) ??
    manifest.responses.find((response) => response.status.toUpperCase() === range) ??
    manifest.responses.find((response) => response.status === "default")
  );
}

/** One header's value without case sensitivity. */
function headerValue(headers: Readonly<Record<string, string>> | undefined, name: string): string | undefined {
  if (headers === undefined) return undefined;
  const wanted = name.toLowerCase();
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === wanted) return value;
  }
  return undefined;
}

function failureOutcome(
  kind: PlaygroundFailure["kind"],
  code: string,
  message: string,
  retryable: boolean,
  problems: readonly PlaygroundProblem[] = [],
): PlaygroundOutcome {
  return { ok: false, failure: { kind, code, message, retryable, ...(problems.length === 0 ? {} : { problems }) }, problems };
}

/**
 * Names a thrown adapter error. CORS, a dropped network, a timeout, and an unknown failure stay distinguishable by code,
 * so a renderer can explain the next step and never reports a failed call as a successful one.
 */
export function classifyPlaygroundError(error: unknown): PlaygroundFailure {
  const name = error instanceof Error ? error.name : "";
  const message = error instanceof Error ? error.message : String(error);
  if (/cors|cross-origin|access-control/i.test(message)) {
    return { kind: "cors", code: "playground.error.cors", message: "The server did not allow this origin (CORS).", retryable: false };
  }
  if (name === "AbortError" || /timeout|timed out|aborted/i.test(message)) {
    return { kind: "timeout", code: "playground.error.timeout", message: "The request timed out before a response arrived.", retryable: true };
  }
  if (error instanceof TypeError || /fetch|network|socket|ECONN|ENOTFOUND|offline|connection/i.test(message)) {
    return { kind: "network", code: "playground.error.network", message: "The server could not be reached over the network.", retryable: true };
  }
  return { kind: "unknown", code: "playground.error.unknown", message: `The request failed: ${message}`, retryable: false };
}

function bodyText(body: string | Uint8Array | undefined): string {
  if (body === undefined) return "";
  return typeof body === "string" ? body : new TextDecoder().decode(body);
}

/** The body's bytes, so a size cap counts UTF-8 bytes whatever form the adapter returned. */
function bodyBytes(body: string | Uint8Array | undefined): Uint8Array {
  if (body === undefined) return new Uint8Array();
  return typeof body === "string" ? new TextEncoder().encode(body) : body;
}

const DEFAULT_TEXT_LIMIT = 1_048_576;
const DEFAULT_BINARY_LIMIT = 8_388_608;

/** True when the media type is bytes rather than text: images, archives, PDFs, audio, video, and opaque streams. */
function isBinaryMedia(mediaType: string): boolean {
  const type = mediaType.toLowerCase();
  return !(type.startsWith("text/") || type.includes("json") || type.includes("xml") || type === "application/javascript" || type === "application/x-www-form-urlencoded");
}

/** The file extension a download uses: the subtype, with the common aliases made readable. */
function downloadExtension(mediaType: string): string {
  const subtype = mediaType.split("/")[1]?.split("+")[0] ?? "bin";
  const aliases: Readonly<Record<string, string>> = { "octet-stream": "bin", plain: "txt", jpeg: "jpg" };
  return (aliases[subtype] ?? subtype).replace(/[^a-z0-9]/g, "") || "bin";
}

/** A safe download descriptor: a sanitized name, the exact size, and the digest of the bytes. */
function downloadOf(manifest: PlaygroundManifest, mediaType: string, bytes: Uint8Array): PlaygroundDownload {
  const base = manifest.operation.id.replace(/[^A-Za-z0-9._-]/g, "-") || "response";
  return {
    filename: `${base}.${downloadExtension(mediaType)}`,
    mediaType,
    size: bytes.byteLength,
    sha256: createHash("sha256").update(bytes).digest("hex"),
  };
}

function sortedHeaderList(headers: Readonly<Record<string, string>> | undefined): readonly (readonly [string, string])[] {
  if (headers === undefined) return [];
  return Object.keys(headers)
    .sort(byCodePoint)
    .map((name): readonly [string, string] => [name, headers[name]!]);
}

/**
 * Evaluates one adapter call against the operation's declared responses. A status the document does not declare, a media
 * type it does not describe, a body that fails its schema, or a body over the size cap is a failure; only a response
 * that matches the declaration is reported as a valid result. A binary body becomes a download descriptor, never bytes
 * in the view.
 */
export function evaluatePlaygroundExecution(
  manifest: PlaygroundManifest,
  execution: PlaygroundExecution,
  limits: PlaygroundLimits = {},
): PlaygroundOutcome {
  if (execution.error !== undefined) {
    const failure = classifyPlaygroundError(execution.error);
    return { ok: false, failure, problems: failure.problems ?? [] };
  }
  const response = execution.response;
  if (response === undefined) {
    return failureOutcome("network", "playground.error.network", "The adapter returned no response.", true);
  }
  const declared = declaredPlaygroundResponse(manifest, response.status);
  if (declared === undefined) {
    return failureOutcome("status", "playground.error.status", `Status ${response.status} is not declared for this operation.`, false);
  }
  const contentType = (headerValue(response.headers, "content-type") ?? "").split(";")[0]!.trim().toLowerCase();
  const bytes = bodyBytes(response.body);
  const text = bodyText(response.body);
  const view = { status: response.status, declaredStatus: declared.status, mediaType: contentType, headers: sortedHeaderList(response.headers), durationMs: execution.durationMs };
  if (declared.content.length === 0) {
    return text === ""
      ? { ok: true, problems: [], response: { ...view, body: { kind: "empty" } } }
      : failureOutcome("media-type", "playground.error.media-type", `The response declares no content, but sent ${contentType || "a body"}.`, false);
  }
  const media = declared.content.find((entry) => entry.type.toLowerCase() === contentType);
  if (media === undefined) {
    return failureOutcome(
      "media-type",
      "playground.error.media-type",
      `The response type ${contentType || "(none)"} is not declared; expected ${declared.content.map((entry) => entry.type).join(", ")}.`,
      false,
    );
  }
  const binary = isBinaryMedia(media.type);
  const limit = binary ? (limits.binaryBytes ?? DEFAULT_BINARY_LIMIT) : (limits.textBytes ?? DEFAULT_TEXT_LIMIT);
  if (bytes.byteLength > limit) {
    return failureOutcome(
      "size",
      "playground.error.size",
      `The response is ${bytes.byteLength} bytes, over the ${limit}-byte ${binary ? "binary" : "text"} limit.`,
      false,
    );
  }
  let parsed: PlaygroundValue | undefined;
  const isJson = media.type.includes("json");
  if (isJson && media.schema !== undefined) {
    try {
      parsed = JSON.parse(text) as PlaygroundValue;
    } catch {
      return failureOutcome("schema", "playground.error.schema", "The response body is not valid JSON.", false);
    }
    const problems = checkPlaygroundValue(media.schema, parsed, "response");
    if (problems.length > 0) {
      return failureOutcome(
        "schema",
        "playground.error.schema",
        `The response does not match the declared schema: ${problems[0]!.message}`,
        false,
        problems,
      );
    }
  }
  const body: PlaygroundBodyView = binary
    ? bytes.byteLength === 0
      ? { kind: "empty" }
      : { kind: "binary", download: downloadOf(manifest, media.type, bytes) }
    : isJson && parsed !== undefined
      ? { kind: "json", value: parsed }
      : text === ""
        ? { kind: "empty" }
        : { kind: "text", value: text };
  return { ok: true, problems: [], response: { ...view, body } };
}

/** A stable element id from a prefix and a field key. */
function elementId(prefix: string, value: string): string {
  return `playground-${prefix}-${value.replace(/[^A-Za-z0-9_-]+/g, "-")}`;
}

/** The messages a field's problems carry, including problems on a body property. */
function messagesFor(field: string, problems: readonly PlaygroundProblem[]): readonly string[] {
  return problems
    .filter((item) => item.field === field || item.field.startsWith(`${field}.`) || item.field.startsWith(`${field}[`))
    .map((item) => item.message);
}

/** The status line, always with text; the tone only reinforces it. */
function statusOf(input: PlaygroundViewInput): PlaygroundStatus {
  if (input.running === true) return { state: "running", text: "Sending the request…", tone: "neutral" };
  const problems = input.problems ?? [];
  if (problems.length > 0) {
    return {
      state: "invalid",
      text: `Fix ${problems.length} ${problems.length === 1 ? "problem" : "problems"} before sending.`,
      tone: "danger",
    };
  }
  const outcome = input.outcome;
  if (outcome === undefined) return { state: "idle", text: "Not sent yet.", tone: "neutral" };
  if (outcome.ok) {
    const status = outcome.response?.status;
    return {
      state: "success",
      text: status === undefined ? "The request succeeded." : `The response matched status ${status}.`,
      tone: "success",
    };
  }
  const failure = outcome.failure;
  return {
    state: "error",
    text: failure?.message ?? "The request failed.",
    tone: "danger",
    ...(failure === undefined ? {} : { code: failure.code }),
  };
}

/**
 * Builds the accessible form and result data: every control has an id, a label, and the ids that describe it, every
 * problem is attached to its field, and the status is always text. The order of `fields` is the tab order a renderer
 * follows, so a control is reachable without a mouse and the status is readable without color.
 */
export function buildPlaygroundView(manifest: PlaygroundManifest, input: PlaygroundViewInput = {}): PlaygroundView {
  const problems = input.problems ?? [];
  const values = input.values ?? {};
  const fields: PlaygroundFormField[] = manifest.parameters.map((parameter) => {
    const key = playgroundFieldKey(parameter);
    const errors = messagesFor(key, problems);
    const hintId = parameter.description === undefined ? undefined : elementId("hint", key);
    return {
      id: elementId("field", `${parameter.in}-${parameter.name}`),
      key,
      label: parameter.label,
      parameter,
      value: values[key] ?? "",
      required: parameter.required,
      errorId: elementId("error", key),
      ...(hintId === undefined ? {} : { hintId }),
      describedBy: [...(hintId === undefined ? [] : [hintId]), ...(errors.length === 0 ? [] : [elementId("error", key)])],
      errors,
    };
  });
  let body: PlaygroundFormBody | undefined;
  if (manifest.body !== undefined) {
    const errors = messagesFor(PLAYGROUND_BODY_FIELD, problems);
    const hintId = manifest.body.description === undefined ? undefined : elementId("hint", PLAYGROUND_BODY_FIELD);
    body = {
      id: elementId("field", PLAYGROUND_BODY_FIELD),
      label: "Request body",
      value: input.body ?? "",
      ...(input.contentType === undefined ? {} : { contentType: input.contentType }),
      required: manifest.body.required,
      errorId: elementId("error", PLAYGROUND_BODY_FIELD),
      ...(hintId === undefined ? {} : { hintId }),
      describedBy: [...(hintId === undefined ? [] : [hintId]), ...(errors.length === 0 ? [] : [elementId("error", PLAYGROUND_BODY_FIELD)])],
      errors,
    };
  }
  const selected = input.serverIndex ?? 0;
  return {
    version: PLAYGROUND_CONTRACT_VERSION,
    title: manifest.operation.title,
    fields,
    ...(body === undefined ? {} : { body }),
    servers: manifest.servers.map((server, index) => ({
      index,
      label: server.description ?? server.url,
      url: server.url,
      selected: index === selected,
    })),
    security: manifest.security.map((security) => ({
      scheme: security.scheme,
      label: playgroundLabel(security.scheme),
      kind: security.kind,
      ...(security.in === undefined ? {} : { in: security.in }),
      ...(security.field === undefined ? {} : { field: security.field }),
      scopes: security.scopes,
    })),
    status: statusOf(input),
    ...(input.outcome?.response === undefined ? {} : { response: input.outcome.response }),
  };
}

