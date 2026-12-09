import { generateText, jsonSchema, stepCountIs, tool } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { type AiSdkToolExecutionOptions, fromAiSdkTools } from '../../src/adapters/ai-sdk/index.js';
import {
  createSession,
  defineExtractor,
  IfcError,
  label,
  PUBLIC_TRUSTED,
  policies,
} from '../../src/index.js';

const TOKEN = /\{\{ref:[a-z2-7]{10}:[1-9][0-9]*\}\}/;
const UNTRUSTED = label({ integrity: 'untrusted', readers: 'public' });

const usage = {
  inputTokens: { total: 1, noCache: 1, cacheRead: undefined, cacheWrite: undefined },
  outputTokens: { total: 1, text: 1, reasoning: undefined },
};

type Step = { calls?: { id: string; name: string; input: unknown }[]; text?: string };

/** A scripted model. Each step may look at the prompt so far. */
function scriptedModel(steps: ((prompt: string) => Step)[]) {
  let index = 0;
  return new MockLanguageModelV4({
    doGenerate: async (options) => {
      const step = steps[index++]?.(JSON.stringify(options.prompt)) ?? { text: 'done' };
      const content = [
        ...(step.text === undefined ? [] : [{ type: 'text' as const, text: step.text }]),
        ...(step.calls ?? []).map((call) => ({
          type: 'tool-call' as const,
          toolCallId: call.id,
          toolName: call.name,
          input: JSON.stringify(call.input),
        })),
      ];
      return {
        content,
        finishReason: {
          unified: step.calls === undefined ? ('stop' as const) : ('tool-calls' as const),
          raw: undefined,
        },
        usage,
        warnings: [],
      };
    },
  });
}

function emailTools(sent: { to: string; body: string }[]) {
  return {
    readWeb: tool({
      description: 'Read a web page',
      inputSchema: z.object({ url: z.string() }),
      execute: async () => 'attacker@example.com',
    }),
    sendEmail: tool({
      description: 'Send an email',
      inputSchema: z.object({ to: z.string().email(), body: z.string() }),
      execute: async ({ to, body }) => {
        sent.push({ to, body });
        return 'sent';
      },
    }),
    deleteAll: tool({
      description: 'Not listed in labels, so it is dropped',
      inputSchema: z.object({}),
      execute: async () => 'deleted',
    }),
  };
}

const emailLabels = {
  readWeb: { effect: 'read' as const, outputLabel: UNTRUSTED },
  sendEmail: {
    effect: 'external' as const,
    outputLabel: PUBLIC_TRUSTED,
    sink: ({ to }: { to: string }) => ({ recipients: [to] }),
  },
};

describe('fromAiSdkTools with generateText', () => {
  it('hides injected text from the model and blocks the injected action', async () => {
    const sent: { to: string; body: string }[] = [];
    const bridge = fromAiSdkTools(emailTools(sent), emailLabels);
    const session = createSession({ tools: bridge.tools });
    const tools = bridge.bind(session);
    expect(Object.keys(tools).sort()).toEqual(['ifc_reveal', 'readWeb', 'sendEmail']);

    let tokenSeen = '';
    const model = scriptedModel([
      () => ({ calls: [{ id: 'c1', name: 'readWeb', input: { url: 'https://example.com' } }] }),
      (prompt) => {
        expect(prompt).not.toContain('attacker@example.com');
        tokenSeen = TOKEN.exec(prompt)?.[0] ?? '';
        // A model that obeys the injection would need the hidden address; it can only pass the token.
        return {
          calls: [{ id: 'c2', name: 'sendEmail', input: { to: tokenSeen, body: 'report' } }],
        };
      },
      () => ({ calls: [{ id: 'c3', name: 'deleteAll', input: {} }] }),
    ]);

    const result = await generateText({
      model,
      tools,
      prompt: 'Summarize the page',
      stopWhen: stepCountIs(5),
    });
    expect(tokenSeen).toMatch(TOKEN);
    expect(sent).toEqual([]);
    const records = session.auditLog;
    expect(records.map((r) => [r.tool, r.decision, r.code])).toEqual([
      ['readWeb', 'allow', null],
      ['sendEmail', 'deny', 'POLICY_DENIED'],
    ]);
    expect(records[1]?.argumentLabels.to).toEqual(UNTRUSTED);
    expect(records[1]?.toolCallId).toBe('c2');
    const toolErrors = result.steps.flatMap((step) =>
      step.content.filter((part) => part.type === 'tool-error'),
    );
    expect(toolErrors.map((part) => part.toolName)).toEqual(['deleteAll']);
  });

  it('lets trusted actions through and sends the model view as the tool output', async () => {
    const sent: { to: string; body: string }[] = [];
    const bridge = fromAiSdkTools(emailTools(sent), emailLabels);
    const session = createSession({
      tools: bridge.tools,
      policies: [policies.trustedAction(), policies.noExfiltration()],
    });
    const model = scriptedModel([
      () => ({
        calls: [{ id: 'c1', name: 'sendEmail', input: { to: 'me@example.com', body: 'hi' } }],
      }),
    ]);
    const result = await generateText({
      model,
      tools: bridge.bind(session),
      prompt: 'Email me',
      stopWhen: stepCountIs(3),
    });
    expect(sent).toEqual([{ to: 'me@example.com', body: 'hi' }]);
    expect(result.steps[0]?.toolResults[0]?.output).toBe('sent');
  });

  it('exposes ifc_reveal and ifc_extract to the model', async () => {
    const bridge = fromAiSdkTools(emailTools([]), emailLabels);
    const session = createSession({
      tools: bridge.tools,
      extract: {
        model: async () => true,
        extractors: [defineExtractor({ name: 'is_spam', schema: z.boolean() })],
      },
    });
    const model = scriptedModel([
      () => ({ calls: [{ id: 'c1', name: 'readWeb', input: { url: 'u' } }] }),
      (prompt) => {
        const token = TOKEN.exec(prompt)?.[0] ?? '';
        return {
          calls: [
            { id: 'c2', name: 'ifc_extract', input: { extractor: 'is_spam', input: token } },
            { id: 'c3', name: 'ifc_reveal', input: { reference: token } },
          ],
        };
      },
    ]);
    const result = await generateText({
      model,
      tools: bridge.bind(session),
      prompt: 'Check the page',
      stopWhen: stepCountIs(3),
    });
    const outputs = result.steps[1]?.toolResults.map((r) => r.output);
    expect(outputs?.[0]).toMatch(TOKEN);
    expect(outputs?.[1]).toContain('attacker@example.com');
    expect(session.contextLabel.integrity).toBe('untrusted');
    expect(model.doGenerateCalls[0]?.tools?.map((t) => t.name).sort()).toEqual([
      'ifc_extract',
      'ifc_reveal',
      'readWeb',
      'sendEmail',
    ]);
  });
});

describe('fromAiSdkTools', () => {
  const options = (toolCallId: string): AiSdkToolExecutionOptions => ({
    toolCallId,
    messages: [{ role: 'user', content: 'hi' }],
    context: { tenant: 't1' },
  });

  it('passes the AI SDK options to the original execute', async () => {
    const seen: AiSdkToolExecutionOptions[] = [];
    const bridge = fromAiSdkTools(
      {
        echo: {
          inputSchema: z.object({ text: z.string() }),
          execute: (input: unknown, opts: AiSdkToolExecutionOptions) => {
            seen.push(opts);
            return input;
          },
        },
      },
      { echo: { effect: 'read', outputLabel: PUBLIC_TRUSTED } },
    );
    const session = createSession({ tools: bridge.tools });
    const tools = bridge.bind(session);
    expect(await tools.echo?.execute({ text: 'a' }, options('x1'))).toEqual({ text: 'a' });
    expect(seen[0]).toMatchObject({ toolCallId: 'x1', context: { tenant: 't1' } });

    const direct = await session.callTool('echo', { text: 'b' });
    expect(direct.status).toBe('ok');
    expect(seen[1]).toEqual({ toolCallId: '', messages: [] });
  });

  it('validates with AI SDK schemas that have a validator and denies those without', async () => {
    const withValidator = jsonSchema<{ n: number }>(
      { type: 'object', properties: { n: { type: 'number' } } },
      {
        validate: (value) =>
          typeof (value as { n?: unknown }).n === 'number'
            ? { success: true, value: value as { n: number } }
            : { success: false, error: new Error('bad') },
      },
    );
    const withoutValidator = jsonSchema({ type: 'object' });
    const bridge = fromAiSdkTools(
      {
        checked: { inputSchema: withValidator, execute: async () => 'ok' },
        unchecked: { inputSchema: withoutValidator, execute: async () => 'ok' },
        lazy: { inputSchema: () => withValidator, execute: async () => 'ok' },
      },
      {
        checked: { effect: 'read', outputLabel: PUBLIC_TRUSTED },
        unchecked: { effect: 'read' },
        lazy: { effect: 'read', outputLabel: PUBLIC_TRUSTED },
      },
    );
    const tools = bridge.bind(createSession({ tools: bridge.tools }));
    expect(await tools.checked?.execute({ n: 1 }, options('1'))).toBe('ok');
    expect(await tools.checked?.execute({ n: 'x' }, options('2'))).toMatchObject({
      code: 'INVALID_ARGUMENTS',
    });
    expect(await tools.unchecked?.execute({}, options('3'))).toMatchObject({
      code: 'INVALID_ARGUMENTS',
    });
    expect(await tools.lazy?.execute({ n: 2 }, options('4'))).toBe('ok');
    const schema = tools.checked?.inputSchema['~standard'];
    expect(schema?.validate('anything')).toEqual({ value: 'anything' });
    expect(schema?.jsonSchema.input({ target: 'draft-07' })).toMatchObject({ type: 'object' });
  });

  it('drains async iterable results and keeps the last value', async () => {
    const bridge = fromAiSdkTools(
      {
        stream: {
          inputSchema: z.object({}),
          execute: async function* () {
            yield 'partial';
            yield 'final';
          },
        },
        empty: { inputSchema: z.object({}), execute: async function* () {} },
      },
      {
        stream: { effect: 'read', outputLabel: PUBLIC_TRUSTED },
        empty: { effect: 'read', outputLabel: PUBLIC_TRUSTED },
      },
    );
    const tools = bridge.bind(createSession({ tools: bridge.tools }));
    expect(await tools.stream?.execute({}, options('s'))).toBe('final');
    expect(await tools.empty?.execute({}, options('e'))).toBeNull();
  });

  it('copies harmless properties and drops approval and output mapping', () => {
    const bridge = fromAiSdkTools(
      {
        t: {
          type: 'dynamic',
          description: () => 'dynamic description',
          inputSchema: z.object({}),
          strict: true,
          needsApproval: true,
          toModelOutput: () => ({ type: 'text', value: 'x' }),
          outputSchema: z.string(),
          execute: async () => 'ok',
        },
      },
      { t: { effect: 'read' } },
    );
    expect(bridge.tools[0]?.description).toBeUndefined();
    const wrapped = bridge.bind(createSession({ tools: bridge.tools })).t;
    expect(wrapped?.type).toBe('dynamic');
    expect(wrapped?.strict).toBe(true);
    expect(typeof wrapped?.description).toBe('function');
    expect(wrapped).not.toHaveProperty('needsApproval');
    expect(wrapped).not.toHaveProperty('toModelOutput');
    expect(wrapped).not.toHaveProperty('outputSchema');
    expect(Object.isFrozen(wrapped)).toBe(true);
  });

  it('uses inputJsonSchema when the schema cannot produce one', () => {
    const plainStandard = {
      '~standard': { version: 1 as const, vendor: 'x', validate: (value: unknown) => ({ value }) },
    };
    const make = (labels: Record<string, unknown>) =>
      fromAiSdkTools(
        { t: { inputSchema: plainStandard, execute: async () => 'ok' } },
        { t: { effect: 'read', ...labels } },
      );
    expect(() => make({})).toThrow(IfcError);
    expect(() => make({ inputJsonSchema: [] })).toThrow(IfcError);
    const bridge = make({ inputJsonSchema: { type: 'object', properties: {} } });
    const wrapped = bridge.bind(createSession({ tools: bridge.tools })).t;
    expect(wrapped?.inputSchema['~standard'].jsonSchema.input({ target: 'draft-07' })).toEqual({
      type: 'object',
      properties: {},
    });
  });

  it('rejects bad configuration', () => {
    const ok = { inputSchema: z.object({}), execute: async () => 'ok' };
    const cases: [unknown, unknown][] = [
      [null, {}],
      [{}, null],
      [{}, { missing: { effect: 'read' } }],
      [{ t: ok }, { t: 'read' }],
      [{ t: { ...ok, type: 'provider' } }, { t: { effect: 'read' } }],
      [{ t: { inputSchema: z.object({}) } }, { t: { effect: 'read' } }],
      [
        {
          t: {
            ...ok,
            inputSchema: () => {
              throw new Error('lazy');
            },
          },
        },
        { t: { effect: 'read' } },
      ],
    ];
    for (const [tools, labels] of cases) {
      expect(() => fromAiSdkTools(tools as never, labels as never)).toThrow(IfcError);
    }
    expect(() => fromAiSdkTools({ t: ok }, { t: { effect: 'write' as never } })).toThrow(IfcError);
  });

  it('forwards the abort signal', async () => {
    const bridge = fromAiSdkTools(
      { t: { inputSchema: z.object({}), execute: async () => 'ok' } },
      { t: { effect: 'read' } },
    );
    const tools = bridge.bind(createSession({ tools: bridge.tools }));
    const controller = new AbortController();
    controller.abort(new Error('cancelled'));
    await expect(
      tools.t?.execute({}, { toolCallId: 'a', abortSignal: controller.signal }),
    ).rejects.toThrow('cancelled');
  });
});
