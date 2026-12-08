import { IfcError } from './errors.js';

/**
 * Integrity of a value. `trusted` values come only from the user, the
 * developer, or tools declared to produce trusted output.
 */
export type Integrity = 'trusted' | 'untrusted';

/**
 * Who may read a value: `'public'` (everyone) or a sorted, de-duplicated,
 * frozen list of principal identifiers. The empty list means nobody.
 */
export type Readers = 'public' | readonly string[];

/**
 * A frozen information-flow label. Create labels with {@link label}.
 *
 * Labels form a lattice. `trusted` is below `untrusted`, and a larger reader
 * set is below a smaller one. The join of two labels is untrusted if either is,
 * and its readers are the intersection of both reader sets.
 */
export interface Label {
  readonly integrity: Integrity;
  readonly readers: Readers;
}

/** Input to {@link label}. */
export interface LabelInit {
  readonly integrity: Integrity;
  /** `'public'`, or any iterable of principal names such as an array or a Set. */
  readonly readers: 'public' | Iterable<string>;
}

function freezeLabel(integrity: Integrity, readers: Readers): Label {
  return Object.freeze({ integrity, readers });
}

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function invalid(message: string): never {
  throw new IfcError('INVALID_LABEL', message);
}

function normalizeReaders(readers: unknown): Readers {
  if (readers === 'public') {
    return 'public';
  }
  if (
    typeof readers !== 'object' ||
    readers === null ||
    typeof (readers as { [Symbol.iterator]?: unknown })[Symbol.iterator] !== 'function'
  ) {
    return invalid("readers must be 'public' or an iterable of principal names");
  }
  const unique = new Set<string>();
  for (const reader of readers as Iterable<unknown>) {
    if (typeof reader !== 'string' || reader.length === 0) {
      invalid('each reader must be a non-empty string');
    }
    if (reader === 'public') {
      invalid("'public' cannot be a principal name; use readers: 'public' instead");
    }
    unique.add(reader);
  }
  return Object.freeze([...unique].sort(compareStrings));
}

/**
 * Create a frozen, normalized label. Reader lists are sorted and
 * de-duplicated, so two labels with the same meaning are deep-equal.
 *
 * @throws IfcError with code `INVALID_LABEL` when the input is malformed.
 */
export function label(init: LabelInit): Label {
  if (typeof init !== 'object' || init === null) {
    return invalid('a label must be created from an object');
  }
  const { integrity, readers } = init;
  if (integrity !== 'trusted' && integrity !== 'untrusted') {
    return invalid("integrity must be 'trusted' or 'untrusted'");
  }
  return freezeLabel(integrity, normalizeReaders(readers));
}

/** Bottom of the lattice: trusted and readable by everyone. */
export const PUBLIC_TRUSTED: Label = /* @__PURE__ */ freezeLabel('trusted', 'public');

/** Top of the lattice: untrusted and readable by nobody. The fail-closed default for unlabeled data. */
export const RESTRICTED_UNTRUSTED: Label = /* @__PURE__ */ freezeLabel(
  'untrusted',
  /* @__PURE__ */ Object.freeze([]),
);

/** True when `value` is a frozen label in canonical form. */
function isCanonicalLabel(value: unknown): value is Label {
  if (typeof value !== 'object' || value === null || !Object.isFrozen(value)) {
    return false;
  }
  const { integrity, readers } = value as { integrity?: unknown; readers?: unknown };
  if (integrity !== 'trusted' && integrity !== 'untrusted') {
    return false;
  }
  if (readers === 'public') {
    return true;
  }
  if (!Array.isArray(readers) || !Object.isFrozen(readers)) {
    return false;
  }
  for (let i = 0; i < readers.length; i++) {
    const reader: unknown = readers[i];
    if (typeof reader !== 'string' || reader.length === 0 || reader === 'public') {
      return false;
    }
    if (i > 0 && compareStrings(readers[i - 1] as string, reader) >= 0) {
      return false;
    }
  }
  return true;
}

/**
 * Return `value` as a canonical label, normalizing it if needed.
 *
 * @internal
 * @throws IfcError with code `INVALID_LABEL`.
 */
export function toLabel(value: unknown): Label {
  return isCanonicalLabel(value) ? value : label(value as LabelInit);
}

function intersectSorted(a: readonly string[], b: readonly string[]): readonly string[] {
  const result: string[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    const order = compareStrings(a[i] as string, b[j] as string);
    if (order === 0) {
      result.push(a[i] as string);
      i++;
      j++;
    } else if (order < 0) {
      i++;
    } else {
      j++;
    }
  }
  if (result.length === a.length) {
    return a;
  }
  if (result.length === b.length) {
    return b;
  }
  return Object.freeze(result);
}

/**
 * Join of two canonical labels, without validation.
 *
 * @internal
 */
export function joinTwo(a: Label, b: Label): Label {
  const integrity: Integrity =
    a.integrity === 'untrusted' || b.integrity === 'untrusted' ? 'untrusted' : 'trusted';
  let readers: Readers;
  if (a.readers === 'public') {
    readers = b.readers;
  } else if (b.readers === 'public') {
    readers = a.readers;
  } else {
    readers = intersectSorted(a.readers, b.readers);
  }
  if (integrity === a.integrity && readers === a.readers) {
    return a;
  }
  if (integrity === b.integrity && readers === b.readers) {
    return b;
  }
  return freezeLabel(integrity, readers);
}

/**
 * Join of canonical labels, without validation.
 *
 * @internal
 */
export function joinAll(labels: Iterable<Label>): Label {
  let result = PUBLIC_TRUSTED;
  for (const item of labels) {
    result = joinTwo(result, item);
  }
  return result;
}

/**
 * Least upper bound of the given labels. `joinLabels()` with no arguments
 * returns {@link PUBLIC_TRUSTED}, the identity of join.
 *
 * @throws IfcError with code `INVALID_LABEL` when an argument is not a label.
 */
export function joinLabels(...labels: readonly Label[]): Label {
  let result = PUBLIC_TRUSTED;
  for (const item of labels) {
    result = joinTwo(result, toLabel(item));
  }
  return result;
}

function readersInclude(outer: Readers, inner: Readers): boolean {
  if (outer === 'public') {
    return true;
  }
  if (inner === 'public') {
    return false;
  }
  const available = new Set(outer);
  return inner.every((reader) => available.has(reader));
}

/**
 * True when data labeled `from` may flow where `to` is required, that is
 * `from` is below or equal to `to` in the lattice.
 *
 * @throws IfcError with code `INVALID_LABEL` when an argument is not a label.
 */
export function flowsTo(from: Label, to: Label): boolean {
  const a = toLabel(from);
  const b = toLabel(to);
  const integrityOk = a.integrity === 'trusted' || b.integrity === 'untrusted';
  return integrityOk && readersInclude(a.readers, b.readers);
}

/**
 * True when every recipient may read data with this label. With
 * `'anyone'`, the label must be public.
 *
 * @throws IfcError with code `INVALID_LABEL` for a malformed label, or
 * `INVALID_OPTIONS` for malformed recipients.
 */
export function isReadableBy(label: Label, recipients: 'anyone' | readonly string[]): boolean {
  const checked = toLabel(label);
  if (recipients === 'anyone') {
    return checked.readers === 'public';
  }
  if (!Array.isArray(recipients) || recipients.some((r) => typeof r !== 'string')) {
    throw new IfcError('INVALID_OPTIONS', "recipients must be 'anyone' or an array of strings");
  }
  return readersInclude(checked.readers, recipients);
}
