import { describe, expect, it } from 'vitest';
import {
  flowsTo,
  IfcError,
  isReadableBy,
  joinLabels,
  type Label,
  label,
  PUBLIC_TRUSTED,
  RESTRICTED_UNTRUSTED,
} from '../../src/index.js';
import { TRUSTED_USER, UNTRUSTED_PUBLIC, UNTRUSTED_USER } from '../helpers.js';

function expectInvalid(fn: () => unknown, code = 'INVALID_LABEL'): void {
  try {
    fn();
  } catch (error) {
    expect(error).toBeInstanceOf(IfcError);
    expect((error as IfcError).code).toBe(code);
    return;
  }
  throw new Error('expected an IfcError');
}

describe('label', () => {
  it('creates frozen labels with sorted, unique readers', () => {
    const created = label({ integrity: 'trusted', readers: ['carol', 'alice', 'carol', 'bob'] });
    expect(created).toEqual({ integrity: 'trusted', readers: ['alice', 'bob', 'carol'] });
    expect(Object.isFrozen(created)).toBe(true);
    expect(Object.isFrozen(created.readers)).toBe(true);
  });

  it('accepts any iterable of readers, including a Set', () => {
    expect(label({ integrity: 'untrusted', readers: new Set(['b', 'a']) }).readers).toEqual([
      'a',
      'b',
    ]);
  });

  it('accepts public readers and an empty reader list', () => {
    expect(label({ integrity: 'trusted', readers: 'public' }).readers).toBe('public');
    expect(label({ integrity: 'untrusted', readers: [] }).readers).toEqual([]);
  });

  it('rejects malformed input', () => {
    expectInvalid(() => label(null as never));
    expectInvalid(() => label('trusted' as never));
    expectInvalid(() => label({ integrity: 'maybe', readers: 'public' } as never));
    expectInvalid(() => label({ integrity: 'trusted', readers: 'alice' } as never));
    expectInvalid(() => label({ integrity: 'trusted', readers: 42 } as never));
    expectInvalid(() => label({ integrity: 'trusted', readers: [''] }));
    expectInvalid(() => label({ integrity: 'trusted', readers: [7] as never }));
    expectInvalid(() => label({ integrity: 'trusted', readers: ['public'] }));
  });

  it('exports frozen bottom and top constants', () => {
    expect(PUBLIC_TRUSTED).toEqual({ integrity: 'trusted', readers: 'public' });
    expect(RESTRICTED_UNTRUSTED).toEqual({ integrity: 'untrusted', readers: [] });
    expect(Object.isFrozen(PUBLIC_TRUSTED)).toBe(true);
    expect(Object.isFrozen(RESTRICTED_UNTRUSTED)).toBe(true);
    expect(Object.isFrozen(RESTRICTED_UNTRUSTED.readers)).toBe(true);
  });
});

describe('joinLabels', () => {
  it('returns bottom for no labels', () => {
    expect(joinLabels()).toBe(PUBLIC_TRUSTED);
  });

  it('is untrusted when either side is untrusted', () => {
    expect(joinLabels(PUBLIC_TRUSTED, UNTRUSTED_PUBLIC).integrity).toBe('untrusted');
    expect(joinLabels(PUBLIC_TRUSTED, TRUSTED_USER).integrity).toBe('trusted');
  });

  it('intersects reader sets, with public as the identity', () => {
    const a = label({ integrity: 'trusted', readers: ['a', 'b', 'c'] });
    const b = label({ integrity: 'trusted', readers: ['b', 'c', 'd'] });
    expect(joinLabels(a, b).readers).toEqual(['b', 'c']);
    expect(joinLabels(a, PUBLIC_TRUSTED).readers).toEqual(['a', 'b', 'c']);
    expect(joinLabels(PUBLIC_TRUSTED, b).readers).toEqual(['b', 'c', 'd']);
    const disjoint = label({ integrity: 'trusted', readers: ['x'] });
    expect(joinLabels(a, disjoint).readers).toEqual([]);
  });

  it('produces frozen results', () => {
    const joined = joinLabels(TRUSTED_USER, UNTRUSTED_PUBLIC);
    expect(joined).toEqual(UNTRUSTED_USER);
    expect(Object.isFrozen(joined)).toBe(true);
  });

  it('normalizes plain label-shaped objects and rejects junk', () => {
    const plain = { integrity: 'trusted', readers: ['b', 'a'] } as unknown as Label;
    expect(joinLabels(plain).readers).toEqual(['a', 'b']);
    expectInvalid(() => joinLabels({ integrity: 'nope' } as never));
  });
});

describe('flowsTo', () => {
  it('lets trusted data flow to untrusted places but not the reverse', () => {
    expect(flowsTo(PUBLIC_TRUSTED, UNTRUSTED_PUBLIC)).toBe(true);
    expect(flowsTo(UNTRUSTED_PUBLIC, PUBLIC_TRUSTED)).toBe(false);
  });

  it('lets data flow only to equal or smaller reader sets', () => {
    const ab = label({ integrity: 'trusted', readers: ['a', 'b'] });
    const a = label({ integrity: 'trusted', readers: ['a'] });
    expect(flowsTo(ab, a)).toBe(true);
    expect(flowsTo(a, ab)).toBe(false);
    expect(flowsTo(PUBLIC_TRUSTED, a)).toBe(true);
    expect(flowsTo(a, PUBLIC_TRUSTED)).toBe(false);
  });

  it('puts every label below the top', () => {
    expect(flowsTo(TRUSTED_USER, RESTRICTED_UNTRUSTED)).toBe(true);
    expect(flowsTo(RESTRICTED_UNTRUSTED, TRUSTED_USER)).toBe(false);
  });
});

describe('isReadableBy', () => {
  it('requires public data for anyone', () => {
    expect(isReadableBy(PUBLIC_TRUSTED, 'anyone')).toBe(true);
    expect(isReadableBy(TRUSTED_USER, 'anyone')).toBe(false);
  });

  it('requires every recipient to be a reader', () => {
    const ab = label({ integrity: 'trusted', readers: ['a', 'b'] });
    expect(isReadableBy(ab, ['a'])).toBe(true);
    expect(isReadableBy(ab, ['a', 'b'])).toBe(true);
    expect(isReadableBy(ab, ['a', 'c'])).toBe(false);
    expect(isReadableBy(ab, [])).toBe(true);
    expect(isReadableBy(PUBLIC_TRUSTED, ['anyone-at-all'])).toBe(true);
  });

  it('ignores integrity', () => {
    expect(isReadableBy(UNTRUSTED_PUBLIC, 'anyone')).toBe(true);
  });

  it('rejects malformed recipients', () => {
    expectInvalid(() => isReadableBy(PUBLIC_TRUSTED, 'everyone' as never), 'INVALID_OPTIONS');
    expectInvalid(() => isReadableBy(PUBLIC_TRUSTED, [1] as never), 'INVALID_OPTIONS');
  });
});
