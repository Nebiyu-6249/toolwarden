/**
 * Vercel AI SDK adapter. Wraps AI SDK tools so that every `execute` goes
 * through a toolwarden session. Structural types only: this module does not
 * import `ai`.
 *
 * Checked against `ai` 7.1.2 and `@ai-sdk/provider-utils` 5.0.89.
 *
 * @packageDocumentation
 */

import {
  defineTool,
  type Effect,
  IfcError,
  type JsonValue,
  type Label,
  type OutputLabelContext,
  type Session,
  type Sink,
  type StandardSchemaV1,
  type Tool,
} from '../../core/index.js';
import { isPlainObject } from '../../core/json.js';
import { isStandardSchema } from '../../core/tools.js';

/** The options the AI SDK passes as the second argument of `execute`. */
export interface AiSdkToolExecutionOptions {
  readonly toolCallId: string;
  readonly messages?: readonly unknown[] | undefined;
  readonly abortSignal?: AbortSignal | undefined;
  readonly context?: unknown;
}

/** The parts of an AI SDK tool that this adapter reads. */
export interface AiSdkToolLike {
  readonly type?: string | undefined;
  readonly description?: unknown;
  readonly inputSchema?: unknown;
  // biome-ignore lint/suspicious/noExplicitAny: accepts the AI SDK's own execute signature
  readonly execute?: ((input: any, options: any) => unknown) | undefined;
  readonly [key: string]: unknown;
}

/** How toolwarden should treat one AI SDK tool. */
export interface AiSdkToolLabels {
  readonly effect: Effect;
  /** Default: untrusted and readable by no one. See `defineTool`. */
  readonly outputLabel?: Label | ((context: OutputLabelContext<unknown, unknown>) => Label);
  // biome-ignore lint/suspicious/noExplicitAny: the input type comes from the tool's own schema
  readonly sink?: (input: any) => Sink<any>;
  /**
   * JSON Schema of the input, shown to the model. Needed only when the tool's
   * `inputSchema` cannot produce one (for example a Zod 3 schema).
   */
  readonly inputJsonSchema?: Readonly<Record<string, unknown>>;
}

/** The Standard Schema that wrapped tools give the AI SDK as `inputSchema`. */
export interface PassThroughSchema {
  readonly '~standard': {
    readonly version: 1;
    readonly vendor: 'toolwarden';
    // biome-ignore lint/suspicious/noExplicitAny: must fit every AI SDK FlexibleSchema<T>
    readonly validate: (value: unknown) => { readonly value: any };
    readonly jsonSchema: {
      readonly input: (options: { readonly target: string }) => Record<string, unknown>;
      readonly output: (options: { readonly target: string }) => Record<string, unknown>;
    };
  };
}

/** An AI SDK tool whose `execute` goes through the session. */
export interface GuardedAiSdkTool {
  readonly inputSchema: PassThroughSchema;
  // biome-ignore lint/suspicious/noExplicitAny: must fit every AI SDK Tool<INPUT>
  readonly execute: (input: any, options: AiSdkToolExecutionOptions) => Promise<JsonValue>;
  /** Properties copied unchanged from the original AI SDK tool, such as `description`. */
  // biome-ignore lint/suspicious/noExplicitAny: copied values keep the AI SDK's own types
  readonly [key: string]: any;
}

/** The result of {@link fromAiSdkTools}. */
export interface AiSdkBridge {
  /** Pass these to `createSession({ tools })`. */
  readonly tools: readonly Tool[];
  /**
   * Build the tool record for `generateText` or `streamText`. Every tool's
   * `execute` calls `session.callTool` and returns the model view. Includes
   * `ifc_reveal` and `ifc_extract` when the session enables them.
   */
  bind(session: Session): Record<string, GuardedAiSdkTool>;
}

/** Keys copied from the original tool. Everything else is dropped. */
const COPIED_KEYS: readonly string[] = [
  'type',
  'description',
  'title',
  'strict',
  'inputExamples',
  'providerOptions',
  'metadata',
  'contextSchema',
  'deferLoading',
  'onInputStart',
  'onInputDelta',
  'onInputAvailable',
];

const AI_SDK_SCHEMA = Symbol.for('vercel.ai.schema');

function invalid(message: string): never {
  throw new IfcError('INVALID_OPTIONS', message);
}

function frozenJson(value: Readonly<Record<string, unknown>>): Record<string, unknown> {
  return structuredClone(value) as Record<string, unknown>;
}

function passThroughSchema(
  jsonSchema: (options: { readonly target: string }) => Record<string, unknown>,
): PassThroughSchema {
  return Object.freeze({
    '~standard': Object.freeze({
      version: 1,
      vendor: 'toolwarden',
      validate: (value: unknown) => ({ value }),
      jsonSchema: Object.freeze({ input: jsonSchema, output: jsonSchema }),
    }),
  });
}

interface AiSdkSchemaLike {
  readonly jsonSchema?: unknown;
  readonly validate?: (value: unknown) => unknown;
}

function isAiSdkSchema(value: unknown): value is AiSdkSchemaLike {
  return (
    typeof value === 'object' &&
    value !== null &&
    (value as Record<symbol, unknown>)[AI_SDK_SCHEMA] === true
  );
}

function isThenable(value: unknown): value is PromiseLike<unknown> {
  return (
    (typeof value === 'object' || typeof value === 'function') &&
    value !== null &&
    typeof (value as { then?: unknown }).then === 'function'
  );
}

/** Resolve a lazy AI SDK schema (a function without `~standard`). */
function unwrapSchema(name: string, schema: unknown): unknown {
  if (typeof schema === 'function' && !isStandardSchema(schema)) {
    try {
      return (schema as () => unknown)();
    } catch (error) {
      throw new IfcError('INVALID_OPTIONS', `tool '${name}': its lazy inputSchema threw`, {
        cause: error,
      });
    }
  }
  return schema;
}

const INVALID_RESULT = Object.freeze({
  issues: Object.freeze([Object.freeze({ message: 'invalid input' })]),
});

/** A Standard Schema for the session, validating with the tool's own schema. */
function validatingSchema(schema: unknown): StandardSchemaV1 {
  if (isStandardSchema(schema)) {
    return schema;
  }
  const validate = isAiSdkSchema(schema) ? schema.validate : undefined;
  return {
    '~standard': {
      version: 1,
      vendor: 'toolwarden-ai-sdk',
      validate: async (value: unknown) => {
        if (typeof validate !== 'function') {
          return INVALID_RESULT;
        }
        const result = (await validate.call(schema, value)) as {
          success?: unknown;
          value?: unknown;
        } | null;
        return result?.success === true ? { value: result.value } : INVALID_RESULT;
      },
    },
  };
}

/** A JSON Schema source for the model, decided once per tool. */
function jsonSchemaSource(
  name: string,
  schema: unknown,
  explicit: Readonly<Record<string, unknown>> | undefined,
): (options: { readonly target: string }) => Record<string, unknown> {
  if (explicit !== undefined) {
    if (!isPlainObject(explicit)) {
      invalid(`tool '${name}': inputJsonSchema must be a plain object`);
    }
    return () => frozenJson(explicit);
  }
  const standard = isStandardSchema(schema)
    ? (schema['~standard'] as { jsonSchema?: { input?: unknown } })
    : undefined;
  const convert = standard?.jsonSchema?.input;
  if (typeof convert === 'function') {
    return (options) =>
      (convert as (o: unknown) => Record<string, unknown>).call(standard?.jsonSchema, options);
  }
  if (isAiSdkSchema(schema) && isPlainObject(schema.jsonSchema)) {
    const fixed = schema.jsonSchema;
    return () => frozenJson(fixed);
  }
  invalid(
    `tool '${name}': cannot get a JSON Schema from its inputSchema; pass inputJsonSchema in its labels`,
  );
}

/** Await a value, draining an AsyncIterable and keeping its last element. */
async function finalValue(result: unknown): Promise<unknown> {
  if (
    typeof result === 'object' &&
    result !== null &&
    typeof (result as { [Symbol.asyncIterator]?: unknown })[Symbol.asyncIterator] === 'function'
  ) {
    let last: unknown;
    for await (const item of result as AsyncIterable<unknown>) {
      last = item;
    }
    return last;
  }
  return isThenable(result) ? await result : result;
}

/**
 * Prepare AI SDK tools for a toolwarden session.
 *
 * Only tools named in `labels` are kept: any other tool is dropped, so the
 * model cannot call it. Each kept tool must have an `execute` function and
 * must not be a provider-executed tool.
 *
 * The wrapped tools give the AI SDK a pass-through input schema that carries
 * the original JSON Schema, so reference tokens reach the session. The
 * session resolves references and then validates with the tool's own schema.
 * A schema made with `jsonSchema()` and no `validate` function cannot be
 * validated, so calls to that tool are denied with `INVALID_ARGUMENTS`.
 *
 * The original `needsApproval`, `toModelOutput` and `outputSchema` are
 * dropped: confirmation runs through the session's `confirm` handler, and
 * the model receives the model view.
 *
 * @example
 * ```ts
 * const bridge = fromAiSdkTools(
 *   { readInbox, sendEmail },
 *   {
 *     readInbox: { effect: 'read' },
 *     sendEmail: { effect: 'external', sink: ({ to }) => ({ recipients: [to] }) },
 *   },
 * );
 * const session = createSession({ tools: bridge.tools });
 * await generateText({ model, tools: bridge.bind(session), prompt });
 * ```
 *
 * @throws IfcError with code `INVALID_OPTIONS`, or `INVALID_TOOL_DEFINITION`
 * from `defineTool`.
 */
export function fromAiSdkTools(
  tools: Readonly<Record<string, AiSdkToolLike>>,
  labels: Readonly<Record<string, AiSdkToolLabels>>,
): AiSdkBridge {
  if (!isPlainObject(tools)) {
    invalid('tools must be a record of AI SDK tools');
  }
  if (!isPlainObject(labels)) {
    invalid('labels must be a record keyed by tool name');
  }

  /** AI SDK options of calls in flight, keyed by tool call id. */
  const pending = new Map<string, AiSdkToolExecutionOptions>();
  const sessionTools: Tool[] = [];
  const wrappers: [string, Record<string, unknown>][] = [];

  for (const [name, config] of Object.entries(labels)) {
    const original = Object.hasOwn(tools, name) ? tools[name] : undefined;
    if (typeof original !== 'object' || original === null) {
      invalid(`labels name tool '${name}', which is not in tools`);
    }
    if (!isPlainObject(config)) {
      invalid(`labels for tool '${name}' must be an object`);
    }
    if (original.type === 'provider') {
      invalid(`tool '${name}' is executed by the provider and cannot be guarded`);
    }
    const execute = original.execute;
    if (typeof execute !== 'function') {
      invalid(`tool '${name}' has no execute function`);
    }
    const schema = unwrapSchema(name, original.inputSchema);
    const toModel = jsonSchemaSource(name, schema, config.inputJsonSchema);

    sessionTools.push(
      defineTool({
        name,
        ...(typeof original.description === 'string' ? { description: original.description } : {}),
        effect: config.effect,
        input: validatingSchema(schema),
        ...(config.inputJsonSchema === undefined
          ? {}
          : { inputJsonSchema: config.inputJsonSchema }),
        ...(config.outputLabel === undefined ? {} : { outputLabel: config.outputLabel }),
        ...(config.sink === undefined ? {} : { sink: config.sink }),
        execute: (input, context) => {
          const id = context.toolCallId;
          const options: AiSdkToolExecutionOptions = (id === undefined
            ? undefined
            : pending.get(id)) ?? {
            toolCallId: id ?? '',
            messages: [],
            ...(context.signal === undefined ? {} : { abortSignal: context.signal }),
          };
          return finalValue(execute.call(original, input, options));
        },
      }),
    );

    const copied: Record<string, unknown> = {};
    for (const key of COPIED_KEYS) {
      if (Object.hasOwn(original, key)) {
        copied[key] = original[key];
      }
    }
    copied.inputSchema = passThroughSchema(toModel);
    wrappers.push([name, copied]);
  }

  function guardedExecute(session: Session, name: string) {
    return async (input: unknown, options: AiSdkToolExecutionOptions): Promise<JsonValue> => {
      const id = options?.toolCallId;
      const tracked = typeof id === 'string' && !pending.has(id);
      if (tracked) {
        pending.set(id, options);
      }
      try {
        const result = await session.callTool(name, input, {
          ...(typeof id === 'string' ? { toolCallId: id } : {}),
          ...(options?.abortSignal === undefined ? {} : { signal: options.abortSignal }),
        });
        return result.modelView;
      } finally {
        if (tracked) {
          pending.delete(id);
        }
      }
    };
  }

  return Object.freeze({
    tools: Object.freeze(sessionTools),
    bind(session: Session): Record<string, GuardedAiSdkTool> {
      const record: Record<string, GuardedAiSdkTool> = {};
      for (const [name, copied] of wrappers) {
        record[name] = Object.freeze({
          ...copied,
          inputSchema: copied.inputSchema as PassThroughSchema,
          execute: guardedExecute(session, name),
        });
      }
      for (const described of session.describeTools()) {
        if (!described.builtin) {
          continue;
        }
        const schema = described.inputJsonSchema ?? { type: 'object' };
        record[described.name] = Object.freeze({
          ...(described.description === undefined ? {} : { description: described.description }),
          inputSchema: passThroughSchema(() => frozenJson(schema)),
          execute: guardedExecute(session, described.name),
        });
      }
      return record;
    },
  });
}
