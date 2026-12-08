import type { DenialCode } from './errors.js';
import type { Label } from './labels.js';
import type { Effect } from './tools.js';

/** One policy's verdict on one call. */
export interface PolicyEvaluation {
  readonly policy: string;
  readonly decision: 'allow' | 'deny' | 'confirm';
  readonly reason: string | null;
}

/**
 * One frozen record per decision. Records hold labels, never argument values,
 * so the log can be stored without copying user data.
 */
export interface AuditRecord {
  /** 1-based, increasing, per session. */
  readonly seq: number;
  /** Epoch milliseconds from the session's clock. */
  readonly time: number;
  readonly sessionId: string;
  readonly principal: string | undefined;
  readonly kind: 'tool-call' | 'reveal' | 'extract';
  readonly tool: string;
  readonly toolCallId: string | undefined;
  /** Undefined for an unknown tool and for the built-in tools `ifc_reveal` and `ifc_extract`. */
  readonly effect: Effect | undefined;
  readonly argumentLabels: Readonly<Record<string, Label>>;
  readonly contextLabel: Label;
  readonly decision: 'allow' | 'deny';
  readonly confirmation: 'not-required' | 'approved' | 'rejected' | 'unavailable';
  /**
   * The policy that decided: `'runtime'` for checks that run before policies,
   * the first denying or confirming policy otherwise, and null when every
   * policy allowed the call.
   */
  readonly decidedBy: string | null;
  readonly code: DenialCode | null;
  readonly reason: string | null;
  readonly evaluations: readonly PolicyEvaluation[];
}
