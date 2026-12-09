/**
 * MCP client adapter. Turns tools of an MCP server into toolwarden tools that
 * call the server through an MCP client. Structural types only: this module
 * does not import an MCP SDK.
 *
 * Checked against `@modelcontextprotocol/sdk` 1.32.2 and
 * `@modelcontextprotocol/client` 2.5.0.
 *
 * @packageDocumentation
 */

import {
  defineTool,
  type Effect,
  IfcError,
  type JsonValue,
  type Label,
  label,
  labeled,
  type OutputLabelContext,
  type Sink,
  type StandardSchemaV1,
  type Tool,
} from '../../core/index.js';
import { isPlainObject } from '../../core/json.js';

/** Parameters of an MCP `tools/call` request. */
export interface McpCallToolParams {
  readonly name: string;
  readonly arguments?: Record<string, unknown> | undefined;
}

/** The parts of an MCP `tools/call` result that this adapter reads. */
export interface McpCallToolResultLike {
  readonly content?: readonly unknown[] | undefined;
  readonly structuredContent?: unknown;
  readonly isError?: boolean | undefined;
  readonly _meta?: unknown;
  /** Result shape of the 2024-10-07 protocol, returned by some old servers. */
  readonly toolResult?: unknown;
}

/**
 * An MCP client. `Client` from `@modelcontextprotocol/sdk` (v1) and from
 * `@modelcontextprotocol/client` (v2) both fit.
 */
export interface McpClientLike {
  // biome-ignore lint/suspicious/noExplicitAny: v1 and v2 clients take different trailing arguments
  callTool(params: McpCallToolParams, ...rest: any[]): Promise<unknown>;
}

/** A tool as listed by `client.listTools()`. Only these fields are read. */
export interface McpListedTool {
  readonly name: string;
  readonly description?: string | undefined;
  readonly inputSchema?: Readonly<Record<string, unknown>> | undefined;
}

/** How toolwarden should treat one MCP tool. */
export interface McpToolLabels {
  readonly effect: Effect;
  /** Default: untrusted and readable by no one. See `defineTool`. */
  readonly outputLabel?: Label | ((context: OutputLabelContext<unknown, unknown>) => Label);
  // biome-ignore lint/suspicious/noExplicitAny: the input type comes from the schema, if any
  readonly sink?: (input: any) => Sink<any>;
  /**
   * Validates arguments after references are resolved. Default: any object,
   * left for the server to validate.
   */
  readonly input?: StandardSchemaV1;
  /** Overrides the description from `listedTools`. */
  readonly description?: string;
  /** Overrides the input schema from `listedTools`. */
  readonly inputJsonSchema?: Readonly<Record<string, unknown>>;
}

/** Options for {@link fromMcpClient}. */
export interface McpToolsOptions {
  readonly client: McpClientLike;
  /**
   * Argument order of `client.callTool`. `'v1'` (default) calls
   * `callTool(params, undefined, options)`, which v2 clients also accept but
   * without the abort signal. Use `'v2'` with `@modelcontextprotocol/client`
   * to forward the abort signal.
   */
  readonly clientApi?: 'v1' | 'v2';
  /**
   * The MCP tools to expose, keyed by their name on the server. Any other
   * tool of the server cannot be called. MCP tool annotations such as
   * `readOnlyHint` are never used to infer an effect.
   */
  readonly tools: Readonly<Record<string, McpToolLabels>>;
  /** Output of `client.listTools()`, used for descriptions and input schemas. */
  readonly listedTools?: readonly McpListedTool[];
  /** Prefix for the session's tool names, for example `'github_'`. Default none. */
  readonly namePrefix?: string;
  /**
   * Trust labels that this server attaches to its results. `'github-ifc'`
   * reads `_meta.ifc` as set by the GitHub MCP server with its `ifc_labels`
   * feature enabled. Requires `privateReaders`.
   */
  readonly serverLabels?: 'github-ifc';
  /** Readers of data the server labels `private`. Required with `serverLabels`. */
  readonly privateReaders?: readonly string[];
}

function invalid(message: string): never {
  throw new IfcError('INVALID_OPTIONS', `MCP adapter: ${message}`);
}

/** Accepts any object: the MCP server validates its own arguments. */
const ANY_OBJECT_INPUT: StandardSchemaV1<Record<string, unknown>> = Object.freeze({
  '~standard': Object.freeze({
    version: 1,
    vendor: 'toolwarden-mcp',
    validate: (value: unknown) =>
      isPlainObject(value)
        ? { value }
        : { issues: [{ message: 'arguments must be an object' }] as const },
  }),
}) as StandardSchemaV1<Record<string, unknown>>;

/**
 * Map a GitHub MCP server label (`{ integrity, confidentiality }`) to a
 * toolwarden label. Returns undefined when the label is missing or malformed.
 */
function githubLabel(meta: unknown, privateReaders: readonly string[]): Label | undefined {
  if (!isPlainObject(meta)) {
    return undefined;
  }
  const ifc = meta.ifc;
  if (!isPlainObject(ifc)) {
    return undefined;
  }
  const { integrity, confidentiality } = ifc;
  if (integrity !== 'trusted' && integrity !== 'untrusted') {
    return undefined;
  }
  if (confidentiality === 'public') {
    return label({ integrity, readers: 'public' });
  }
  if (confidentiality === 'private') {
    return label({ integrity, readers: privateReaders });
  }
  return undefined;
}

/** Convert an MCP result into the JSON output of the session tool. */
function resultJson(result: unknown): unknown {
  if (!isPlainObject(result)) {
    return result;
  }
  const { content, structuredContent, isError, toolResult } = result;
  if (content === undefined && Object.hasOwn(result, 'toolResult')) {
    return toolResult;
  }
  const blocks = Array.isArray(content) ? content : [];
  if (isError === true) {
    return { isError: true, content: blocks };
  }
  if (isPlainObject(structuredContent)) {
    return structuredContent;
  }
  return blocks;
}

/**
 * Create toolwarden tools that call an MCP server through `client`.
 *
 * The result of a call is converted to JSON: `structuredContent` when
 * present, otherwise the array of content blocks. A result with
 * `isError: true` becomes `{ isError: true, content }` and is labeled like
 * any other output, because its text comes from the server.
 *
 * With `serverLabels: 'github-ifc'`, a valid `_meta.ifc` label replaces the
 * tool's `outputLabel` for that result. As with any label, it is joined
 * with the context and argument labels, so it can never be less restrictive
 * than the call that produced it. A missing or malformed label falls back to
 * `outputLabel`.
 *
 * @example
 * ```ts
 * const { tools: listed } = await client.listTools();
 * const tools = fromMcpClient({
 *   client,
 *   listedTools: listed,
 *   tools: {
 *     get_issue: { effect: 'read' },
 *     create_issue: { effect: 'external', sink: () => ({ recipients: 'anyone' }) },
 *   },
 *   serverLabels: 'github-ifc',
 *   privateReaders: ['user'],
 * });
 * const session = createSession({ tools });
 * ```
 *
 * @throws IfcError with code `INVALID_OPTIONS`, `INVALID_LABEL`, or
 * `INVALID_TOOL_DEFINITION` from `defineTool`.
 */
export function fromMcpClient(options: McpToolsOptions): Tool[] {
  if (!isPlainObject(options)) {
    invalid('options must be an object');
  }
  const { client, clientApi, tools, listedTools, namePrefix, serverLabels, privateReaders } =
    options;
  if (
    (typeof client !== 'object' && typeof client !== 'function') ||
    client === null ||
    typeof client.callTool !== 'function'
  ) {
    invalid('client must have a callTool method');
  }
  const api = clientApi ?? 'v1';
  if (api !== 'v1' && api !== 'v2') {
    invalid("clientApi must be 'v1' or 'v2'");
  }
  if (!isPlainObject(tools)) {
    invalid('tools must be a record keyed by MCP tool name');
  }
  if (listedTools !== undefined && !Array.isArray(listedTools)) {
    invalid('listedTools must be an array');
  }
  const prefix = namePrefix ?? '';
  if (typeof prefix !== 'string') {
    invalid('namePrefix must be a string');
  }
  let readers: readonly string[] | undefined;
  if (serverLabels !== undefined) {
    if (serverLabels !== 'github-ifc') {
      invalid("serverLabels must be 'github-ifc'");
    }
    if (!Array.isArray(privateReaders) || privateReaders.length === 0) {
      invalid("privateReaders is required with serverLabels 'github-ifc'");
    }
    readers = label({ integrity: 'trusted', readers: privateReaders }).readers as readonly string[];
  } else if (privateReaders !== undefined) {
    invalid('privateReaders is only used with serverLabels');
  }

  const listed = new Map<string, McpListedTool>();
  for (const entry of listedTools ?? []) {
    if (isPlainObject(entry) && typeof entry.name === 'string') {
      listed.set(entry.name, entry as unknown as McpListedTool);
    }
  }

  return Object.entries(tools).map(([mcpName, config]) => {
    if (!isPlainObject(config)) {
      invalid(`labels for tool '${mcpName}' must be an object`);
    }
    const info = listed.get(mcpName);
    const description = config.description ?? info?.description;
    const inputJsonSchema =
      config.inputJsonSchema ?? (isPlainObject(info?.inputSchema) ? info?.inputSchema : undefined);

    return defineTool({
      name: prefix + mcpName,
      ...(typeof description === 'string' ? { description } : {}),
      effect: config.effect,
      input: config.input ?? ANY_OBJECT_INPUT,
      ...(inputJsonSchema === undefined ? {} : { inputJsonSchema }),
      ...(config.outputLabel === undefined ? {} : { outputLabel: config.outputLabel }),
      ...(config.sink === undefined ? {} : { sink: config.sink }),
      execute: async (input, context) => {
        const params: McpCallToolParams = isPlainObject(input)
          ? { name: mcpName, arguments: input }
          : { name: mcpName };
        const callOptions = context.signal === undefined ? undefined : { signal: context.signal };
        const result =
          api === 'v2'
            ? await client.callTool(params, callOptions)
            : await client.callTool(params, undefined, callOptions);
        const output = resultJson(result) as JsonValue;
        const serverLabel =
          readers === undefined
            ? undefined
            : githubLabel(isPlainObject(result) ? result._meta : undefined, readers);
        return serverLabel === undefined ? output : labeled(output, serverLabel);
      },
    });
  });
}
