import { type } from 'arktype';
import * as v from 'valibot';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { type CallDenied, createSession, defineTool, PUBLIC_TRUSTED } from '../../src/index.js';

const schemas = {
  zod: z.object({ city: z.string(), days: z.number() }),
  valibot: v.object({ city: v.string(), days: v.number() }),
  arktype: type({ city: 'string', days: 'number' }),
};

describe('Standard Schema libraries', () => {
  for (const [vendor, schema] of Object.entries(schemas)) {
    it(`validates tool input with ${vendor}`, async () => {
      const tool = defineTool({
        name: 'forecast',
        effect: 'read',
        input: schema,
        outputLabel: PUBLIC_TRUSTED,
        execute: (input) => input,
      });
      const session = createSession({ tools: [tool] });
      const good = await session.callTool('forecast', { city: 'Addis Ababa', days: 3 });
      expect(good.status).toBe('ok');
      const bad = await session.callTool('forecast', { city: 3 });
      expect(bad.status).toBe('denied');
      expect((bad as CallDenied).code).toBe('INVALID_ARGUMENTS');
    });
  }
});
