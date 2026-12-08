import { describe, expect, it } from 'vitest';
import {
  allow,
  confirm,
  definePolicy,
  deny,
  IfcError,
  label,
  PUBLIC_TRUSTED,
  policies,
} from '../../src/index.js';
import { policyContext, TRUSTED_USER, UNTRUSTED_PUBLIC } from '../helpers.js';

function policyError(fn: () => unknown): void {
  try {
    fn();
  } catch (error) {
    expect(error).toBeInstanceOf(IfcError);
    expect((error as IfcError).code).toBe('INVALID_POLICY');
    return;
  }
  throw new Error('expected an INVALID_POLICY error');
}

describe('decision helpers', () => {
  it('create frozen decisions', () => {
    expect(allow()).toEqual({ kind: 'allow' });
    expect(deny('no')).toEqual({ kind: 'deny', reason: 'no' });
    expect(confirm('ask')).toEqual({ kind: 'confirm', reason: 'ask' });
    expect(Object.isFrozen(allow())).toBe(true);
    expect(Object.isFrozen(deny('no'))).toBe(true);
  });

  it('require a reason', () => {
    policyError(() => deny(''));
    policyError(() => confirm(undefined as never));
  });
});

describe('definePolicy', () => {
  it('creates a frozen policy', () => {
    const policy = definePolicy('mine', () => allow());
    expect(policy.name).toBe('mine');
    expect(policy.check(policyContext())).toEqual({ kind: 'allow' });
    expect(Object.isFrozen(policy)).toBe(true);
  });

  it('rejects malformed policies', () => {
    policyError(() => definePolicy('', () => allow()));
    policyError(() => definePolicy('x', 'no' as never));
  });
});

describe('trustedAction', () => {
  const untrustedArgs = { to: UNTRUSTED_PUBLIC, body: PUBLIC_TRUSTED };

  it('always allows read tools', () => {
    const policy = policies.trustedAction();
    const context = policyContext({
      tool: { name: 'r', effect: 'read' },
      contextLabel: UNTRUSTED_PUBLIC,
      argumentLabels: untrustedArgs,
    });
    expect(policy.check(context).kind).toBe('allow');
  });

  it('denies non-read tools in an untrusted context', () => {
    const policy = policies.trustedAction();
    for (const effect of ['internal', 'external'] as const) {
      const decision = policy.check(
        policyContext({ tool: { name: 'w', effect }, contextLabel: UNTRUSTED_PUBLIC }),
      );
      expect(decision.kind).toBe('deny');
    }
  });

  it('denies untrusted arguments by default without naming values', () => {
    const decision = policies
      .trustedAction()
      .check(policyContext({ argumentLabels: untrustedArgs }));
    expect(decision).toEqual({
      kind: 'deny',
      reason: "tool 'tool' changes state or sends data, and 1 argument(s) are untrusted",
    });
  });

  it('can skip the argument check', () => {
    const policy = policies.trustedAction({ checkArguments: false });
    expect(policy.check(policyContext({ argumentLabels: untrustedArgs })).kind).toBe('allow');
  });

  it('allows trusted calls', () => {
    const context = policyContext({ argumentLabels: { to: TRUSTED_USER } });
    expect(policies.trustedAction().check(context).kind).toBe('allow');
  });

  it('asks for confirmation instead when configured', () => {
    const policy = policies.trustedAction({ onViolation: 'confirm' });
    expect(policy.check(policyContext({ contextLabel: UNTRUSTED_PUBLIC })).kind).toBe('confirm');
  });

  it('validates options', () => {
    policyError(() => policies.trustedAction('x' as never));
    policyError(() => policies.trustedAction({ checkArguments: 'yes' as never }));
    policyError(() => policies.trustedAction({ onViolation: 'warn' as never }));
  });
});

describe('noExfiltration', () => {
  const toBob = { recipients: ['bob'], arguments: ['body'] };

  it('allows calls without a sink', () => {
    const decision = policies.noExfiltration().check(policyContext({ dataLabel: TRUSTED_USER }));
    expect(decision.kind).toBe('allow');
  });

  it('allows data every recipient may read', () => {
    const shared = label({ integrity: 'trusted', readers: ['bob', 'user'] });
    const decision = policies
      .noExfiltration()
      .check(policyContext({ dataLabel: shared, sink: toBob }));
    expect(decision.kind).toBe('allow');
  });

  it('denies data a recipient may not read, without naming anyone', () => {
    const decision = policies
      .noExfiltration()
      .check(policyContext({ dataLabel: TRUSTED_USER, sink: toBob }));
    expect(decision.kind).toBe('deny');
    expect((decision as { reason: string }).reason).not.toContain('bob');
    expect((decision as { reason: string }).reason).not.toContain('user');
  });

  it('requires public data for anyone', () => {
    const sink = { recipients: 'anyone' as const, arguments: ['url'] };
    expect(
      policies.noExfiltration().check(policyContext({ dataLabel: TRUSTED_USER, sink })).kind,
    ).toBe('deny');
    expect(
      policies.noExfiltration().check(policyContext({ dataLabel: UNTRUSTED_PUBLIC, sink })).kind,
    ).toBe('allow');
  });

  it('asks for confirmation instead when configured', () => {
    const policy = policies.noExfiltration({ onViolation: 'confirm' });
    expect(policy.check(policyContext({ dataLabel: TRUSTED_USER, sink: toBob })).kind).toBe(
      'confirm',
    );
  });

  it('validates options', () => {
    policyError(() => policies.noExfiltration({ onViolation: 1 as never }));
  });
});

describe('argumentIntegrity', () => {
  const policy = policies.argumentIntegrity({ send_money: ['recipient', 'amount'] });

  it('ignores other tools', () => {
    const context = policyContext({
      tool: { name: 'other', effect: 'external' },
      argumentLabels: { recipient: UNTRUSTED_PUBLIC },
    });
    expect(policy.check(context).kind).toBe('allow');
  });

  it('denies untrusted required arguments and names them', () => {
    const context = policyContext({
      tool: { name: 'send_money', effect: 'external' },
      argumentLabels: { recipient: UNTRUSTED_PUBLIC, amount: PUBLIC_TRUSTED },
    });
    expect(policy.check(context)).toEqual({
      kind: 'deny',
      reason: "tool 'send_money' requires trusted values for: recipient",
    });
  });

  it('allows trusted or absent required arguments', () => {
    const context = policyContext({
      tool: { name: 'send_money', effect: 'external' },
      argumentLabels: { recipient: PUBLIC_TRUSTED, memo: UNTRUSTED_PUBLIC },
    });
    expect(policy.check(context).kind).toBe('allow');
  });

  it('asks for confirmation instead when configured', () => {
    const confirming = policies.argumentIntegrity({ t: ['a'] }, { onViolation: 'confirm' });
    const context = policyContext({
      tool: { name: 't', effect: 'external' },
      argumentLabels: { a: UNTRUSTED_PUBLIC },
    });
    expect(confirming.check(context).kind).toBe('confirm');
  });

  it('validates requirements and options', () => {
    policyError(() => policies.argumentIntegrity(null as never));
    policyError(() => policies.argumentIntegrity({ t: [] }));
    policyError(() => policies.argumentIntegrity({ t: [''] }));
    policyError(() => policies.argumentIntegrity({ t: 'a' as never }));
    policyError(() => policies.argumentIntegrity({ t: ['a'] }, { onViolation: 'x' as never }));
  });
});
