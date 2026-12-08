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
import { deepFreeze, isPlainObject, type JsonValue, objectFromEntries } from './json.js';
import {
  joinAll,
  joinTwo,
  type Label,
  PUBLIC_TRUSTED,
  RESTRICTED_UNTRUSTED,
  toLabel,
} from './labels.js';
import { buildOutputTree } from './output.js';
import { noExfiltration, trustedAction } from './policies/index.js';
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
  /** Called when a policy asks for confirmation. Without it, such calls are denied. */
  readonly confirm?: ConfirmHandler;
  /** Starting context label. Default {@link PUBLIC_TRUSTED}, because the user's prompt is trusted. */
  readonly initialContext?: Label;
  /** Clock for audit timestamps, in epoch milliseconds. Default `Date.now`. */
  readonly now?: () => number;
}

/** Per-call options. */
export interface CallOptions {
  /**
   * Aborts the call. If it is aborted before the tool runs, `callTool`
   * rejects with `signal.reason` and the tool does not run. Once the tool is
   * running, the signal is passed to it and the tool decides.
   */
  readonly signal?: AbortSignal;
  /** The model's tool call id, copied into the execute context and the audit record. */
  readonly toolCallId?: string;
}

/** A call that ran and returned output. Frozen. */
export interface CallOk {
  readonly status: 'ok';
  readonly tool: string;
  /** Send exactly this back to the model. */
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

/** The outcome of {@link Session.callTool}. */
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
 * log and stored values, lives on the session.
 */
export interface Session {
  /** Random identifier of this session. */
  readonly id: string;
  /** Current context label: the join of everything the planning model has seen. */
  readonly contextLabel: Label;
  /** Frozen snapshot of every audit record so far, oldest first. */
  readonly auditLog: readonly AuditRecord[];

  /**
   * Check one tool call from the model and run it if every policy allows it.
   * Never throws for problems caused by the model: unknown tools, bad
   * arguments and denials are returned as results.
   */
  callTool(name: string, args: unknown, options?: CallOptions): Promise<CallResult>;

  /**
   * Record that the model has seen content with this label outside
   * `callTool`, for example data the host put into the prompt.
   *
   * @throws IfcError with code `INVALID_LABEL`.
   */
  observe(label: Label): void;

  /** Model-facing descriptions of every tool. */
  describeTools(): readonly ToolDescription[];
}

const EMPTY_LABELS: Readonly<Record<string, Label>> = Object.freeze({});
const NO_EVALUATIONS: readonly PolicyEvaluation[] = Object.freeze([]);
const BASE32 = 'abcdefghijklmnopqrstuvwxyz234567';
const MAX_RECORDED_NAME = 256;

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

interface DenialFields {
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
  const { tools, policies, principal, confirm, initialContext, now } = options;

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
  if (confirm !== undefined && typeof confirm !== 'function') {
    invalidOptions('confirm must be a function');
  }
  if (now !== undefined && typeof now !== 'function') {
    invalidOptions('now must be a function');
  }

  const sessionId = newSessionId();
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
      kind: 'tool-call',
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

    const resolved = resolveArguments(args, callContext);
    if (!resolved.ok) {
      return deniedResult({
        ...known,
        argumentLabels: EMPTY_LABELS,
        code: resolved.code,
        reason: resolved.reason,
      });
    }

    let input: unknown;
    let valid = false;
    try {
      let result: unknown = spec.input['~standard'].validate(resolved.value);
      if (isThenable(result)) {
        result = await result;
      }
      if (
        typeof result === 'object' &&
        result !== null &&
        !(result as { issues?: unknown }).issues
      ) {
        input = (result as { value?: unknown }).value;
        valid = true;
      }
    } catch {
      valid = false;
    }
    if (!valid) {
      return deniedResult({
        ...known,
        argumentLabels: EMPTY_LABELS,
        code: 'INVALID_ARGUMENTS',
        reason: `arguments do not match the input schema of tool '${spec.name}'`,
      });
    }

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
    let tree: ReturnType<typeof buildOutputTree>;
    try {
      tree = buildOutputTree(output, declared, floor);
    } catch (error) {
      return failedResult(spec.name, 'OUTPUT_NOT_JSON', error, audit);
    }

    contextLabel = joinTwo(contextLabel, tree.subtree);
    return Object.freeze({
      status: 'ok',
      tool: spec.name,
      modelView: tree.json,
      audit,
      output: tree.json,
      label: tree.subtree,
    });
  }

  function observe(seen: Label): void {
    contextLabel = joinTwo(contextLabel, toLabel(seen));
  }

  function describeTools(): readonly ToolDescription[] {
    return Object.freeze(
      [...specs.values()].map((spec) =>
        Object.freeze({
          name: spec.name,
          description: spec.description,
          inputJsonSchema:
            spec.inputJsonSchema === undefined
              ? standardJsonSchema(spec.input)
              : deepFreeze(structuredClone(spec.inputJsonSchema)),
          builtin: false,
        }),
      ),
    );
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
    describeTools,
  });
}
