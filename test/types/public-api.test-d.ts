// Type tests. Checked by `tsc -p tsconfig.json` (npm run typecheck), not run by Vitest.
import { expectTypeOf } from 'vitest';
import { z } from 'zod';
import {
  type AuditRecord,
  type CallResult,
  createSession,
  type Decision,
  defineTool,
  type Label,
  type Labeled,
  label,
  labeled,
  type Policy,
  type PolicyContext,
  policies,
  type Readers,
  type Session,
  type Tool,
} from '../../src/index.js';

// Labels
expectTypeOf(label({ integrity: 'trusted', readers: ['a'] })).toEqualTypeOf<Label>();
expectTypeOf<Label['integrity']>().toEqualTypeOf<'trusted' | 'untrusted'>();
expectTypeOf<Readers>().toEqualTypeOf<'public' | readonly string[]>();
// @ts-expect-error integrity is a closed union
label({ integrity: 'maybe', readers: 'public' });
expectTypeOf(labeled(5, label({ integrity: 'trusted', readers: 'public' }))).toEqualTypeOf<
  Labeled<number>
>();

// Tools infer their input from the schema and their output from execute.
const send = defineTool({
  name: 'send_email',
  effect: 'external',
  input: z.object({ to: z.string(), body: z.string() }),
  sink: (input) => {
    expectTypeOf(input).toEqualTypeOf<{ to: string; body: string }>();
    return { recipients: [input.to], arguments: ['body'] };
  },
  execute: async (input) => {
    expectTypeOf(input.to).toBeString();
    return { id: 1 };
  },
});
expectTypeOf(send).toEqualTypeOf<Tool<{ to: string; body: string }, { id: number }>>();
expectTypeOf(send).toExtend<Tool>();

defineTool({
  name: 'bad_sink',
  effect: 'external',
  input: z.object({ to: z.string() }),
  // @ts-expect-error sink arguments must be argument names
  sink: () => ({ recipients: ['x'], arguments: ['nope'] }),
  execute: () => null,
});

defineTool({
  name: 'bad_effect',
  // @ts-expect-error effect is a closed union
  effect: 'write',
  input: z.object({}),
  execute: () => null,
});

// Policies are synchronous and return decisions.
expectTypeOf<Policy['check']>().toEqualTypeOf<(context: PolicyContext) => Decision>();
expectTypeOf(policies.trustedAction()).toEqualTypeOf<Policy>();
// @ts-expect-error onViolation is a closed union
policies.noExfiltration({ onViolation: 'warn' });

// Sessions return a discriminated union.
const session = createSession({ tools: [send], principal: 'user' });
expectTypeOf(session).toEqualTypeOf<Session>();
expectTypeOf(session.callTool('send_email', {})).resolves.toEqualTypeOf<CallResult>();
declare const result: CallResult;
if (result.status === 'ok') {
  expectTypeOf(result.label).toEqualTypeOf<Label>();
} else if (result.status === 'denied') {
  expectTypeOf(result.reason).toBeString();
} else {
  expectTypeOf(result.code).toEqualTypeOf<'TOOL_FAILED' | 'OUTPUT_NOT_JSON'>();
}
expectTypeOf<AuditRecord['decision']>().toEqualTypeOf<'allow' | 'deny'>();
expectTypeOf(session.auditLog).toEqualTypeOf<readonly AuditRecord[]>();
