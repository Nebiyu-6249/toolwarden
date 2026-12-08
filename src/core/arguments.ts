import type { DenialCode } from './errors.js';
import { isPlainObject, MAX_DEPTH, objectFromEntries } from './json.js';
import { joinTwo, type Label, PUBLIC_TRUSTED } from './labels.js';

/**
 * Result of resolving a string that may contain reference tokens.
 *
 * @internal
 */
export type StringResolution =
  | { readonly kind: 'literal' }
  | { readonly kind: 'value'; readonly value: unknown; readonly label: Label }
  | { readonly kind: 'error'; readonly code: DenialCode; readonly reason: string };

/**
 * Resolves reference tokens inside argument strings. Phase 2 has no
 * references, so the default resolver treats every string as a literal.
 *
 * @internal
 */
export type StringResolver = (text: string) => StringResolution;

const literalResolver: StringResolver = () => ({ kind: 'literal' });

/** @internal */
export interface ResolvedArguments {
  readonly ok: true;
  /** A fresh copy of the arguments with references resolved. */
  readonly value: Record<string, unknown>;
  /** Label of each top-level argument. */
  readonly labels: ReadonlyMap<string, Label>;
}

/** @internal */
export interface ArgumentProblem {
  readonly ok: false;
  readonly code: DenialCode;
  readonly reason: string;
}

class Problem {
  constructor(
    readonly code: DenialCode,
    readonly reason: string,
  ) {}
}

interface Walk {
  readonly context: Label;
  readonly resolve: StringResolver;
  readonly ancestors: Set<object>;
}

/** Copy one argument value, resolving references and joining labels into `found`. */
function copy(value: unknown, walk: Walk, depth: number, found: { label: Label }): unknown {
  if (depth > MAX_DEPTH) {
    throw new Problem('INVALID_ARGUMENTS', `arguments are nested deeper than ${MAX_DEPTH} levels`);
  }
  switch (typeof value) {
    case 'string': {
      const resolution = walk.resolve(value);
      if (resolution.kind === 'error') {
        throw new Problem(resolution.code, resolution.reason);
      }
      if (resolution.kind === 'value') {
        found.label = joinTwo(found.label, resolution.label);
        return resolution.value;
      }
      found.label = joinTwo(found.label, walk.context);
      return value;
    }
    case 'boolean':
      found.label = joinTwo(found.label, walk.context);
      return value;
    case 'number':
      if (!Number.isFinite(value)) {
        throw new Problem('INVALID_ARGUMENTS', 'arguments must contain only finite numbers');
      }
      found.label = joinTwo(found.label, walk.context);
      return value;
    case 'object': {
      found.label = joinTwo(found.label, walk.context);
      if (value === null) {
        return null;
      }
      if (walk.ancestors.has(value)) {
        throw new Problem('INVALID_ARGUMENTS', 'arguments contain a cycle');
      }
      walk.ancestors.add(value);
      let result: unknown;
      if (Array.isArray(value)) {
        const items: unknown[] = [];
        for (let i = 0; i < value.length; i++) {
          items.push(value[i] === undefined ? null : copy(value[i], walk, depth + 1, found));
        }
        result = items;
      } else if (isPlainObject(value)) {
        const entries: [string, unknown][] = [];
        for (const key of Object.keys(value)) {
          if (value[key] !== undefined) {
            entries.push([key, copy(value[key], walk, depth + 1, found)]);
          }
        }
        result = objectFromEntries(entries);
      } else {
        throw new Problem('INVALID_ARGUMENTS', 'arguments must be plain JSON data');
      }
      walk.ancestors.delete(value);
      return result;
    }
    default:
      throw new Problem('INVALID_ARGUMENTS', 'arguments must be plain JSON data');
  }
}

/**
 * Parse, copy and label tool-call arguments from the model.
 *
 * A string is parsed as JSON. The result must be a plain object. Every literal
 * value gets the context label; resolved references keep their own label. The
 * label of a top-level argument is the join of the labels of everything in it.
 *
 * @internal
 */
export function resolveArguments(
  raw: unknown,
  context: Label,
  resolve: StringResolver = literalResolver,
): ResolvedArguments | ArgumentProblem {
  let parsed = raw;
  if (typeof raw === 'string') {
    try {
      parsed = JSON.parse(raw);
    } catch {
      return { ok: false, code: 'INVALID_ARGUMENTS', reason: 'arguments are not valid JSON' };
    }
  } else if (raw === undefined || raw === null) {
    parsed = {};
  }
  if (!isPlainObject(parsed)) {
    return { ok: false, code: 'INVALID_ARGUMENTS', reason: 'arguments must be a JSON object' };
  }
  const walk: Walk = { context, resolve, ancestors: new Set([parsed]) };
  const labels = new Map<string, Label>();
  const entries: [string, unknown][] = [];
  try {
    for (const key of Object.keys(parsed)) {
      const raw = parsed[key];
      if (raw === undefined) {
        continue;
      }
      const found = { label: PUBLIC_TRUSTED };
      entries.push([key, copy(raw, walk, 1, found)]);
      labels.set(key, found.label);
    }
  } catch (error) {
    if (error instanceof Problem) {
      return { ok: false, code: error.code, reason: error.reason };
    }
    throw error;
  }
  return { ok: true, value: objectFromEntries(entries), labels };
}
