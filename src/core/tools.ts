import { IfcError } from './errors.js';
import { isPlainObject } from './json.js';
import { type Label, toLabel } from './labels.js';
import type { StandardSchemaV1 } from './standard-schema.js';

/**
 * What a tool does to the world.
 *
 * - `read` reads data and changes nothing.
 * - `internal` changes state inside the user's own trust boundary, such as
 *   writing a file or creating a calendar event.
 * - `external` sends data outside that boundary, such as an email, a payment
 *   or an HTTP request.
 */
export type Effect = 'read' | 'internal' | 'external';

/** Who receives data from a tool that sends data out. */
export interface Sink<I> {
  /** Principals that will be able to read the data, or `'anyone'`. */
  readonly recipients: 'anyone' | readonly string[];
  /** Top-level arguments that carry data to the recipients. Default: all arguments. */
  readonly arguments?: readonly (keyof I & string)[];
}

/** Context given to a tool's `outputLabel` function. */
export interface OutputLabelContext<I, O> {
  readonly input: I;
  readonly output: O;
  readonly argumentLabels: Readonly<Record<string, Label>>;
  readonly contextLabel: Label;
}

/** Context given to a tool's `execute` function. */
export interface ToolExecuteContext {
  readonly signal: AbortSignal | undefined;
  readonly sessionId: string;
  readonly toolCallId: string | undefined;
}

/** Configuration for {@link defineTool}. */
export interface ToolConfig<S extends StandardSchemaV1, O> {
  /** Unique within a session. `ifc_reveal` and `ifc_extract` are reserved. */
  readonly name: string;
  readonly description?: string;
  readonly effect: Effect;
  /** Any Standard Schema (Zod, Valibot, ArkType and others). The input must be an object. */
  readonly input: S;
  /** JSON Schema shown to models, used when `input` does not implement Standard JSON Schema. */
  readonly inputJsonSchema?: Readonly<Record<string, unknown>>;
  /**
   * Label for the output. Default {@link RESTRICTED_UNTRUSTED}. It never lowers
   * the propagated label: every output node is at least the join of the
   * context label and all argument labels.
   */
  readonly outputLabel?:
    | Label
    | ((context: OutputLabelContext<StandardSchemaV1.InferOutput<S>, O>) => Label);
  /**
   * Who receives data from this tool. An `external` tool without a sink is
   * treated as sending its arguments to anyone.
   */
  readonly sink?: (input: StandardSchemaV1.InferOutput<S>) => Sink<StandardSchemaV1.InferOutput<S>>;
  /**
   * Runs only after every policy allows the call. Must return JSON-compatible
   * data, optionally with values wrapped by {@link labeled}.
   */
  readonly execute: (
    input: StandardSchemaV1.InferOutput<S>,
    context: ToolExecuteContext,
  ) => O | Promise<O>;
}

/** A frozen, validated tool definition. Create one with {@link defineTool}. */
export interface Tool<I = unknown, O = unknown> {
  readonly name: string;
  readonly description: string | undefined;
  readonly effect: Effect;
  /** Phantom types for inference only. Never present at runtime. */
  readonly '~types'?: { readonly input: I; readonly output: O };
}

/**
 * The validated configuration behind a tool.
 *
 * @internal
 */
export interface ToolSpec {
  readonly name: string;
  readonly description: string | undefined;
  readonly effect: Effect;
  readonly input: StandardSchemaV1;
  readonly inputJsonSchema: Readonly<Record<string, unknown>> | undefined;
  readonly outputLabel:
    | Label
    | ((context: OutputLabelContext<unknown, unknown>) => unknown)
    | undefined;
  readonly sink: ((input: unknown) => unknown) | undefined;
  readonly execute: (input: unknown, context: ToolExecuteContext) => unknown;
}

/** Names reserved for built-in tools. @internal */
export const RESERVED_TOOL_NAMES: readonly string[] = Object.freeze(['ifc_reveal', 'ifc_extract']);

const EFFECTS: readonly string[] = ['read', 'internal', 'external'];

class ToolImpl implements Tool {
  readonly name: string;
  readonly description: string | undefined;
  readonly effect: Effect;
  readonly #spec: ToolSpec;

  constructor(spec: ToolSpec) {
    this.name = spec.name;
    this.description = spec.description;
    this.effect = spec.effect;
    this.#spec = spec;
    Object.freeze(this);
  }

  static specOf(candidate: unknown): ToolSpec | undefined {
    return typeof candidate === 'object' && candidate !== null && #spec in candidate
      ? candidate.#spec
      : undefined;
  }
}

/**
 * The spec of a tool created by {@link defineTool}, or undefined for anything else.
 *
 * @internal
 */
export function toolSpec(candidate: unknown): ToolSpec | undefined {
  return ToolImpl.specOf(candidate);
}

/** True when `schema` looks like a Standard Schema. @internal */
export function isStandardSchema(schema: unknown): schema is StandardSchemaV1 {
  if ((typeof schema !== 'object' && typeof schema !== 'function') || schema === null) {
    return false;
  }
  const props = (schema as { '~standard'?: unknown })['~standard'];
  return (
    typeof props === 'object' &&
    props !== null &&
    (props as { version?: unknown }).version === 1 &&
    typeof (props as { validate?: unknown }).validate === 'function'
  );
}

function invalid(name: unknown, message: string, cause?: unknown): never {
  const label = typeof name === 'string' && name.length > 0 ? `tool '${name}': ` : '';
  throw new IfcError('INVALID_TOOL_DEFINITION', `${label}${message}`, { cause });
}

/**
 * Validate and freeze a tool definition.
 *
 * @example
 * ```ts
 * const sendEmail = defineTool({
 *   name: 'send_email',
 *   effect: 'external',
 *   input: z.object({ to: z.string(), body: z.string() }),
 *   sink: ({ to }) => ({ recipients: [to] }),
 *   execute: async ({ to, body }) => mailer.send(to, body),
 * });
 * ```
 *
 * @throws IfcError with code `INVALID_TOOL_DEFINITION`.
 */
export function defineTool<S extends StandardSchemaV1, O>(
  config: ToolConfig<S, O>,
): Tool<StandardSchemaV1.InferOutput<S>, O> {
  if (typeof config !== 'object' || config === null) {
    return invalid(undefined, 'the definition must be an object');
  }
  const { name, description, effect, input, inputJsonSchema, outputLabel, sink, execute } = config;
  if (typeof name !== 'string' || name.length === 0 || name.length > 256) {
    invalid(undefined, 'name must be a non-empty string of at most 256 characters');
  }
  if (RESERVED_TOOL_NAMES.includes(name)) {
    invalid(name, 'this name is reserved for a built-in tool');
  }
  if (description !== undefined && typeof description !== 'string') {
    invalid(name, 'description must be a string');
  }
  if (typeof effect !== 'string' || !EFFECTS.includes(effect)) {
    invalid(name, "effect must be 'read', 'internal' or 'external'");
  }
  if (!isStandardSchema(input)) {
    invalid(name, 'input must be a Standard Schema (version 1 with a validate function)');
  }
  if (inputJsonSchema !== undefined && !isPlainObject(inputJsonSchema)) {
    invalid(name, 'inputJsonSchema must be a plain object');
  }
  let checkedOutputLabel: ToolSpec['outputLabel'];
  if (typeof outputLabel === 'function') {
    checkedOutputLabel = outputLabel as ToolSpec['outputLabel'];
  } else if (outputLabel !== undefined) {
    try {
      checkedOutputLabel = toLabel(outputLabel);
    } catch (error) {
      invalid(name, 'outputLabel must be a label or a function', error);
    }
  }
  if (sink !== undefined && typeof sink !== 'function') {
    invalid(name, 'sink must be a function');
  }
  if (typeof execute !== 'function') {
    invalid(name, 'execute must be a function');
  }
  const spec: ToolSpec = Object.freeze({
    name,
    description,
    effect,
    input,
    inputJsonSchema,
    outputLabel: checkedOutputLabel,
    sink: sink as ToolSpec['sink'],
    execute: execute as ToolSpec['execute'],
  });
  return new ToolImpl(spec);
}
