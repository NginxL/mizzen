/**
 * The interactive playground manifest of one OpenAPI operation (#1863).
 *
 * It reuses the reference's operation model, so a page keeps the operation it already showed. The manifest adds the
 * fields a renderer needs to build a form, resolve a server, and describe a response, and it is versioned by
 * {@link PLAYGROUND_CONTRACT_VERSION}. It holds descriptors only: no credential, no environment value, and no network
 * call is part of a build.
 */
import type {
  PlaygroundBody,
  PlaygroundManifest,
  PlaygroundMediaType,
  PlaygroundOperation,
  PlaygroundParameter,
  PlaygroundResponse,
  PlaygroundSchema,
  PlaygroundSecurity,
  PlaygroundServer,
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
