import { resolveArguments } from './arguments.js';
import type { AuditRecord, PolicyEvaluation } from './audit.js';
import {
  isPolicy,
  type Policy,
  type PolicyContext,
  policyTools,
  type ResolvedSink,
} from './decisions.js';
import { evaluatePolicies } from './engine.js';
import { type DenialCode, IfcError } from './errors.js';
import {
  type ExtractOptions,
  type ExtractorSpec,
  type ExtractRequest,
  extractorSpec,
  utf8Length,
} from './extract.js';
import { deepFreeze, isPlainObject, type JsonValue, objectFromEntries } from './json.js';
import { type Labeled, labeled } from './labeled.js';
import {
  joinAll,
  joinTwo,
  type Label,
  PUBLIC_TRUSTED,
  RESTRICTED_UNTRUSTED,
  toLabel,
} from './labels.js';
import { buildOutputTree, type OutputNode } from './output.js';
import { noExfiltration, trustedAction } from './policies/index.js';
import { createReferenceStore, type StoredValue } from './references.js';
import type { Effect, Tool, ToolSpec } from './tools.js';
import { toolSpec } from './tools.js';

/** What a confirmation handler is asked to approve. Frozen. */
export interface ConfirmationRequest {
  readonly sessionId: string;
  readonly tool: { readonly name: string; readonly effect: Effect };
  /** Real argument values, references resolved, for the human to inspect. */
  readonly input: unknown;
  readonly argumentLabels: Readonly<Record<string, Label>>;
  readonly contextLabel: Label;
  readonly sink: ResolvedSink | undefined;
  /** Every policy that asked for confirmation, with its reason. */
  readonly reasons: readonly { readonly policy: string; readonly reason: string }[];
  readonly signal: AbortSignal | undefined;
}

/**
 * Asks a human to approve a call. Only a resolved `true` approves. Any other
 * value, or throwing, denies the call.
 */
export type ConfirmHandler = (request: ConfirmationRequest) => Promise<boolean>;

/** Options for {@link createSession}. */
export interface SessionOptions {
  /** Every tool the model may call. Any other tool name is denied. */
  readonly tools: readonly Tool[];
  /** Default `[policies.trustedAction(), policies.noExfiltration()]`. Pass `[]` for none. */
  readonly policies?: readonly Policy[];
  /** The user the agent acts for. Recorded in audit records and given to policies. */
  readonly principal?: string;
  /** Replace untrusted output with references in the model view. Default true. */
  readonly hideUntrusted?: boolean;
  /** Called when a policy asks for confirmation. Without it, such calls are denied. */
  readonly confirm?: ConfirmHandler;
  /** Quarantined extraction. Without it, `ifc_extract` is not available. */
  readonly extract?: ExtractOptions;
  /** Expose the `ifc_reveal` tool to the planning model. Default: the value of `hideUntrusted`. */
  readonly exposeReveal?: boolean;
  /** Starting context label. Default {@link PUBLIC_TRUSTED}, because the user's prompt is trusted. */
  readonly initialContext?: Label;
  /** Clock for audit timestamps, in epoch milliseconds. Default `Date.now`. */
  readonly now?: () => number;
}

/** Per-call options. */
export interface CallOptions {
  /**
   * Aborts the call. If it is aborted before the tool runs, the call rejects
   * with `signal.reason` and the tool does not run. Once the tool is running,
   * the signal is passed to it and the tool decides.
   */
  readonly signal?: AbortSignal;
  /** The model's tool call id, copied into the execute context and the audit record. */
  readonly toolCallId?: string;
}

/** A call that ran and returned output. Frozen. */
export interface CallOk {
  readonly status: 'ok';
  readonly tool: string;
  /** Send exactly this back to the model. Untrusted parts are replaced with references. */
  readonly modelView: JsonValue;
  readonly audit: AuditRecord;
  /** Full output for host code, with labeled wrappers removed. Do not show it to the model. */
  readonly output: JsonValue;
  /** Join of the labels of every part of the output. */
  readonly label: Label;
}

/** A call that toolwarden refused to run. Frozen. */
export interface CallDenied {
  readonly status: 'denied';
  readonly tool: string;
  /** Send exactly this back to the model. It contains no tool output. */
  readonly modelView: JsonValue;
  readonly audit: AuditRecord;
  readonly code: DenialCode;
  readonly reason: string;
}

/** A call that was allowed but whose tool failed. Frozen. */
export interface CallFailed {
  readonly status: 'error';
  readonly tool: string;
  /** Send exactly this back to the model. It contains no error text. */
  readonly modelView: JsonValue;
  readonly audit: AuditRecord;
  readonly code: 'TOOL_FAILED' | 'OUTPUT_NOT_JSON';
  /** The thrown value, for host code only. Its message may contain untrusted text. */
  readonly error: unknown;
}

/** The outcome of {@link Session.callTool} and {@link Session.extract}. */
export type CallResult = CallOk | CallDenied | CallFailed;

/** A model-facing description of a tool. Frozen. */
export interface ToolDescription {
  readonly name: string;
  readonly description: string | undefined;
  readonly inputJsonSchema: Readonly<Record<string, unknown>> | undefined;
  readonly builtin: boolean;
}

/**
 * One agent conversation. All state, including the context label, the audit
 * log and the reference store, lives on the session.
 */
export interface Session {
  /** Random identifier of this session. It also tags every reference token. */
  readonly id: string;
  /** Current context label: the join of everything the planning model has seen. */
  readonly contextLabel: Label;
  /** Frozen snapshot of every audit record so far, oldest first. */
  readonly auditLog: readonly AuditRecord[];

  /**
   * Check one tool call from the model and run it if every policy allows it.
   * Never throws for problems caused by the model: unknown tools, bad
   * arguments, bad references and denials are returned as results. The
   * built-in tools `ifc_reveal` and `ifc_extract` are handled here too.
   */
  callTool(name: string, args: unknown, options?: CallOptions): Promise<CallResult>;

  /**
   * Record that the model has seen content with this label outside
   * `callTool`, for example data the host put into the prompt.
   *
   * @throws IfcError with code `INVALID_LABEL`.
   */
  observe(label: Label): void;

  /**
   * Show hidden content to the planning model: returns the value and joins
   * its label into the context label. Writes an audit record.
   *
   * @throws IfcError with code `UNKNOWN_REFERENCE`, `FOREIGN_REFERENCE` or
   * `MALFORMED_REFERENCE`.
   */
  reveal(reference: string): Labeled<JsonValue>;

  /**
   * Run a registered extractor on hidden content with the quarantined model.
   * The answer is stored as a new reference, labeled with the join of the
   * input labels and the context label.
   */
  extract(request: ExtractRequest, options?: CallOptions): Promise<CallResult>;

  /**
   * Read hidden content for host code, for example to show it in a UI. Does
   * not change the context label and writes no audit record.
   *
   * @throws IfcError with code `UNKNOWN_REFERENCE`, `FOREIGN_REFERENCE` or
   * `MALFORMED_REFERENCE`.
   */
  resolve(reference: string): Labeled<JsonValue>;

  /** Model-facing descriptions of every tool, including enabled built-ins. */
  describeTools(): readonly ToolDescription[];
}

const EMPTY_LABELS: Readonly<Record<string, Label>> = Object.freeze({});
const NO_EVALUATIONS: readonly PolicyEvaluation[] = Object.freeze([]);
const BASE32 = 'abcdefghijklmnopqrstuvwxyz234567';
const MAX_RECORDED_NAME = 256;
const DEFAULT_MAX_OUTPUT_BYTES = 4096;
const REVEAL_TOOL = 'ifc_reveal';
const EXTRACT_TOOL = 'ifc_extract';

function newSessionId(): string {
  const cryptoApi = (
    globalThis as { crypto?: { getRandomValues?: (array: Uint8Array) => Uint8Array } }
  ).crypto;
  if (typeof cryptoApi?.getRandomValues !== 'function') {
    throw new IfcError('INVALID_OPTIONS', 'crypto.getRandomValues is required to create a session');
  }
  const bytes = cryptoApi.getRandomValues(new Uint8Array(10));
  let id = '';
  for (const byte of bytes) {
    id += BASE32[byte & 31];
  }
  return id;
}

function isThenable(value: unknown): value is PromiseLike<unknown> {
  return (
    (typeof value === 'object' || typeof value === 'function') &&
    value !== null &&
    typeof (value as { then?: unknown }).then === 'function'
  );
}

/** A deep-frozen copy for policies and confirmation, or the original if it cannot be cloned. */
function frozenCopy(value: unknown): unknown {
  try {
    return deepFreeze(structuredClone(value));
  } catch {
    return value;
  }
}

function invalidOptions(message: string): never {
  throw new IfcError('INVALID_OPTIONS', message);
}

/** Validate a value with a Standard Schema. Throwing and malformed results count as invalid. */
async function validateWith(
  schema: ToolSpec['input'],
  value: unknown,
): Promise<{ readonly ok: true; readonly value: unknown } | { readonly ok: false }> {
  try {
    let result: unknown = schema['~standard'].validate(value);
    if (isThenable(result)) {
      result = await result;
    }
    if (typeof result === 'object' && result !== null && !(result as { issues?: unknown }).issues) {
      return { ok: true, value: (result as { value?: unknown }).value };
    }
  } catch {
    // Fall through: a validator that throws rejects the value.
  }
  return { ok: false };
}

/** Parse the arguments of a built-in tool without resolving references. */
function builtinArguments(raw: unknown): Record<string, unknown> | undefined {
  let parsed = raw;
  if (typeof raw === 'string') {
    try {
      parsed = JSON.parse(raw);
    } catch {
      return undefined;
    }
  } else if (raw === undefined || raw === null) {
    parsed = {};
  }
  return isPlainObject(parsed) ? parsed : undefined;
}

type SinkOutcome =
  | { readonly ok: true; readonly sink: ResolvedSink | undefined }
  | { readonly ok: false };

function resolveSink(
  spec: ToolSpec,
  input: unknown,
  argumentNames: readonly string[],
): SinkOutcome {
  if (spec.sink === undefined) {
    if (spec.effect !== 'external') {
      return { ok: true, sink: undefined };
    }
    return { ok: true, sink: Object.freeze({ recipients: 'anyone', arguments: argumentNames }) };
  }
  let raw: unknown;
  try {
    raw = spec.sink(input);
  } catch {
    return { ok: false };
  }
  if (!isPlainObject(raw)) {
    return { ok: false };
  }
  const { recipients, arguments: dataArguments } = raw;
  let checkedRecipients: 'anyone' | readonly string[];
  if (recipients === 'anyone') {
    checkedRecipients = 'anyone';
  } else if (
    Array.isArray(recipients) &&
    recipients.every((r) => typeof r === 'string' && r.length > 0)
  ) {
    checkedRecipients = Object.freeze([...new Set<string>(recipients)].sort());
  } else {
    return { ok: false };
  }
  let checkedArguments: readonly string[];
  if (dataArguments === undefined) {
    checkedArguments = argumentNames;
  } else if (Array.isArray(dataArguments) && dataArguments.every((a) => typeof a === 'string')) {
    checkedArguments = Object.freeze([...new Set<string>(dataArguments)]);
  } else {
    return { ok: false };
  }
  return {
    ok: true,
    sink: Object.freeze({ recipients: checkedRecipients, arguments: checkedArguments }),
  };
}

function declaredOutputLabel(
  spec: ToolSpec,
  input: unknown,
  output: unknown,
  argumentLabels: Readonly<Record<string, Label>>,
  contextLabel: Label,
): Label {
  const source = spec.outputLabel;
  if (source === undefined) {
    return RESTRICTED_UNTRUSTED;
  }
  if (typeof source !== 'function') {
    return source;
  }
  try {
    return toLabel(source({ input, output, argumentLabels, contextLabel }));
  } catch {
    return RESTRICTED_UNTRUSTED;
  }
}

function standardJsonSchema(schema: unknown): Readonly<Record<string, unknown>> | undefined {
  try {
    const props = (schema as { '~standard'?: { jsonSchema?: { input?: unknown } } })['~standard'];
    const convert = props?.jsonSchema?.input;
    if (typeof convert !== 'function') {
      return undefined;
    }
    const result: unknown = convert.call(props?.jsonSchema, { target: 'draft-2020-12' });
    return isPlainObject(result) ? deepFreeze(structuredClone(result)) : undefined;
  } catch {
    return undefined;
  }
}

interface ExtractConfig {
  readonly model: ExtractOptions['model'];
  readonly extractors: ReadonlyMap<string, ExtractorSpec>;
  readonly maxOutputBytes: number;
  readonly exposeToModel: boolean;
}

function checkExtractOptions(extract: unknown): ExtractConfig | undefined {
  if (extract === undefined) {
    return undefined;
  }
  if (!isPlainObject(extract)) {
    invalidOptions('extract must be an object');
  }
  const { model, extractors, maxOutputBytes, exposeToModel } = extract;
  if (typeof model !== 'function') {
    invalidOptions('extract.model must be a function');
  }
  if (!Array.isArray(extractors)) {
    invalidOptions('extract.extractors must be an array');
  }
  const specs = new Map<string, ExtractorSpec>();
  extractors.forEach((extractor: unknown, index: number) => {
    const spec = extractorSpec(extractor);
    if (spec === undefined) {
      invalidOptions(`extract.extractors[${index}] was not created by defineExtractor()`);
    }
    if (specs.has(spec.name)) {
      invalidOptions(`two extractors are named '${spec.name}'`);
    }
    specs.set(spec.name, spec);
  });
  const limit = maxOutputBytes ?? DEFAULT_MAX_OUTPUT_BYTES;
  if (typeof limit !== 'number' || !Number.isInteger(limit) || limit < 1 || limit > 1_048_576) {
    invalidOptions('extract.maxOutputBytes must be an integer from 1 to 1048576');
  }
  const expose = exposeToModel ?? true;
  if (typeof expose !== 'boolean') {
    invalidOptions('extract.exposeToModel must be a boolean');
  }
  return {
    model: model as ExtractOptions['model'],
    extractors: specs,
    maxOutputBytes: limit,
    exposeToModel: expose,
  };
}

function revealDescription(): ToolDescription {
  return deepFreeze({
    name: REVEAL_TOOL,
    description:
      'Show the content behind a reference such as {{ref:...}}. Revealing untrusted content means later actions that change state or send data may be blocked or need confirmation, so prefer passing references to tools or using ifc_extract.',
    inputJsonSchema: {
      type: 'object',
      properties: { reference: { type: 'string', description: 'A reference token.' } },
      required: ['reference'],
      additionalProperties: false,
    },
    builtin: true,
  });
}

function extractDescription(extractors: ReadonlyMap<string, ExtractorSpec>): ToolDescription {
  const names = [...extractors.keys()];
  const catalog = [...extractors.values()]
    .map((spec) =>
      spec.description === undefined ? spec.name : `${spec.name}: ${spec.description}`,
    )
    .join('; ');
  return deepFreeze({
    name: EXTRACT_TOOL,
    description: `Ask a separate model, which has no tools, to answer a question about hidden content and return a small structured answer as a new reference. Extractors: ${catalog}.`,
    inputJsonSchema: {
      type: 'object',
      properties: {
        extractor: { type: 'string', enum: names },
        input: {
          anyOf: [
            { type: 'string', description: 'A reference token.' },
            { type: 'array', items: { type: 'string' }, minItems: 1 },
          ],
        },
        question: { type: 'string' },
      },
      required: ['extractor', 'input'],
      additionalProperties: false,
    },
    builtin: true,
  });
}

interface DenialFields {
  readonly kind?: AuditRecord['kind'];
  readonly tool: string;
  readonly toolCallId: string | undefined;
  readonly effect: Effect | undefined;
  readonly argumentLabels: Readonly<Record<string, Label>>;
  readonly contextLabel: Label;
  readonly code: DenialCode;
  readonly reason: string;
  readonly decidedBy: string;
  readonly confirmation: AuditRecord['confirmation'];
  readonly evaluations: readonly PolicyEvaluation[];
}

/**
 * Create a session for one agent conversation.
 *
 * @throws IfcError with code `INVALID_OPTIONS`, `INVALID_POLICY`,
 * `INVALID_LABEL` or `DUPLICATE_TOOL` for bad configuration.
 */
export function createSession(options: SessionOptions): Session {
  if (!isPlainObject(options)) {
    invalidOptions('options must be an object');
  }
  const {
    tools,
    policies,
    principal,
    hideUntrusted,
    confirm,
    extract,
    exposeReveal,
    initialContext,
    now,
  } = options;

  if (!Array.isArray(tools)) {
    invalidOptions('tools must be an array');
  }
  const specs = new Map<string, ToolSpec>();
  tools.forEach((tool, index) => {
    const spec = toolSpec(tool);
    if (spec === undefined) {
      invalidOptions(`tools[${index}] was not created by defineTool()`);
    }
    if (specs.has(spec.name)) {
      throw new IfcError('DUPLICATE_TOOL', `two tools are named '${spec.name}'`);
    }
    specs.set(spec.name, spec);
  });

  let activePolicies: readonly Policy[];
  if (policies === undefined) {
    activePolicies = Object.freeze([trustedAction(), noExfiltration()]);
  } else if (Array.isArray(policies)) {
    policies.forEach((policy, index) => {
      if (!isPolicy(policy)) {
        throw new IfcError(
          'INVALID_POLICY',
          `policies[${index}] needs a name and a check function`,
        );
      }
      for (const name of policyTools(policy)) {
        if (!specs.has(name)) {
          invalidOptions(`policy '${policy.name}' refers to unknown tool '${name}'`);
        }
      }
    });
    activePolicies = Object.freeze([...policies]);
  } else {
    invalidOptions('policies must be an array');
  }

  if (principal !== undefined && (typeof principal !== 'string' || principal.length === 0)) {
    invalidOptions('principal must be a non-empty string');
  }
  const hide = hideUntrusted ?? true;
  if (typeof hide !== 'boolean') {
    invalidOptions('hideUntrusted must be a boolean');
  }
  const revealEnabled = exposeReveal ?? hide;
  if (typeof revealEnabled !== 'boolean') {
    invalidOptions('exposeReveal must be a boolean');
  }
  if (confirm !== undefined && typeof confirm !== 'function') {
    invalidOptions('confirm must be a function');
  }
  const extraction = checkExtractOptions(extract);
  const extractEnabled = extraction?.exposeToModel === true;
  if (now !== undefined && typeof now !== 'function') {
    invalidOptions('now must be a function');
  }

  const sessionId = newSessionId();
  const store = createReferenceStore(sessionId);
  let contextLabel: Label = initialContext === undefined ? PUBLIC_TRUSTED : toLabel(initialContext);
  const records: AuditRecord[] = [];
  let seq = 0;

  function clock(): number {
    try {
      const time = (now ?? Date.now)();
      return Number.isFinite(time) ? time : 0;
    } catch {
      return 0;
    }
  }

  function writeRecord(
    fields: Omit<AuditRecord, 'seq' | 'time' | 'sessionId' | 'principal'>,
  ): AuditRecord {
    seq += 1;
    const record: AuditRecord = Object.freeze({
      seq,
      time: clock(),
      sessionId,
      principal,
      ...fields,
    });
    records.push(record);
    return record;
  }

  function deniedResult(fields: DenialFields): CallDenied {
    const audit = writeRecord({
      kind: fields.kind ?? 'tool-call',
      tool: fields.tool,
      toolCallId: fields.toolCallId,
      effect: fields.effect,
      argumentLabels: fields.argumentLabels,
      contextLabel: fields.contextLabel,
      decision: 'deny',
      confirmation: fields.confirmation,
      decidedBy: fields.decidedBy,
      code: fields.code,
      reason: fields.reason,
      evaluations: fields.evaluations,
    });
    return Object.freeze({
      status: 'denied',
      tool: fields.tool,
      modelView: deepFreeze({ error: 'denied', code: fields.code, reason: fields.reason }),
      audit,
      code: fields.code,
      reason: fields.reason,
    });
  }

  function failedResult(
    tool: string,
    code: 'TOOL_FAILED' | 'OUTPUT_NOT_JSON',
    error: unknown,
    audit: AuditRecord,
  ): CallFailed {
    return Object.freeze({
      status: 'error',
      tool,
      modelView: deepFreeze({ error: 'tool_failed', code }),
      audit,
      code,
      error,
    });
  }

  /** Replace untrusted nodes with references and compute what the model sees. */
  function render(node: OutputNode): { readonly json: JsonValue; readonly visible: Label } {
    if (!hide || node.subtree.integrity === 'trusted') {
      return { json: node.json, visible: node.subtree };
    }
    if (node.label.integrity === 'untrusted') {
      return { json: store.put(node.json, node.subtree), visible: PUBLIC_TRUSTED };
    }
    let visible = node.label;
    if (node.items !== undefined) {
      const items = node.items.map((child) => {
        const rendered = render(child);
        visible = joinTwo(visible, rendered.visible);
        return rendered.json;
      });
      return { json: Object.freeze(items), visible };
    }
    const entries = (node.entries ?? []).map(([key, child]) => {
      const rendered = render(child);
      visible = joinTwo(visible, rendered.visible);
      return [key, rendered.json] as const;
    });
    return { json: Object.freeze(objectFromEntries(entries)), visible };
  }

  function revealStored(stored: StoredValue, toolCallId: string | undefined): AuditRecord {
    const before = contextLabel;
    contextLabel = joinTwo(contextLabel, stored.label);
    return writeRecord({
      kind: 'reveal',
      tool: REVEAL_TOOL,
      toolCallId,
      effect: undefined,
      argumentLabels: Object.freeze({ reference: stored.label }),
      contextLabel: before,
      decision: 'allow',
      confirmation: 'not-required',
      decidedBy: null,
      code: null,
      reason: null,
      evaluations: NO_EVALUATIONS,
    });
  }

  function callReveal(args: unknown, toolCallId: string | undefined): CallResult {
    const base = {
      kind: 'reveal' as const,
      tool: REVEAL_TOOL,
      toolCallId,
      effect: undefined,
      argumentLabels: EMPTY_LABELS,
      contextLabel,
      decidedBy: 'runtime',
      confirmation: 'not-required' as const,
      evaluations: NO_EVALUATIONS,
    };
    const reference = builtinArguments(args)?.reference;
    if (typeof reference !== 'string') {
      return deniedResult({
        ...base,
        code: 'INVALID_ARGUMENTS',
        reason: 'ifc_reveal needs a reference string',
      });
    }
    const lookup = store.lookupToken(reference);
    if (!lookup.ok) {
      return deniedResult({ ...base, code: lookup.code, reason: lookup.reason });
    }
    const audit = revealStored(lookup.stored, toolCallId);
    return Object.freeze({
      status: 'ok',
      tool: REVEAL_TOOL,
      modelView: lookup.stored.value,
      audit,
      output: lookup.stored.value,
      label: lookup.stored.label,
    });
  }

  async function runExtract(
    request: unknown,
    signal: AbortSignal | undefined,
    toolCallId: string | undefined,
  ): Promise<CallResult> {
    const callContext = contextLabel;
    if (signal?.aborted) {
      throw signal.reason;
    }
    const base = {
      kind: 'extract' as const,
      tool: EXTRACT_TOOL,
      toolCallId,
      effect: undefined,
      contextLabel: callContext,
      decidedBy: 'runtime',
      confirmation: 'not-required' as const,
      evaluations: NO_EVALUATIONS,
    };
    const invalidRequest = (reason: string): CallDenied =>
      deniedResult({ ...base, argumentLabels: EMPTY_LABELS, code: 'INVALID_ARGUMENTS', reason });

    if (!isPlainObject(request)) {
      return invalidRequest('ifc_extract needs an object with extractor and input');
    }
    const { extractor: extractorName, input, question } = request;
    if (question !== undefined && typeof question !== 'string') {
      return invalidRequest('question must be a string');
    }
    const spec =
      typeof extractorName === 'string' ? extraction?.extractors.get(extractorName) : undefined;
    if (extraction === undefined || spec === undefined) {
      return deniedResult({
        ...base,
        argumentLabels: EMPTY_LABELS,
        code: 'UNKNOWN_EXTRACTOR',
        reason: 'there is no extractor with this name',
      });
    }
    const single = typeof input === 'string';
    const tokens: unknown[] | undefined = single
      ? [input]
      : Array.isArray(input) && input.length > 0
        ? input
        : undefined;
    if (tokens === undefined || !tokens.every((token) => typeof token === 'string')) {
      return invalidRequest('input must be a reference or a non-empty array of references');
    }
    const stored: StoredValue[] = [];
    for (const token of tokens as string[]) {
      const lookup = store.lookupToken(token);
      if (!lookup.ok) {
        return deniedResult({
          ...base,
          argumentLabels: EMPTY_LABELS,
          code: lookup.code,
          reason: lookup.reason,
        });
      }
      stored.push(lookup.stored);
    }

    const inputLabel = joinAll(stored.map((item) => item.label));
    const argumentLabels: Readonly<Record<string, Label>> = Object.freeze(
      question === undefined ? { input: inputLabel } : { input: inputLabel, question: callContext },
    );
    const resultLabel = joinTwo(inputLabel, callContext);
    const failure = (code: DenialCode, reason: string): CallDenied =>
      deniedResult({ ...base, argumentLabels, code, reason });

    const modelInput: JsonValue = single
      ? (stored[0] as StoredValue).value
      : Object.freeze(stored.map((item) => item.value));
    let answer: unknown;
    try {
      answer = await extraction.model(
        Object.freeze({
          instructions: spec.instructions,
          question,
          input: modelInput,
          schema: spec.schema,
          jsonSchema: standardJsonSchema(spec.schema),
          signal,
        }),
      );
    } catch {
      return failure('EXTRACT_FAILED', 'the extraction model failed');
    }
    const validated = await validateWith(spec.schema, answer);
    if (!validated.ok) {
      return failure(
        'EXTRACT_INVALID_OUTPUT',
        `the answer does not match the schema of extractor '${spec.name}'`,
      );
    }
    let tree: OutputNode;
    try {
      tree = buildOutputTree(validated.value, resultLabel, resultLabel);
    } catch {
      return failure('EXTRACT_INVALID_OUTPUT', 'the answer is not JSON-compatible');
    }
    if (utf8Length(JSON.stringify(tree.json)) > extraction.maxOutputBytes) {
      return failure(
        'EXTRACT_OUTPUT_TOO_LARGE',
        `the answer is larger than ${extraction.maxOutputBytes} bytes`,
      );
    }

    const audit = writeRecord({
      kind: 'extract',
      tool: EXTRACT_TOOL,
      toolCallId,
      effect: undefined,
      argumentLabels,
      contextLabel: callContext,
      decision: 'allow',
      confirmation: 'not-required',
      decidedBy: null,
      code: null,
      reason: null,
      evaluations: NO_EVALUATIONS,
    });
    // Stored values are always untrusted, so the answer is too: it stays hidden.
    return Object.freeze({
      status: 'ok',
      tool: EXTRACT_TOOL,
      modelView: store.put(tree.json, tree.subtree),
      audit,
      output: tree.json,
      label: tree.subtree,
    });
  }

  async function callTool(
    name: string,
    args: unknown,
    callOptions?: CallOptions,
  ): Promise<CallResult> {
    const callContext = contextLabel;
    const signal = callOptions?.signal;
    const toolCallId =
      typeof callOptions?.toolCallId === 'string' ? callOptions.toolCallId : undefined;
    if (signal?.aborted) {
      throw signal.reason;
    }

    const toolName = typeof name === 'string' ? name : String(name);
    if (toolName === REVEAL_TOOL && revealEnabled) {
      return callReveal(args, toolCallId);
    }
    if (toolName === EXTRACT_TOOL && extractEnabled) {
      return runExtract(builtinArguments(args), signal, toolCallId);
    }
    const spec = specs.get(toolName);
    const base = { toolCallId, contextLabel: callContext, evaluations: NO_EVALUATIONS };
    if (spec === undefined) {
      return deniedResult({
        ...base,
        tool: toolName.slice(0, MAX_RECORDED_NAME),
        effect: undefined,
        argumentLabels: EMPTY_LABELS,
        code: 'UNKNOWN_TOOL',
        reason: 'there is no tool with this name',
        decidedBy: 'runtime',
        confirmation: 'not-required',
      });
    }
    const known = {
      ...base,
      tool: spec.name,
      effect: spec.effect,
      decidedBy: 'runtime',
      confirmation: 'not-required' as const,
    };

    const resolved = resolveArguments(args, callContext, (text) =>
      store.resolveString(text, callContext),
    );
    if (!resolved.ok) {
      return deniedResult({
        ...known,
        argumentLabels: EMPTY_LABELS,
        code: resolved.code,
        reason: resolved.reason,
      });
    }

    const validated = await validateWith(spec.input, resolved.value);
    if (!validated.ok) {
      return deniedResult({
        ...known,
        argumentLabels: EMPTY_LABELS,
        code: 'INVALID_ARGUMENTS',
        reason: `arguments do not match the input schema of tool '${spec.name}'`,
      });
    }
    const input = validated.value;

    const argumentNames = isPlainObject(input) ? Object.keys(input) : [...resolved.labels.keys()];
    const argumentLabels: Readonly<Record<string, Label>> = Object.freeze(
      objectFromEntries(
        argumentNames.map((key) => [key, resolved.labels.get(key) ?? callContext] as const),
      ),
    );
    const policyInput = frozenCopy(input);
    const sinkOutcome = resolveSink(spec, policyInput, Object.freeze(argumentNames));
    if (!sinkOutcome.ok) {
      return deniedResult({
        ...known,
        argumentLabels,
        code: 'POLICY_ERROR',
        reason: `the sink function of tool '${spec.name}' failed or returned an invalid sink`,
      });
    }
    const sink = sinkOutcome.sink;
    const dataNames = sink === undefined ? argumentNames : sink.arguments;
    const dataLabel = joinAll(
      dataNames.flatMap((key) => {
        const found = Object.hasOwn(argumentLabels, key) ? argumentLabels[key] : undefined;
        return found === undefined ? [] : [found];
      }),
    );

    const policyContext: PolicyContext = Object.freeze({
      tool: Object.freeze({ name: spec.name, effect: spec.effect }),
      input: policyInput,
      argumentLabels,
      dataLabel,
      contextLabel: callContext,
      sink,
      principal,
    });
    const verdict = evaluatePolicies(activePolicies, policyContext);
    const decided = { ...known, argumentLabels, evaluations: verdict.evaluations };

    if (verdict.kind === 'deny') {
      return deniedResult({
        ...decided,
        code: verdict.error ? 'POLICY_ERROR' : 'POLICY_DENIED',
        reason: verdict.reason,
        decidedBy: verdict.policy,
      });
    }

    let confirmation: AuditRecord['confirmation'] = 'not-required';
    if (verdict.kind === 'confirm') {
      const fromPolicy = { ...decided, reason: verdict.reason, decidedBy: verdict.policy };
      if (confirm === undefined) {
        return deniedResult({
          ...fromPolicy,
          code: 'CONFIRMATION_UNAVAILABLE',
          confirmation: 'unavailable',
        });
      }
      let answer: 'approved' | 'rejected' | 'unavailable';
      try {
        const approved = await confirm(
          Object.freeze({
            sessionId,
            tool: policyContext.tool,
            input: policyInput,
            argumentLabels,
            contextLabel: callContext,
            sink,
            reasons: verdict.reasons,
            signal,
          }),
        );
        answer = approved === true ? 'approved' : 'rejected';
      } catch {
        answer = 'unavailable';
      }
      if (answer !== 'approved') {
        return deniedResult({
          ...fromPolicy,
          code: answer === 'rejected' ? 'CONFIRMATION_REJECTED' : 'CONFIRMATION_UNAVAILABLE',
          confirmation: answer,
        });
      }
      confirmation = 'approved';
    }

    const audit = writeRecord({
      kind: 'tool-call',
      tool: spec.name,
      toolCallId,
      effect: spec.effect,
      argumentLabels,
      contextLabel: callContext,
      decision: 'allow',
      confirmation,
      decidedBy: verdict.kind === 'confirm' ? verdict.policy : null,
      code: null,
      reason: verdict.kind === 'confirm' ? verdict.reason : null,
      evaluations: verdict.evaluations,
    });

    if (signal?.aborted) {
      throw signal.reason;
    }

    let output: unknown;
    try {
      output = await spec.execute(input, Object.freeze({ signal, sessionId, toolCallId }));
    } catch (error) {
      return failedResult(spec.name, 'TOOL_FAILED', error, audit);
    }

    const declared = declaredOutputLabel(spec, input, output, argumentLabels, callContext);
    const floor = joinAll([callContext, ...Object.values(argumentLabels)]);
    let tree: OutputNode;
    try {
      tree = buildOutputTree(output, declared, floor);
    } catch (error) {
      return failedResult(spec.name, 'OUTPUT_NOT_JSON', error, audit);
    }

    const rendered = render(tree);
    contextLabel = joinTwo(contextLabel, rendered.visible);
    return Object.freeze({
      status: 'ok',
      tool: spec.name,
      modelView: rendered.json,
      audit,
      output: tree.json,
      label: tree.subtree,
    });
  }

  function lookupOrThrow(reference: string): StoredValue {
    const lookup = store.lookupToken(reference);
    if (!lookup.ok) {
      throw new IfcError(lookup.code, lookup.reason);
    }
    return lookup.stored;
  }

  function reveal(reference: string): Labeled<JsonValue> {
    const lookup = store.lookupToken(reference);
    if (!lookup.ok) {
      deniedResult({
        kind: 'reveal',
        tool: REVEAL_TOOL,
        toolCallId: undefined,
        effect: undefined,
        argumentLabels: EMPTY_LABELS,
        contextLabel,
        code: lookup.code,
        reason: lookup.reason,
        decidedBy: 'runtime',
        confirmation: 'not-required',
        evaluations: NO_EVALUATIONS,
      });
      throw new IfcError(lookup.code, lookup.reason);
    }
    revealStored(lookup.stored, undefined);
    return labeled(lookup.stored.value, lookup.stored.label);
  }

  function resolve(reference: string): Labeled<JsonValue> {
    const stored = lookupOrThrow(reference);
    return labeled(stored.value, stored.label);
  }

  function extractFromHost(
    request: ExtractRequest,
    callOptions?: CallOptions,
  ): Promise<CallResult> {
    const toolCallId =
      typeof callOptions?.toolCallId === 'string' ? callOptions.toolCallId : undefined;
    return runExtract(request, callOptions?.signal, toolCallId);
  }

  function observe(seen: Label): void {
    contextLabel = joinTwo(contextLabel, toLabel(seen));
  }

  function describeTools(): readonly ToolDescription[] {
    const described: ToolDescription[] = [...specs.values()].map((spec) =>
      Object.freeze({
        name: spec.name,
        description: spec.description,
        inputJsonSchema:
          spec.inputJsonSchema === undefined
            ? standardJsonSchema(spec.input)
            : deepFreeze(structuredClone(spec.inputJsonSchema)),
        builtin: false,
      }),
    );
    if (revealEnabled) {
      described.push(revealDescription());
    }
    if (extractEnabled) {
      described.push(extractDescription(extraction.extractors));
    }
    return Object.freeze(described);
  }

  return Object.freeze({
    get id(): string {
      return sessionId;
    },
    get contextLabel(): Label {
      return contextLabel;
    },
    get auditLog(): readonly AuditRecord[] {
      return Object.freeze(records.slice());
    },
    callTool,
    observe,
    reveal,
    extract: extractFromHost,
    resolve,
    describeTools,
  });
}
