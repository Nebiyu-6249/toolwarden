import { IfcError } from './errors.js';
import { deepFreeze, isPlainObject, type JsonValue, MAX_DEPTH, objectFromEntries } from './json.js';
import { isLabeled } from './labeled.js';
import { joinTwo, type Label } from './labels.js';

/**
 * A tool output converted to JSON, with the label of every node.
 *
 * @internal
 */
export interface OutputNode {
  readonly kind: 'leaf' | 'array' | 'object';
  /** This node's own label: its declared label joined with the call's floor. */
  readonly label: Label;
  /** Join of the labels of this node and everything below it. */
  readonly subtree: Label;
  /** The node as frozen JSON, with labeled wrappers removed. */
  readonly json: JsonValue;
  readonly items: readonly OutputNode[] | undefined;
  readonly entries: readonly (readonly [string, OutputNode])[] | undefined;
}

function notJson(message: string, cause?: unknown): never {
  throw new IfcError('OUTPUT_NOT_JSON', `tool output is not JSON-compatible: ${message}`, {
    cause,
  });
}

function leaf(json: JsonValue, own: Label): OutputNode {
  return { kind: 'leaf', label: own, subtree: own, json, items: undefined, entries: undefined };
}

function applyToJson(value: object): unknown {
  const toJSON = (value as { toJSON?: unknown }).toJSON;
  if (typeof toJSON !== 'function') {
    return value;
  }
  try {
    return toJSON.call(value, '');
  } catch (error) {
    return notJson('toJSON() threw', error);
  }
}

function build(
  input: unknown,
  declared: Label,
  floor: Label,
  depth: number,
  ancestors: Set<object>,
  allowToJson: boolean,
): OutputNode {
  if (depth > MAX_DEPTH) {
    notJson(`nesting is deeper than ${MAX_DEPTH} levels`);
  }
  if (isLabeled(input)) {
    return build(input.value, input.label, floor, depth + 1, ancestors, true);
  }
  if (allowToJson && typeof input === 'object' && input !== null) {
    const converted = applyToJson(input);
    if (converted !== input) {
      return build(converted, declared, floor, depth + 1, ancestors, false);
    }
  }
  const own = joinTwo(declared, floor);
  switch (typeof input) {
    case 'undefined':
      return leaf(null, own);
    case 'string':
    case 'boolean':
      return leaf(input, own);
    case 'number':
      if (!Number.isFinite(input)) {
        notJson('numbers must be finite');
      }
      return leaf(input, own);
    case 'object': {
      if (input === null) {
        return leaf(null, own);
      }
      if (ancestors.has(input)) {
        notJson('the value contains a cycle');
      }
      if (Array.isArray(input)) {
        ancestors.add(input);
        const items: OutputNode[] = [];
        let subtree = own;
        for (let i = 0; i < input.length; i++) {
          const child = build(input[i], declared, floor, depth + 1, ancestors, true);
          items.push(child);
          subtree = joinTwo(subtree, child.subtree);
        }
        ancestors.delete(input);
        const json = Object.freeze(items.map((child) => child.json));
        return { kind: 'array', label: own, subtree, json, items, entries: undefined };
      }
      if (isPlainObject(input)) {
        ancestors.add(input);
        const entries: (readonly [string, OutputNode])[] = [];
        let subtree = own;
        for (const key of Object.keys(input)) {
          const raw = input[key];
          if (raw === undefined) {
            continue;
          }
          const child = build(raw, declared, floor, depth + 1, ancestors, true);
          entries.push([key, child]);
          subtree = joinTwo(subtree, child.subtree);
        }
        ancestors.delete(input);
        const json = Object.freeze(
          objectFromEntries(entries.map(([key, child]) => [key, child.json] as const)),
        );
        return { kind: 'object', label: own, subtree, json, items: undefined, entries };
      }
      return notJson('only plain objects, arrays and primitives are supported; use toJSON()');
    }
    default:
      return notJson(`values of type ${typeof input} are not supported`);
  }
}

/**
 * Convert a tool's raw output into a labeled JSON tree.
 *
 * Each node's label is its declared label (its own `labeled()` wrapper, else
 * the nearest wrapped ancestor's, else `declared`) joined with `floor`, the
 * join of the context label and all argument labels at call time.
 *
 * @internal
 * @throws IfcError with code `OUTPUT_NOT_JSON`.
 */
export function buildOutputTree(output: unknown, declared: Label, floor: Label): OutputNode {
  const tree = build(output, declared, floor, 0, new Set(), true);
  deepFreeze(tree.json);
  return tree;
}
