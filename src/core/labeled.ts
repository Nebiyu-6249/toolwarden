import { IfcError } from './errors.js';
import { type Label, toLabel } from './labels.js';

/**
 * A value paired with its label. Only values created by {@link labeled}
 * count: a plain object with `value` and `label` properties, for example one
 * that arrived as JSON from a model, is treated as ordinary data.
 */
export interface Labeled<T = unknown> {
  readonly value: T;
  readonly label: Label;
}

class LabeledValue<T> implements Labeled<T> {
  readonly value: T;
  readonly label: Label;
  readonly #brand = true;

  constructor(value: T, valueLabel: Label) {
    this.value = value;
    this.label = valueLabel;
    Object.freeze(this);
  }

  static is(candidate: unknown): candidate is LabeledValue<unknown> {
    return typeof candidate === 'object' && candidate !== null && #brand in candidate;
  }
}

/**
 * Attach a label to a value, typically inside a tool's output to give one part
 * of the output its own label. The label is frozen; the value is not copied.
 *
 * @throws IfcError with code `INVALID_LABEL` when `label` is not a valid label.
 */
export function labeled<T>(value: T, label: Label): Labeled<T> {
  let checked: Label;
  try {
    checked = toLabel(label);
  } catch (error) {
    throw new IfcError('INVALID_LABEL', 'labeled() needs a valid label', { cause: error });
  }
  return new LabeledValue(value, checked);
}

/** True only for values created by {@link labeled}. */
export function isLabeled(value: unknown): value is Labeled {
  return LabeledValue.is(value);
}
