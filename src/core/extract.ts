import { IfcError } from './errors.js';
import type { JsonValue } from './json.js';
import type { StandardSchemaV1 } from './standard-schema.js';
import { isStandardSchema } from './tools.js';

/** Configuration for {@link defineExtractor}. */
export interface ExtractorConfig<S extends StandardSchemaV1> {
  /** Unique within a session. The planning model picks extractors by this name. */
  readonly name: string;
  /** Shown to the planning model in the description of `ifc_extract`. */
  readonly description?: string;
  /** The answer must match this schema. Keep it small: booleans, enums, numbers, short strings. */
  readonly schema: S;
  /** Fixed instructions sent to the quarantined model before the planner's question. */
  readonly instructions?: string;
}

/** A frozen, validated extractor. Create one with {@link defineExtractor}. */
export interface Extractor<O = unknown> {
  readonly name: string;
  readonly description: string | undefined;
  /** Phantom type for inference only. Never present at runtime. */
  readonly '~types'?: { readonly output: O };
}

/** What the quarantined model is asked. Frozen. */
export interface ExtractModelRequest {
  readonly instructions: string | undefined;
  readonly question: string | undefined;
  /** The hidden content: one value, or an array when several references were given. */
  readonly input: JsonValue;
  readonly schema: StandardSchemaV1;
  /** Present when the schema implements Standard JSON Schema (draft 2020-12). */
  readonly jsonSchema: Readonly<Record<string, unknown>> | undefined;
  readonly signal: AbortSignal | undefined;
}

/**
 * Caller-supplied quarantined model. It must not have access to tools. Its
 * answer is validated against the extractor's schema and stays labeled with
 * the labels of its input.
 */
export type ExtractModel = (request: ExtractModelRequest) => Promise<unknown>;

/** Session options for quarantined extraction. */
export interface ExtractOptions {
  readonly model: ExtractModel;
  readonly extractors: readonly Extractor[];
  /** Maximum size of a validated answer as UTF-8 JSON, in bytes. Default 4096. */
  readonly maxOutputBytes?: number;
  /** Expose the `ifc_extract` tool to the planning model. Default true. */
  readonly exposeToModel?: boolean;
}

/** A request to run an extractor on hidden content. */
export interface ExtractRequest {
  readonly extractor: string;
  /** One or more reference tokens. */
  readonly input: string | readonly string[];
  readonly question?: string;
}

/** @internal */
export interface ExtractorSpec {
  readonly name: string;
  readonly description: string | undefined;
  readonly schema: StandardSchemaV1;
  readonly instructions: string | undefined;
}

class ExtractorImpl implements Extractor {
  readonly name: string;
  readonly description: string | undefined;
  readonly #spec: ExtractorSpec;

  constructor(spec: ExtractorSpec) {
    this.name = spec.name;
    this.description = spec.description;
    this.#spec = spec;
    Object.freeze(this);
  }

  static specOf(candidate: unknown): ExtractorSpec | undefined {
    return typeof candidate === 'object' && candidate !== null && #spec in candidate
      ? candidate.#spec
      : undefined;
  }
}

/** The spec behind an extractor created by {@link defineExtractor}. @internal */
export function extractorSpec(candidate: unknown): ExtractorSpec | undefined {
  return ExtractorImpl.specOf(candidate);
}

function invalid(message: string): never {
  throw new IfcError('INVALID_OPTIONS', `extractor: ${message}`);
}

/**
 * Validate and freeze an extractor: a named schema the planning model can ask
 * the quarantined model to fill from hidden content.
 *
 * @example
 * ```ts
 * const isMeetingRequest = defineExtractor({
 *   name: 'is_meeting_request',
 *   description: 'Whether an email asks for a meeting',
 *   schema: z.boolean(),
 * });
 * ```
 *
 * @throws IfcError with code `INVALID_OPTIONS`.
 */
export function defineExtractor<S extends StandardSchemaV1>(
  config: ExtractorConfig<S>,
): Extractor<StandardSchemaV1.InferOutput<S>> {
  if (typeof config !== 'object' || config === null) {
    invalid('the definition must be an object');
  }
  const { name, description, schema, instructions } = config;
  if (typeof name !== 'string' || name.length === 0 || name.length > 256) {
    invalid('name must be a non-empty string of at most 256 characters');
  }
  if (description !== undefined && typeof description !== 'string') {
    invalid('description must be a string');
  }
  if (!isStandardSchema(schema)) {
    invalid('schema must be a Standard Schema');
  }
  if (instructions !== undefined && typeof instructions !== 'string') {
    invalid('instructions must be a string');
  }
  return new ExtractorImpl(Object.freeze({ name, description, schema, instructions }));
}

/**
 * Length of a string encoded as UTF-8, without TextEncoder.
 *
 * @internal
 */
export function utf8Length(text: string): number {
  let bytes = 0;
  for (const char of text) {
    const code = char.codePointAt(0) as number;
    bytes += code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4;
  }
  return bytes;
}
