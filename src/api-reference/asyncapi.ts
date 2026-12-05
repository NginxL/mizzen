/**
 * Reads one pinned AsyncAPI 2.x or 3.0 document into a deterministic model for reference pages and surface discovery.
 * Every `$ref` must be a local JSON pointer (`#/...`); unresolved, external, or cyclic references report positioned
 * diagnostics and yield no document.
 */
import { LineCounter, parseDocument, type Node } from "yaml";
import type { Diagnostic, Severity, SourcePos } from "../contracts/index.ts";
import { byCodePoint } from "../surface/contract.ts";
import type { ApiSchema, ApiServerVariable, Json } from "./read.ts";

/** One server in an AsyncAPI document. */
export interface AsyncApiServer {
  readonly name: string;
  readonly url: string;
  readonly protocol: string;
  readonly protocolVersion?: string;
  readonly description?: string;
  readonly variables: readonly ApiServerVariable[];
  readonly source: SourcePos;
}

/** One message in an AsyncAPI document, with payload and header schemas resolved. */
export interface AsyncApiMessage {
  readonly id: string;
  readonly name: string;
  readonly title?: string;
  readonly summary?: string;
  readonly description?: string;
  readonly contentType?: string;
  readonly payload?: ApiSchema;
  readonly headers?: ApiSchema;
  readonly source: SourcePos;
}

/** One channel in an AsyncAPI document. */
export interface AsyncApiChannel {
  readonly id: string;
  readonly address: string;
  readonly title?: string;
  readonly summary?: string;
  readonly description?: string;
  readonly servers: readonly string[];
  readonly messages: readonly AsyncApiMessage[];
  readonly source: SourcePos;
}

/** One operation in an AsyncAPI document. */
export interface AsyncApiOperation {
  readonly id: string;
  readonly action: "send" | "receive";
  readonly channel: string;
  readonly address: string;
  readonly url: string;
  readonly title: string;
  readonly summary?: string;
  readonly description?: string;
  readonly tags: readonly string[];
  readonly deprecated: boolean;
  readonly servers: readonly AsyncApiServer[];
  readonly messages: readonly AsyncApiMessage[];
  readonly source: SourcePos;
}

/** A read AsyncAPI 2.x or 3.0 document. */
export interface AsyncApiDocument {
  readonly asyncapi: string;
  readonly title: string;
  readonly version: string;
  readonly description?: string;
  readonly defaultContentType?: string;
  readonly servers: readonly AsyncApiServer[];
  readonly channels: readonly AsyncApiChannel[];
  readonly messages: readonly AsyncApiMessage[];
  readonly operations: readonly AsyncApiOperation[];
}

/** What {@link readAsyncApiReference} returns. */
export interface AsyncApiReadResult {
  readonly document?: AsyncApiDocument;
  readonly diagnostics: readonly Diagnostic[];
}

type Path = readonly string[];

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function decodePointer(raw: string): string | undefined {
  try {
    return decodeURIComponent(raw).replace(/~1/g, "/").replace(/~0/g, "~");
  } catch {
    return undefined;
  }
}

function isJsonSchemaFormat(format: unknown): boolean {
  if (typeof format !== "string") return true;
  return /^application\/(?:vnd\.aai\.asyncapi(?:\+json|\+yaml)?|schema(?:\+json|\+yaml)?|json)/i.test(format);
}

function variablesOf(raw: unknown): ApiServerVariable[] {
  if (!isObject(raw)) return [];
  const out: ApiServerVariable[] = [];
  for (const [name, variable] of Object.entries(raw)) {
    if (!isObject(variable)) continue;
    const values = Array.isArray(variable.enum)
      ? variable.enum.filter((value): value is string => typeof value === "string").sort(byCodePoint)
      : undefined;
    out.push({
      name,
      ...(typeof variable.default === "string" ? { default: variable.default } : {}),
      ...(values === undefined ? {} : { values }),
      ...(typeof variable.description === "string" ? { description: variable.description } : {}),
    });
  }
  return out.sort((a, b) => byCodePoint(a.name, b.name));
}

function tagsOf(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const names: string[] = [];
  for (const tag of raw) {
    if (typeof tag === "string") names.push(tag);
    else if (isObject(tag) && typeof tag.name === "string") names.push(tag.name);
  }
  return [...new Set(names)].sort(byCodePoint);
}

/**
 * Reads an AsyncAPI 2.x or 3.0 document. `file` is the path diagnostics name and `path` is the site path the
 * reference pages live under. Any error yields no `document`.
 */
export function readAsyncApiReference(text: string, file: string, path = "/reference/"): AsyncApiReadResult {
  const source = text.startsWith("\uFEFF") ? text.slice(1) : text;
  const lines = new LineCounter();
  const doc = parseDocument(source, { lineCounter: lines });
  const diagnostics: Diagnostic[] = [];
  const fallbackPos: SourcePos = { file, line: 1, column: 1, endLine: 1, endColumn: 1 };

  const posOf = (at: Path): SourcePos | undefined => {
    const node = at.length === 0 ? doc.contents : doc.getIn(at as string[], true);
    const range = (node as Node | null | undefined)?.range;
    if (range === null || range === undefined) return undefined;
    const start = lines.linePos(range[0]);
    const end = lines.linePos(Math.max(range[0], (range[2] ?? range[1]) - 1));
    return { file, line: start.line, column: start.col, endLine: end.line, endColumn: end.col };
  };

  const report = (id: string, severity: Severity, message: string, at: Path, help?: string): void => {
    const pos = posOf(at) ?? fallbackPos;
    diagnostics.push({ id, severity, message, pos, ...(help === undefined ? {} : { help }) });
  };

  if (doc.errors.length > 0) {
    for (const error of doc.errors) {
      const start = error.linePos?.[0];
      diagnostics.push({
        id: "asyncapi.input",
        severity: "error",
        message: `The AsyncAPI source "${file}" is not valid YAML or JSON: ${error.message.split("\n")[0]}`,
        pos: { file, line: start?.line ?? 1, column: start?.col ?? 1, endLine: start?.line ?? 1, endColumn: start?.col ?? 1 },
      });
    }
    return { diagnostics };
  }

  const root: unknown = doc.toJS();
  if (!isObject(root)) {
    report("asyncapi.input", "error", `The AsyncAPI source "${file}" is not a YAML or JSON object.`, []);
    return { diagnostics };
  }

  const declared = typeof root.asyncapi === "string" ? root.asyncapi : "";
  const isV3 = /^3\.0\.\d+$/.test(declared);
  const isV2 = /^2\.[0-6]\.\d+$/.test(declared);
  if (!isV3 && !isV2) {
    report(
      "asyncapi.unsupported-version",
      "error",
      `The AsyncAPI source "${file}" declares AsyncAPI "${declared}", which this version does not read.`,
      root.asyncapi === undefined ? [] : ["asyncapi"],
      "Use an AsyncAPI 3.0 or 2.0–2.6 document.",
    );
    return { diagnostics };
  }

  const info = isObject(root.info) ? root.info : undefined;
  const title = typeof info?.title === "string" && info.title.trim() !== "" ? info.title : undefined;
  const version = typeof info?.version === "string" && info.version.trim() !== "" ? info.version : undefined;
  if (title === undefined || version === undefined || !isObject(root.channels)) {
    report("asyncapi.input", "error", `The AsyncAPI source "${file}" needs info.title, info.version, and channels.`, []);
    return { diagnostics };
  }

  const targetOf = (ref: string): "external" | "missing" | { readonly value: unknown; readonly path: Path } => {
    if (!ref.startsWith("#/")) return "external";
    const pointer: string[] = [];
    for (const segment of ref.slice(2).split("/")) {
      const decoded = decodePointer(segment);
      if (decoded === undefined) return "missing";
      pointer.push(decoded);
    }
    let current: unknown = root;
    for (const segment of pointer) {
      if (Array.isArray(current)) {
        if (!/^\d+$/.test(segment)) return "missing";
        current = current[Number(segment)];
      } else if (isObject(current)) {
        current = current[segment];
      } else {
        return "missing";
      }
      if (current === undefined) return "missing";
    }
    return { value: current, path: pointer };
  };

  const resolveObject = (value: unknown, at: Path, label: string): { readonly value: Record<string, unknown>; readonly path: Path } | undefined => {
    if (!isObject(value)) {
      report("asyncapi.input", "error", `Expected a ${label} object in "${file}".`, at);
      return undefined;
    }
    let current: Record<string, unknown> = value;
    let currentPath = at;
    const seen = new Set<string>();
    while (typeof current.$ref === "string") {
      const ref = current.$ref;
      const refPath = [...currentPath, "$ref"];
      const target = targetOf(ref);
      if (target === "external") {
        report("asyncapi.reference-external", "error", `The $ref "${ref}" in "${file}" is not a local JSON pointer; external references are never read.`, refPath);
        return undefined;
      }
      if (target === "missing") {
        report("asyncapi.reference-missing", "error", `The $ref "${ref}" in "${file}" points to nothing.`, refPath);
        return undefined;
      }
      const key = JSON.stringify(target.path);
      if (seen.has(key)) {
        report("asyncapi.reference-cycle", "error", `The $ref "${ref}" in "${file}" forms a cycle.`, refPath);
        return undefined;
      }
      seen.add(key);
      if (!isObject(target.value)) {
        report("asyncapi.input", "error", `The $ref "${ref}" in "${file}" does not point to a ${label} object.`, refPath);
        return undefined;
      }
      current = target.value;
      currentPath = target.path;
    }
    return { value: current, path: currentPath };
  };

  const activeSchemas = new Set<string>();
  const schemaOf = (raw: unknown, at: Path): ApiSchema | undefined => {
    if (raw === undefined) return undefined;
    const resolved = resolveObject(raw, at, "schema");
    if (resolved === undefined) return undefined;
    const key = JSON.stringify(resolved.path);
    if (activeSchemas.has(key)) return { description: "(recursive schema)", required: [], properties: [] };
    activeSchemas.add(key);
    try {
      const s = resolved.value;
      const p = resolved.path;
      const properties: { readonly name: string; readonly schema: ApiSchema }[] = [];
      if (isObject(s.properties)) {
        for (const name of Object.keys(s.properties).sort(byCodePoint)) {
          const prop = schemaOf(s.properties[name], [...p, "properties", name]);
          if (prop !== undefined) properties.push({ name, schema: prop });
        }
      }
      const required = Array.isArray(s.required)
        ? s.required.filter((item): item is string => typeof item === "string").sort(byCodePoint)
        : [];
      const items = s.items === undefined ? undefined : schemaOf(s.items, [...p, "items"]);
      const additionalProperties = typeof s.additionalProperties === "boolean"
        ? s.additionalProperties
        : isObject(s.additionalProperties)
          ? schemaOf(s.additionalProperties, [...p, "additionalProperties"])
          : undefined;
      const type = typeof s.type === "string"
        ? s.type
        : Array.isArray(s.type) && s.type.every((item): item is string => typeof item === "string")
          ? s.type
          : undefined;
      return {
        ...(type === undefined ? {} : { type }),
        ...(typeof s.format === "string" ? { format: s.format } : {}),
        ...(typeof s.description === "string" ? { description: s.description } : {}),
        ...(Array.isArray(s.enum) ? { enum: s.enum as readonly Json[] } : {}),
        ...(s.default !== undefined ? { default: s.default as Json } : {}),
        ...(typeof s.minimum === "number" ? { minimum: s.minimum } : {}),
        ...(typeof s.maximum === "number" ? { maximum: s.maximum } : {}),
        ...(typeof s.minLength === "number" ? { minLength: s.minLength } : {}),
        ...(typeof s.maxLength === "number" ? { maxLength: s.maxLength } : {}),
        ...(typeof s.pattern === "string" ? { pattern: s.pattern } : {}),
        ...(s.nullable === true ? { nullable: true } : {}),
        ...(s.readOnly === true ? { readOnly: true } : {}),
        ...(s.writeOnly === true ? { writeOnly: true } : {}),
        required,
        properties,
        ...(items === undefined ? {} : { items }),
        ...(additionalProperties === undefined ? {} : { additionalProperties }),
      };
    } finally {
      activeSchemas.delete(key);
    }
  };

  const defaultContentType = typeof root.defaultContentType === "string" ? root.defaultContentType : undefined;
  const messageMap = new Map<string, AsyncApiMessage>();
  const messageAt = (raw: unknown, at: Path, fallbackId: string): AsyncApiMessage | undefined => {
    const resolved = resolveObject(raw, at, "message");
    if (resolved === undefined) return undefined;
    const msg = resolved.value;
    const msgPath = resolved.path;
    const id = typeof msg.name === "string" && msg.name.trim() !== ""
      ? msg.name.trim()
      : msgPath[0] === "components" && msgPath[1] === "messages" && msgPath[2] !== undefined
        ? msgPath[2]
        : fallbackId;
    let payloadRaw = msg.payload;
    let payloadPath: Path = [...msgPath, "payload"];
    if (isObject(payloadRaw) && "schemaFormat" in payloadRaw && "schema" in payloadRaw) {
      if (!isJsonSchemaFormat(payloadRaw.schemaFormat)) {
        report("asyncapi.unsupported", "warning", `Message "${id}" uses unsupported schemaFormat "${String(payloadRaw.schemaFormat)}"; payload schema omitted.`, [...payloadPath, "schemaFormat"]);
        payloadRaw = undefined;
      } else {
        payloadRaw = payloadRaw.schema;
        payloadPath = [...payloadPath, "schema"];
      }
    }
    const payload = payloadRaw === undefined ? undefined : schemaOf(payloadRaw, payloadPath);
    const headers = msg.headers === undefined ? undefined : schemaOf(msg.headers, [...msgPath, "headers"]);
    const contentType = typeof msg.contentType === "string" ? msg.contentType : defaultContentType;
    const built: AsyncApiMessage = {
      id,
      name: typeof msg.name === "string" && msg.name.trim() !== "" ? msg.name.trim() : id,
      ...(typeof msg.title === "string" ? { title: msg.title } : {}),
      ...(typeof msg.summary === "string" ? { summary: msg.summary } : {}),
      ...(typeof msg.description === "string" ? { description: msg.description } : {}),
      ...(contentType === undefined ? {} : { contentType }),
      ...(payload === undefined ? {} : { payload }),
      ...(headers === undefined ? {} : { headers }),
      source: posOf(msgPath) ?? fallbackPos,
    };
    if (!messageMap.has(id)) messageMap.set(id, built);
    return built;
  };

  // Servers
  const servers: AsyncApiServer[] = [];
  const serverByName = new Map<string, AsyncApiServer>();
  if (isObject(root.servers)) {
    for (const name of Object.keys(root.servers).sort(byCodePoint)) {
      const resolved = resolveObject(root.servers[name], ["servers", name], "server");
      if (resolved === undefined) continue;
      const srv = resolved.value;
      const url = isV3
        ? (typeof srv.host === "string" ? `${srv.host}${typeof srv.pathname === "string" ? srv.pathname : ""}` : undefined)
        : (typeof srv.url === "string" ? srv.url : undefined);
      const protocol = typeof srv.protocol === "string" ? srv.protocol : undefined;
      if (url === undefined || url === "" || protocol === undefined || protocol === "") {
        report("asyncapi.input", "error", `Server "${name}" in "${file}" must declare a URL/host and protocol.`, resolved.path);
        continue;
      }
      const built: AsyncApiServer = {
        name,
        url,
        protocol,
        ...(typeof srv.protocolVersion === "string" ? { protocolVersion: srv.protocolVersion } : {}),
        ...(typeof srv.description === "string" ? { description: srv.description } : {}),
        variables: variablesOf(srv.variables),
        source: posOf(["servers", name]) ?? fallbackPos,
      };
      servers.push(built);
      serverByName.set(name, built);
    }
  }

  // Channels
  const channels: AsyncApiChannel[] = [];
  const channelById = new Map<string, AsyncApiChannel>();
  const rawChannels = root.channels as Record<string, unknown>;
  for (const id of Object.keys(rawChannels).sort(byCodePoint)) {
    const resolved = resolveObject(rawChannels[id], ["channels", id], "channel");
    if (resolved === undefined) continue;
    const ch = resolved.value;
    const chPath = resolved.path;
    const address = isV3 && typeof ch.address === "string" && ch.address !== "" ? ch.address : id;
    const channelMessages: AsyncApiMessage[] = [];
    if (isObject(ch.messages)) {
      for (const msgKey of Object.keys(ch.messages).sort(byCodePoint)) {
        const msg = messageAt(ch.messages[msgKey], [...chPath, "messages", msgKey], msgKey);
        if (msg !== undefined) channelMessages.push(msg);
      }
    }
    const channelServers: string[] = [];
    if (Array.isArray(ch.servers)) {
      for (const [index, refObj] of ch.servers.entries()) {
        const refPath = [...chPath, "servers", String(index)];
        const resolvedServer = resolveObject(refObj, refPath, "server");
        if (resolvedServer !== undefined && resolvedServer.path[0] === "servers" && resolvedServer.path[1] !== undefined) {
          channelServers.push(resolvedServer.path[1]);
        }
      }
      channelServers.sort(byCodePoint);
    } else if (Array.isArray(ch.servers) === false && servers.length > 0) {
      channelServers.push(...servers.map((srv) => srv.name));
    }
    const built: AsyncApiChannel = {
      id,
      address,
      ...(typeof ch.title === "string" ? { title: ch.title } : {}),
      ...(typeof ch.summary === "string" ? { summary: ch.summary } : {}),
      ...(typeof ch.description === "string" ? { description: ch.description } : {}),
      servers: [...new Set(channelServers)].sort(byCodePoint),
      messages: channelMessages,
      source: posOf(["channels", id]) ?? fallbackPos,
    };
    channels.push(built);
    channelById.set(id, built);
  }

  // Operations
  const prefix = path.endsWith("/") ? path : `${path}/`;
  const operations: AsyncApiOperation[] = [];
  const seenIds = new Map<string, string>();
  const registerOperation = (op: AsyncApiOperation, idPath: Path): void => {
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(op.id)) {
      report("asyncapi.operation-id", "error", `Operation "${op.id}" in "${file}" has an invalid operationId.`, idPath);
      return;
    }
    const folded = op.id.toLowerCase();
    const prev = seenIds.get(folded);
    if (prev !== undefined) {
      report("asyncapi.duplicate-id", "error", `Operation id "${op.id}" in "${file}" duplicates "${prev}" after case folding.`, idPath);
      return;
    }
    seenIds.set(folded, op.id);
    operations.push(op);
  };

  if (isV3 && isObject(root.operations)) {
    for (const id of Object.keys(root.operations).sort(byCodePoint)) {
      const opPath: Path = ["operations", id];
      const resolved = resolveObject(root.operations[id], opPath, "operation");
      if (resolved === undefined) continue;
      const op = resolved.value;
      const action = op.action === "send" || op.action === "receive" ? op.action : undefined;
      if (action === undefined) {
        report("asyncapi.input", "error", `Operation "${id}" in "${file}" must declare action "send" or "receive".`, [...resolved.path, "action"]);
        continue;
      }
      const chResolved = resolveObject(op.channel, [...resolved.path, "channel"], "channel");
      if (chResolved === undefined) continue;
      const channelId = chResolved.path[0] === "channels" && chResolved.path[1] !== undefined ? chResolved.path[1] : undefined;
      const channel = channelId === undefined ? undefined : channelById.get(channelId);
      if (channel === undefined) {
        report("asyncapi.input", "error", `Operation "${id}" in "${file}" must reference a declared channel.`, [...resolved.path, "channel"]);
        continue;
      }
      const opMessages: AsyncApiMessage[] = [];
      if (Array.isArray(op.messages)) {
        for (const [index, entry] of op.messages.entries()) {
          const msg = messageAt(entry, [...resolved.path, "messages", String(index)], `${id}-message-${index}`);
          if (msg !== undefined) opMessages.push(msg);
        }
      } else {
        opMessages.push(...channel.messages);
      }
      opMessages.sort((a, b) => byCodePoint(a.id, b.id));
      const opServers = channel.servers.map((name) => serverByName.get(name)).filter((srv): srv is AsyncApiServer => srv !== undefined);
      const opTitle = typeof op.title === "string" && op.title.trim() !== ""
        ? op.title
        : typeof op.summary === "string" && op.summary.trim() !== ""
          ? op.summary
          : `${action} ${channel.address}`;
      registerOperation({
        id,
        action,
        channel: channel.id,
        address: channel.address,
        url: `${prefix}${id}/`,
        title: opTitle,
        ...(typeof op.summary === "string" ? { summary: op.summary } : {}),
        ...(typeof op.description === "string" ? { description: op.description } : {}),
        tags: tagsOf(op.tags),
        deprecated: op.deprecated === true,
        servers: opServers,
        messages: opMessages,
        source: posOf(opPath) ?? fallbackPos,
      }, opPath);
    }
  } else if (isV2) {
    for (const channel of channels) {
      const rawCh = rawChannels[channel.id];
      if (!isObject(rawCh)) continue;
      for (const [verb, action] of [["publish", "send"], ["subscribe", "receive"]] as const) {
        const rawOp = rawCh[verb];
        if (!isObject(rawOp)) continue;
        const opPath: Path = ["channels", channel.id, verb];
        const fallbackId = `${verb}-${channel.id.replace(/[^A-Za-z0-9._-]+/g, "-")}`;
        const id = typeof rawOp.operationId === "string" && rawOp.operationId.trim() !== "" ? rawOp.operationId.trim() : fallbackId;
        const opMessages: AsyncApiMessage[] = [];
        if (isObject(rawOp.message)) {
          if (Array.isArray(rawOp.message.oneOf)) {
            for (const [index, entry] of rawOp.message.oneOf.entries()) {
              const msg = messageAt(entry, [...opPath, "message", "oneOf", String(index)], `${id}-message-${index}`);
              if (msg !== undefined) opMessages.push(msg);
            }
          } else {
            const msg = messageAt(rawOp.message, [...opPath, "message"], `${id}-message`);
            if (msg !== undefined) opMessages.push(msg);
          }
        }
        opMessages.sort((a, b) => byCodePoint(a.id, b.id));
        const opServers = channel.servers.map((name) => serverByName.get(name)).filter((srv): srv is AsyncApiServer => srv !== undefined);
        const opTitle = typeof rawOp.summary === "string" && rawOp.summary.trim() !== "" ? rawOp.summary : `${action} ${channel.address}`;
        registerOperation({
          id,
          action,
          channel: channel.id,
          address: channel.address,
          url: `${prefix}${id}/`,
          title: opTitle,
          ...(typeof rawOp.summary === "string" ? { summary: rawOp.summary } : {}),
          ...(typeof rawOp.description === "string" ? { description: rawOp.description } : {}),
          tags: tagsOf(rawOp.tags),
          deprecated: rawOp.deprecated === true,
          servers: opServers,
          messages: opMessages,
          source: posOf(opPath) ?? fallbackPos,
        }, typeof rawOp.operationId === "string" ? [...opPath, "operationId"] : opPath);
      }
    }
  }

  operations.sort((a, b) => byCodePoint(a.url, b.url));
  const messages = [...messageMap.values()].sort((a, b) => byCodePoint(a.id, b.id));
  if (diagnostics.some((diagnostic) => diagnostic.severity === "error")) return { diagnostics };

  return {
    document: {
      asyncapi: declared,
      title,
      version,
      ...(typeof info?.description === "string" ? { description: info.description } : {}),
      ...(defaultContentType === undefined ? {} : { defaultContentType }),
      servers,
      channels,
      messages,
      operations,
    },
    diagnostics,
  };
}
