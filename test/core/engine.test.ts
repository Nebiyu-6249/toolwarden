import { describe, expect, it } from 'vitest';
import { evaluatePolicies } from '../../src/core/engine.js';
import { allow, confirm, definePolicy, deny, type Policy } from '../../src/index.js';
import { policyContext } from '../helpers.js';

const allowing = definePolicy('allowing', () => allow());
const denying = definePolicy('denying', () => deny('no'));
const confirming = definePolicy('confirming', () => confirm('ask'));

describe('evaluatePolicies', () => {
  it('allows when there are no policies', () => {
    expect(evaluatePolicies([], policyContext())).toEqual({ kind: 'allow', evaluations: [] });
  });

  it('allows when every policy allows', () => {
    const verdict = evaluatePolicies([allowing, allowing], policyContext());
    expect(verdict.kind).toBe('allow');
    expect(verdict.evaluations).toHaveLength(2);
  });

  it('lets any deny win over confirm and allow, and records the first denier', () => {
    const second = definePolicy('second', () => deny('also no'));
    const verdict = evaluatePolicies([confirming, denying, second, allowing], policyContext());
    expect(verdict).toMatchObject({ kind: 'deny', policy: 'denying', reason: 'no', error: false });
    expect(verdict.evaluations.map((e) => e.decision)).toEqual([
      'confirm',
      'deny',
      'deny',
      'allow',
    ]);
  });

  it('collects every confirm reason', () => {
    const other = definePolicy('other', () => confirm('ask again'));
    const verdict = evaluatePolicies([allowing, confirming, other], policyContext());
    expect(verdict).toMatchObject({
      kind: 'confirm',
      policy: 'confirming',
      reason: 'ask',
      reasons: [
        { policy: 'confirming', reason: 'ask' },
        { policy: 'other', reason: 'ask again' },
      ],
    });
  });

  it('treats throwing, async and malformed policies as deny', async () => {
    const throwing = definePolicy('throwing', () => {
      throw new Error('boom');
    });
    const rejected = Promise.reject(new Error('late'));
    const asyncPolicy = definePolicy('async', () => rejected as never);
    const junk: Policy = { name: 'junk', check: () => ({ kind: 'deny', reason: '' }) as never };
    const unknownKind: Policy = { name: 'kind', check: () => ({ kind: 'maybe' }) as never };
    const nothing: Policy = { name: 'nothing', check: () => undefined as never };
    for (const policy of [throwing, asyncPolicy, junk, unknownKind, nothing]) {
      const verdict = evaluatePolicies([allowing, policy], policyContext());
      expect(verdict).toMatchObject({ kind: 'deny', policy: policy.name, error: true });
    }
    await expect(rejected).rejects.toThrow('late');
  });

  it('records frozen evaluations without leaking the thrown message', () => {
    const throwing = definePolicy('throwing', () => {
      throw new Error('secret detail');
    });
    const verdict = evaluatePolicies([throwing], policyContext());
    expect(Object.isFrozen(verdict.evaluations)).toBe(true);
    expect(JSON.stringify(verdict)).not.toContain('secret detail');
  });
});
