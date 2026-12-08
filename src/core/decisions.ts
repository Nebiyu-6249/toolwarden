import { IfcError } from './errors.js';
import type { Label } from './labels.js';
import type { Effect } from './tools.js';

/** The result of a policy check. Frozen. */
export type Decision =
  | { readonly kind: 'allow' }
  | { readonly kind: 'deny'; readonly reason: string }
  | { readonly kind: 'confirm'; readonly reason: string };

const ALLOW: Decision = Object.freeze({ kind: 'allow' });

function withReason(kind: 'deny' | 'confirm', reason: unknown): Decision {
  if (typeof reason !== 'string' || reason.length === 0) {
    throw new IfcError('INVALID_POLICY', `${kind}() needs a non-empty reason`);
  }
  return Object.freeze({ kind, reason });
}

/** Allow the call. */
export function allow(): Decision {
  return ALLOW;
}

/**
 * Deny the call. The reason is shown to the planning model, so it must not
 * contain argument values or other data from tool output.
 *
 * @throws IfcError with code `INVALID_POLICY` when the reason is empty.
 */
export function deny(reason: string): Decision {
  return withReason('deny', reason);
}

/**
 * Ask a human to confirm the call. The reason is shown to the planning model
 * if the call is rejected, so it must not contain data from tool output.
 *
 * @throws IfcError with code `INVALID_POLICY` when the reason is empty.
 */
export function confirm(reason: string): Decision {
  return withReason('confirm', reason);
}

/**
 * A copy of a decision in canonical frozen form, or undefined when `value`
 * is not a valid decision.
 *
 * @internal
 */
export function toDecision(value: unknown): Decision | undefined {
  if (typeof value !== 'object' || value === null) {
    return undefined;
  }
  const { kind, reason } = value as { kind?: unknown; reason?: unknown };
  if (kind === 'allow') {
    return ALLOW;
  }
  if ((kind === 'deny' || kind === 'confirm') && typeof reason === 'string' && reason.length > 0) {
    return Object.freeze({ kind, reason });
  }
  return undefined;
}

/** A sink after the tool's `sink` function ran: recipients and data arguments. */
export interface ResolvedSink {
  readonly recipients: 'anyone' | readonly string[];
  readonly arguments: readonly string[];
}

/** Everything a policy may look at. Frozen. */
export interface PolicyContext {
  readonly tool: { readonly name: string; readonly effect: Effect };
  /** Validated input with references resolved. A frozen copy when the input can be cloned. */
  readonly input: unknown;
  readonly argumentLabels: Readonly<Record<string, Label>>;
  /** Join of the labels of the sink's data arguments, or of all arguments when there is no sink. */
  readonly dataLabel: Label;
  readonly contextLabel: Label;
  readonly sink: ResolvedSink | undefined;
  readonly principal: string | undefined;
}

/**
 * A deterministic, synchronous policy. A policy that throws, returns a
 * Promise, or returns anything other than a valid {@link Decision} counts as
 * a deny.
 */
export interface Policy {
  readonly name: string;
  check(context: PolicyContext): Decision;
}

/** How a built-in policy reacts to a violation. */
export type OnViolation = 'deny' | 'confirm';

class PolicyImpl implements Policy {
  readonly name: string;
  readonly check: (context: PolicyContext) => Decision;
  readonly #tools: readonly string[];

  constructor(name: string, check: (context: PolicyContext) => Decision, tools: readonly string[]) {
    this.name = name;
    this.check = check;
    this.#tools = tools;
    Object.freeze(this);
  }

  static toolsOf(candidate: unknown): readonly string[] {
    return typeof candidate === 'object' && candidate !== null && #tools in candidate
      ? candidate.#tools
      : [];
  }
}

function checkName(name: unknown): asserts name is string {
  if (typeof name !== 'string' || name.length === 0) {
    throw new IfcError('INVALID_POLICY', 'a policy needs a non-empty name');
  }
}

/**
 * Validate and freeze a custom policy.
 *
 * @throws IfcError with code `INVALID_POLICY`.
 */
export function definePolicy(name: string, check: (context: PolicyContext) => Decision): Policy {
  checkName(name);
  if (typeof check !== 'function') {
    throw new IfcError('INVALID_POLICY', `policy '${name}': check must be a function`);
  }
  return new PolicyImpl(name, check, []);
}

/**
 * A built-in policy that refers to tools by name, so that the session can
 * reject names that are not registered.
 *
 * @internal
 */
export function definePolicyWithTools(
  name: string,
  check: (context: PolicyContext) => Decision,
  tools: readonly string[],
): Policy {
  return new PolicyImpl(name, check, Object.freeze([...tools]));
}

/** Tool names a policy refers to. Empty for custom policies. @internal */
export function policyTools(policy: unknown): readonly string[] {
  return PolicyImpl.toolsOf(policy);
}

/** True when `value` has the shape of a policy. @internal */
export function isPolicy(value: unknown): value is Policy {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const { name, check } = value as { name?: unknown; check?: unknown };
  return typeof name === 'string' && name.length > 0 && typeof check === 'function';
}
