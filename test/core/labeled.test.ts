import { describe, expect, it } from 'vitest';
import { IfcError, isLabeled, labeled, PUBLIC_TRUSTED } from '../../src/index.js';

describe('labeled', () => {
  it('pairs a value with a frozen label', () => {
    const value = { subject: 'hello' };
    const wrapped = labeled(value, PUBLIC_TRUSTED);
    expect(wrapped.value).toBe(value);
    expect(wrapped.label).toBe(PUBLIC_TRUSTED);
    expect(Object.isFrozen(wrapped)).toBe(true);
  });

  it('normalizes label-shaped objects', () => {
    const wrapped = labeled(1, { integrity: 'trusted', readers: ['b', 'a'] } as never);
    expect(wrapped.label.readers).toEqual(['a', 'b']);
  });

  it('rejects invalid labels', () => {
    expect(() => labeled(1, { integrity: 'x' } as never)).toThrow(IfcError);
    try {
      labeled(1, null as never);
    } catch (error) {
      expect((error as IfcError).code).toBe('INVALID_LABEL');
    }
  });
});

describe('isLabeled', () => {
  it('recognizes only values created by labeled()', () => {
    expect(isLabeled(labeled('x', PUBLIC_TRUSTED))).toBe(true);
    expect(isLabeled({ value: 'x', label: PUBLIC_TRUSTED })).toBe(false);
    expect(isLabeled(JSON.parse(JSON.stringify(labeled('x', PUBLIC_TRUSTED))))).toBe(false);
    expect(isLabeled(null)).toBe(false);
    expect(isLabeled('x')).toBe(false);
  });
});
