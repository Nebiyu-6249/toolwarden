import type { PolicyEvaluation } from './audit.js';
import { type Policy, type PolicyContext, toDecision } from './decisions.js';

/**
 * Combined verdict of every policy on one call.
 *
 * @internal
 */
export type EngineVerdict =
  | { readonly kind: 'allow'; readonly evaluations: readonly PolicyEvaluation[] }
  | {
      readonly kind: 'deny';
      readonly policy: string;
      readonly reason: string;
      readonly error: boolean;
      readonly evaluations: readonly PolicyEvaluation[];
    }
  | {
      readonly kind: 'confirm';
      readonly policy: string;
      readonly reason: string;
      readonly reasons: readonly { readonly policy: string; readonly reason: string }[];
      readonly evaluations: readonly PolicyEvaluation[];
    };

function isThenable(value: unknown): value is PromiseLike<unknown> {
  return (
    (typeof value === 'object' || typeof value === 'function') &&
    value !== null &&
    typeof (value as { then?: unknown }).then === 'function'
  );
}

/**
 * Run every policy, in order, and combine the results: any deny wins, then
 * any confirm, else allow. A policy that throws, returns a Promise or returns
 * a malformed decision counts as a deny.
 *
 * @internal
 */
export function evaluatePolicies(
  policies: readonly Policy[],
  context: PolicyContext,
): EngineVerdict {
  const evaluations: PolicyEvaluation[] = [];
  let firstDeny: { policy: string; reason: string; error: boolean } | undefined;
  const confirms: { readonly policy: string; readonly reason: string }[] = [];

  for (const policy of policies) {
    let outcome: unknown;
    let failure: string | undefined;
    try {
      outcome = policy.check(context);
    } catch {
      failure = 'the policy threw an error';
    }
    if (failure === undefined && isThenable(outcome)) {
      // Swallow a late rejection; the call is already denied.
      Promise.resolve(outcome).catch(() => {});
      failure = 'the policy returned a Promise; policies must be synchronous';
    }
    const decision = failure === undefined ? toDecision(outcome) : undefined;
    if (decision === undefined) {
      const reason = failure ?? 'the policy returned an invalid decision';
      evaluations.push(Object.freeze({ policy: policy.name, decision: 'deny', reason }));
      firstDeny ??= { policy: policy.name, reason, error: true };
      continue;
    }
    if (decision.kind === 'allow') {
      evaluations.push(Object.freeze({ policy: policy.name, decision: 'allow', reason: null }));
      continue;
    }
    evaluations.push(
      Object.freeze({ policy: policy.name, decision: decision.kind, reason: decision.reason }),
    );
    if (decision.kind === 'deny') {
      firstDeny ??= { policy: policy.name, reason: decision.reason, error: false };
    } else {
      confirms.push(Object.freeze({ policy: policy.name, reason: decision.reason }));
    }
  }

  const frozen = Object.freeze(evaluations);
  if (firstDeny !== undefined) {
    return { kind: 'deny', ...firstDeny, evaluations: frozen };
  }
  const first = confirms[0];
  if (first !== undefined) {
    return {
      kind: 'confirm',
      policy: first.policy,
      reason: first.reason,
      reasons: Object.freeze(confirms),
      evaluations: frozen,
    };
  }
  return { kind: 'allow', evaluations: frozen };
}
