import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { defineTool, IfcError, PUBLIC_TRUSTED } from '../../src/index.js';

const input = z.object({});
const execute = () => null;

function definitionError(config: unknown): IfcError {
  try {
    defineTool(config as never);
  } catch (error) {
    expect(error).toBeInstanceOf(IfcError);
    expect((error as IfcError).code).toBe('INVALID_TOOL_DEFINITION');
    return error as IfcError;
  }
  throw new Error('expected defineTool to throw');
}

describe('defineTool', () => {
  it('returns a frozen tool exposing only name, description and effect', () => {
    const tool = defineTool({
      name: 'lookup',
      description: 'Look up',
      effect: 'read',
      input,
      execute,
    });
    expect(tool.name).toBe('lookup');
    expect(tool.description).toBe('Look up');
    expect(tool.effect).toBe('read');
    expect(Object.isFrozen(tool)).toBe(true);
    expect(Object.keys(tool).sort()).toEqual(['description', 'effect', 'name']);
  });

  it('accepts every effect and optional settings', () => {
    for (const effect of ['read', 'internal', 'external'] as const) {
      expect(defineTool({ name: `t_${effect}`, effect, input, execute }).effect).toBe(effect);
    }
    const tool = defineTool({
      name: 'full',
      effect: 'external',
      input,
      inputJsonSchema: { type: 'object' },
      outputLabel: PUBLIC_TRUSTED,
      sink: () => ({ recipients: 'anyone' }),
      execute,
    });
    expect(tool.description).toBeUndefined();
    expect(
      defineTool({ name: 'fn', effect: 'read', input, outputLabel: () => PUBLIC_TRUSTED, execute })
        .name,
    ).toBe('fn');
  });

  it('rejects malformed definitions', () => {
    definitionError(null);
    definitionError({ name: '', effect: 'read', input, execute });
    definitionError({ name: 'x'.repeat(257), effect: 'read', input, execute });
    definitionError({ name: 7, effect: 'read', input, execute });
    definitionError({ name: 't', description: 3, effect: 'read', input, execute });
    definitionError({ name: 't', effect: 'write', input, execute });
    definitionError({ name: 't', effect: 'read', input: {}, execute });
    definitionError({
      name: 't',
      effect: 'read',
      input: { '~standard': { version: 2, validate() {} } },
      execute,
    });
    definitionError({ name: 't', effect: 'read', input, inputJsonSchema: [], execute });
    definitionError({ name: 't', effect: 'read', input, outputLabel: 'trusted', execute });
    definitionError({ name: 't', effect: 'read', input, sink: {}, execute });
    definitionError({ name: 't', effect: 'read', input });
  });

  it('names the tool in error messages when it can', () => {
    expect(definitionError({ name: 'mine', effect: 'nope', input, execute }).message).toContain(
      "tool 'mine'",
    );
  });

  it('reserves the built-in tool names', () => {
    definitionError({ name: 'ifc_reveal', effect: 'read', input, execute });
    definitionError({ name: 'ifc_extract', effect: 'read', input, execute });
  });

  it('accepts function-valued Standard Schemas such as ArkType types', () => {
    const fnSchema = Object.assign(() => undefined, {
      '~standard': {
        version: 1 as const,
        vendor: 'test',
        validate: (value: unknown) => ({ value }),
      },
    });
    expect(defineTool({ name: 'fn_schema', effect: 'read', input: fnSchema, execute }).name).toBe(
      'fn_schema',
    );
  });
});
