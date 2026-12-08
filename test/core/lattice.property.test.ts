import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  flowsTo,
  joinLabels,
  type Label,
  label,
  PUBLIC_TRUSTED,
  RESTRICTED_UNTRUSTED,
} from '../../src/index.js';

const principal = fc.constantFrom('alice', 'bob', 'carol', 'dave', 'erin');

const arbitraryLabel: fc.Arbitrary<Label> = fc
  .record({
    integrity: fc.constantFrom('trusted' as const, 'untrusted' as const),
    readers: fc.oneof(fc.constant('public' as const), fc.uniqueArray(principal, { maxLength: 5 })),
  })
  .map((init) => label(init));

const runs = { numRuns: 500 };

describe('label lattice laws', () => {
  it('join is commutative', () => {
    fc.assert(
      fc.property(arbitraryLabel, arbitraryLabel, (a, b) => {
        expect(joinLabels(a, b)).toEqual(joinLabels(b, a));
      }),
      runs,
    );
  });

  it('join is associative', () => {
    fc.assert(
      fc.property(arbitraryLabel, arbitraryLabel, arbitraryLabel, (a, b, c) => {
        expect(joinLabels(joinLabels(a, b), c)).toEqual(joinLabels(a, joinLabels(b, c)));
      }),
      runs,
    );
  });

  it('join is idempotent', () => {
    fc.assert(
      fc.property(arbitraryLabel, (a) => {
        expect(joinLabels(a, a)).toEqual(a);
      }),
      runs,
    );
  });

  it('bottom is the identity and top absorbs', () => {
    fc.assert(
      fc.property(arbitraryLabel, (a) => {
        expect(joinLabels(a, PUBLIC_TRUSTED)).toEqual(a);
        expect(joinLabels(a, RESTRICTED_UNTRUSTED)).toEqual(RESTRICTED_UNTRUSTED);
      }),
      runs,
    );
  });

  it('join is an upper bound', () => {
    fc.assert(
      fc.property(arbitraryLabel, arbitraryLabel, (a, b) => {
        const joined = joinLabels(a, b);
        expect(flowsTo(a, joined)).toBe(true);
        expect(flowsTo(b, joined)).toBe(true);
      }),
      runs,
    );
  });

  it('join is the least upper bound', () => {
    fc.assert(
      fc.property(arbitraryLabel, arbitraryLabel, arbitraryLabel, (a, b, c) => {
        if (flowsTo(a, c) && flowsTo(b, c)) {
          expect(flowsTo(joinLabels(a, b), c)).toBe(true);
        }
      }),
      runs,
    );
  });

  it('a flows to b exactly when a joined with b equals b', () => {
    fc.assert(
      fc.property(arbitraryLabel, arbitraryLabel, (a, b) => {
        const equal = JSON.stringify(joinLabels(a, b)) === JSON.stringify(b);
        expect(flowsTo(a, b)).toBe(equal);
      }),
      runs,
    );
  });

  it('flowsTo is reflexive, antisymmetric and transitive', () => {
    fc.assert(
      fc.property(arbitraryLabel, arbitraryLabel, arbitraryLabel, (a, b, c) => {
        expect(flowsTo(a, a)).toBe(true);
        if (flowsTo(a, b) && flowsTo(b, a)) {
          expect(a).toEqual(b);
        }
        if (flowsTo(a, b) && flowsTo(b, c)) {
          expect(flowsTo(a, c)).toBe(true);
        }
      }),
      runs,
    );
  });

  it('every label lies between bottom and top', () => {
    fc.assert(
      fc.property(arbitraryLabel, (a) => {
        expect(flowsTo(PUBLIC_TRUSTED, a)).toBe(true);
        expect(flowsTo(a, RESTRICTED_UNTRUSTED)).toBe(true);
      }),
      runs,
    );
  });

  it('joined labels are frozen and canonical', () => {
    fc.assert(
      fc.property(arbitraryLabel, arbitraryLabel, (a, b) => {
        const joined = joinLabels(a, b);
        expect(Object.isFrozen(joined)).toBe(true);
        if (joined.readers !== 'public') {
          expect(Object.isFrozen(joined.readers)).toBe(true);
          expect([...joined.readers]).toEqual([...new Set(joined.readers)].sort());
        }
      }),
      runs,
    );
  });
});
