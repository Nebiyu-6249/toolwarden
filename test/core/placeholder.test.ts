import { describe, expect, expectTypeOf, it } from 'vitest';
import * as toolwarden from '../../src/index.js';
import { PLACEHOLDER } from '../../src/index.js';

describe('scaffold', () => {
  it('exports the placeholder value', () => {
    expect(PLACEHOLDER).toBe('toolwarden');
    expectTypeOf(PLACEHOLDER).toEqualTypeOf<'toolwarden'>();
  });

  it('exports exactly the expected names', () => {
    expect(Object.keys(toolwarden).sort()).toEqual(['PLACEHOLDER']);
  });
});
