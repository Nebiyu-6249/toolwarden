import type { StringResolution } from './arguments.js';
import type { DenialCode } from './errors.js';
import type { JsonValue } from './json.js';
import { joinTwo, type Label } from './labels.js';

/**
 * A value held in a session's reference store.
 *
 * @internal
 */
export interface StoredValue {
  readonly value: JsonValue;
  readonly label: Label;
}

/** @internal */
export interface LookupFailure {
  readonly ok: false;
  readonly code: DenialCode;
  readonly reason: string;
}

/** @internal */
export type Lookup = { readonly ok: true; readonly stored: StoredValue } | LookupFailure;

/**
 * A session's private store of hidden values.
 *
 * @internal
 */
export interface ReferenceStore {
  /** Store a value and return its token. */
  put(value: JsonValue, label: Label): string;
  /** Look up a string that must be exactly one token. */
  lookupToken(text: string): Lookup;
  /** Resolve every token inside an argument string. */
  resolveString(text: string, context: Label): StringResolution;
}

const MALFORMED: LookupFailure = Object.freeze({
  ok: false,
  code: 'MALFORMED_REFERENCE',
  reason: 'the text contains a malformed reference',
});
const FOREIGN: LookupFailure = Object.freeze({
  ok: false,
  code: 'FOREIGN_REFERENCE',
  reason: 'the reference belongs to another session',
});
const UNKNOWN: LookupFailure = Object.freeze({
  ok: false,
  code: 'UNKNOWN_REFERENCE',
  reason: 'the reference is not known in this session',
});

/** Text of a stored value when it is embedded inside a larger string. */
function embeddedText(value: JsonValue): string {
  return typeof value === 'string' ? value : JSON.stringify(value);
}

/**
 * Create the reference store for one session.
 *
 * Tokens look like `{{ref:k3f9q2x7ab:4}}`: the session tag and a counter. The
 * token carries no label. Any text that starts like a token (`{{ref:`, in any
 * case and with any spacing) but is not a well-formed token is rejected, so
 * lookalikes fail closed.
 *
 * @internal
 */
export function createReferenceStore(sessionTag: string): ReferenceStore {
  const values = new Map<number, StoredValue>();
  let counter = 0;

  function lookupAt(text: string, index: number): { lookup: Lookup; end: number } {
    const canonical = /\{\{ref:([a-z2-7]{10}):([1-9][0-9]{0,8})\}\}/y;
    canonical.lastIndex = index;
    const match = canonical.exec(text);
    if (match === null) {
      return { lookup: MALFORMED, end: index };
    }
    const end = index + match[0].length;
    if (match[1] !== sessionTag) {
      return { lookup: FOREIGN, end };
    }
    const stored = values.get(Number(match[2]));
    return { lookup: stored === undefined ? UNKNOWN : { ok: true, stored }, end };
  }

  return {
    put(value, valueLabel) {
      counter += 1;
      values.set(counter, Object.freeze({ value, label: valueLabel }));
      return `{{ref:${sessionTag}:${counter}}}`;
    },

    lookupToken(text) {
      if (typeof text !== 'string') {
        return MALFORMED;
      }
      const { lookup, end } = lookupAt(text, 0);
      if (lookup.ok && end !== text.length) {
        return MALFORMED;
      }
      return lookup;
    },

    resolveString(text, context) {
      const opener = /\{\{\s*ref\s*:/gi;
      const starts: number[] = [];
      for (let match = opener.exec(text); match !== null; match = opener.exec(text)) {
        starts.push(match.index);
      }
      if (starts.length === 0) {
        return { kind: 'literal' };
      }
      let resolvedText = '';
      let position = 0;
      let joined = context;
      // A well-formed token contains no opener, so the starts never overlap a token.
      for (const start of starts) {
        const { lookup, end } = lookupAt(text, start);
        if (!lookup.ok) {
          return { kind: 'error', code: lookup.code, reason: lookup.reason };
        }
        if (start === 0 && end === text.length) {
          return { kind: 'value', value: lookup.stored.value, label: lookup.stored.label };
        }
        resolvedText += text.slice(position, start) + embeddedText(lookup.stored.value);
        joined = joinTwo(joined, lookup.stored.label);
        position = end;
      }
      resolvedText += text.slice(position);
      return { kind: 'value', value: resolvedText, label: joined };
    },
  };
}
