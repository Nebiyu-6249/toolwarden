import { describe, expect, it } from 'vitest';
import * as toolwarden from '../../src/index.js';

describe('public exports', () => {
  it('exports exactly the approved runtime names', () => {
    expect(Object.keys(toolwarden).sort()).toEqual([
      'IfcError',
      'PUBLIC_TRUSTED',
      'RESTRICTED_UNTRUSTED',
      'allow',
      'confirm',
      'createSession',
      'defineExtractor',
      'definePolicy',
      'defineTool',
      'deny',
      'flowsTo',
      'isLabeled',
      'isReadableBy',
      'joinLabels',
      'label',
      'labeled',
      'policies',
    ]);
  });

  it('exports exactly the built-in policies', () => {
    expect(Object.keys(toolwarden.policies).sort()).toEqual([
      'argumentIntegrity',
      'noExfiltration',
      'trustedAction',
    ]);
  });
});
