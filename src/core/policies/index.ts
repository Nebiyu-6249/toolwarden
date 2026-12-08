import {
  confirm,
  type Decision,
  definePolicy,
  definePolicyWithTools,
  deny,
  type OnViolation,
  type Policy,
} from '../decisions.js';
import { IfcError } from '../errors.js';
import { isPlainObject } from '../json.js';
import { isReadableBy } from '../labels.js';

function checkOnViolation(policy: string, value: unknown): OnViolation {
  if (value === undefined) {
    return 'deny';
  }
  if (value !== 'deny' && value !== 'confirm') {
    throw new IfcError('INVALID_POLICY', `${policy}: onViolation must be 'deny' or 'confirm'`);
  }
  return value;
}

function checkOptions(policy: string, options: unknown): Record<string, unknown> {
  if (options === undefined) {
    return {};
  }
  if (!isPlainObject(options)) {
    throw new IfcError('INVALID_POLICY', `${policy}: options must be an object`);
  }
  return options;
}

function violation(onViolation: OnViolation, reason: string): Decision {
  return onViolation === 'confirm' ? confirm(reason) : deny(reason);
}

/** Options for {@link trustedAction}. */
export interface TrustedActionOptions {
  /** Also require every argument to be trusted. Default true. */
  readonly checkArguments?: boolean;
  /** What to do on a violation. Default `'deny'`. */
  readonly onViolation?: OnViolation;
}

/**
 * Tools whose effect is not `read` may run only from a trusted context, and,
 * with `checkArguments` (the default), only with trusted arguments. This is
 * the trusted-action policy (P-T) from FIDES, plus an argument check.
 *
 * @throws IfcError with code `INVALID_POLICY` for malformed options.
 */
export function trustedAction(options?: TrustedActionOptions): Policy {
  const checked = checkOptions('trustedAction', options);
  const checkArguments = checked.checkArguments ?? true;
  if (typeof checkArguments !== 'boolean') {
    throw new IfcError('INVALID_POLICY', 'trustedAction: checkArguments must be a boolean');
  }
  const onViolation = checkOnViolation('trustedAction', checked.onViolation);
  return definePolicy('trustedAction', (context) => {
    if (context.tool.effect === 'read') {
      return { kind: 'allow' };
    }
    if (context.contextLabel.integrity !== 'trusted') {
      return violation(
        onViolation,
        `tool '${context.tool.name}' changes state or sends data, and the model has seen untrusted content`,
      );
    }
    if (checkArguments) {
      const untrusted = Object.keys(context.argumentLabels)
        .filter((name) => context.argumentLabels[name]?.integrity !== 'trusted')
        .sort();
      if (untrusted.length > 0) {
        return violation(
          onViolation,
          `tool '${context.tool.name}' changes state or sends data, and ${untrusted.length} argument(s) are untrusted`,
        );
      }
    }
    return { kind: 'allow' };
  });
}

/** Options for {@link noExfiltration}. */
export interface NoExfiltrationOptions {
  /** What to do on a violation. Default `'deny'`. */
  readonly onViolation?: OnViolation;
}

/**
 * Data flowing to a sink must be readable by every recipient. With
 * `recipients: 'anyone'`, the data must be public. This is the permitted-flow
 * policy (P-F) from FIDES.
 *
 * @throws IfcError with code `INVALID_POLICY` for malformed options.
 */
export function noExfiltration(options?: NoExfiltrationOptions): Policy {
  const checked = checkOptions('noExfiltration', options);
  const onViolation = checkOnViolation('noExfiltration', checked.onViolation);
  return definePolicy('noExfiltration', (context) => {
    const sink = context.sink;
    if (sink === undefined || isReadableBy(context.dataLabel, sink.recipients)) {
      return { kind: 'allow' };
    }
    const audience = sink.recipients === 'anyone' ? 'anyone' : 'its recipients';
    return violation(
      onViolation,
      `tool '${context.tool.name}' would send data to ${audience}, and that data is not readable by all of them`,
    );
  });
}

/** Options for {@link argumentIntegrity}. */
export interface ArgumentIntegrityOptions {
  /** What to do on a violation. Default `'deny'`. */
  readonly onViolation?: OnViolation;
}

/**
 * Per-tool lists of arguments that must be trusted, for example
 * `{ send_money: ['recipient', 'amount'] }`. An argument that is absent from
 * a call carries no data and passes.
 *
 * @throws IfcError with code `INVALID_POLICY` for malformed requirements.
 */
export function argumentIntegrity(
  requirements: Readonly<Record<string, readonly string[]>>,
  options?: ArgumentIntegrityOptions,
): Policy {
  if (!isPlainObject(requirements)) {
    throw new IfcError('INVALID_POLICY', 'argumentIntegrity: requirements must be an object');
  }
  const table = new Map<string, readonly string[]>();
  for (const [tool, names] of Object.entries(requirements)) {
    if (
      !Array.isArray(names) ||
      names.length === 0 ||
      names.some((name) => typeof name !== 'string' || name.length === 0)
    ) {
      throw new IfcError(
        'INVALID_POLICY',
        `argumentIntegrity: requirements for '${tool}' must be a non-empty array of argument names`,
      );
    }
    table.set(tool, Object.freeze([...new Set<string>(names)].sort()));
  }
  const checked = checkOptions('argumentIntegrity', options);
  const onViolation = checkOnViolation('argumentIntegrity', checked.onViolation);
  return definePolicyWithTools(
    'argumentIntegrity',
    (context) => {
      const required = table.get(context.tool.name);
      if (required === undefined) {
        return { kind: 'allow' };
      }
      const untrusted = required.filter((name) => {
        const argumentLabel = Object.hasOwn(context.argumentLabels, name)
          ? context.argumentLabels[name]
          : undefined;
        return argumentLabel !== undefined && argumentLabel.integrity !== 'trusted';
      });
      if (untrusted.length === 0) {
        return { kind: 'allow' };
      }
      return violation(
        onViolation,
        `tool '${context.tool.name}' requires trusted values for: ${untrusted.join(', ')}`,
      );
    },
    [...table.keys()],
  );
}
