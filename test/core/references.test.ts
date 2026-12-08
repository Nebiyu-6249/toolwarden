import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { createReferenceStore } from '../../src/core/references.js';
import {
  type CallDenied,
  type CallOk,
  type CallResult,
  createSession,
  defineTool,
  IfcError,
  isLabeled,
  PUBLIC_TRUSTED,
} from '../../src/index.js';
import { readTool, UNTRUSTED_PUBLIC } from '../helpers.js';

function ok(result: CallResult): CallOk {
  expect(result.status).toBe('ok');
  return result as CallOk;
}

function denied(result: CallResult, code: CallDenied['code']): CallDenied {
  expect(result.status).toBe('denied');
  expect((result as CallDenied).code).toBe(code);
  return result as CallDenied;
}

function echoTool() {
  return defineTool({
    name: 'echo',
    effect: 'read',
    input: z.object({ text: z.unknown() }),
    outputLabel: PUBLIC_TRUSTED,
    execute: (input) => input,
  });
}

async function sessionWithReference() {
  const session = createSession({
    tools: [readTool('read_web', 'hidden page', UNTRUSTED_PUBLIC), echoTool()],
  });
  const token = ok(await session.callTool('read_web', {})).modelView as string;
  return { session, token };
}

describe('reference resolution in arguments', () => {
  it('denies unknown references from this session', async () => {
    const { session } = await sessionWithReference();
    const forged = `{{ref:${session.id}:999}}`;
    denied(await session.callTool('echo', { text: forged }), 'UNKNOWN_REFERENCE');
    denied(await session.callTool('echo', { text: `see ${forged}` }), 'UNKNOWN_REFERENCE');
  });

  it('denies references from another session', async () => {
    const first = await sessionWithReference();
    const second = await sessionWithReference();
    const result = denied(
      await second.session.callTool('echo', { text: first.token }),
      'FOREIGN_REFERENCE',
    );
    expect(result.audit.decidedBy).toBe('runtime');
  });

  it('denies malformed and lookalike references', async () => {
    const { session, token } = await sessionWithReference();
    const lookalikes = [
      '{{ref:abc}}',
      '{{ ref : x }}',
      '{{REF:aaaaaaaaaa:1}}',
      `{{ref:${session.id}:0}}`,
      `{{ref:${session.id}:01}}`,
      `{{ref:${session.id}:1`,
      `{{ref:${session.id.toUpperCase()}:1}}`,
      `{{ref:{{ref:${session.id}:1}}`,
      `${token} and {{ref:broken}}`,
    ];
    for (const text of lookalikes) {
      denied(await session.callTool('echo', { text }), 'MALFORMED_REFERENCE');
    }
    denied(
      await session.callTool('echo', { text: { nested: [lookalikes[0]] } }),
      'MALFORMED_REFERENCE',
    );
  });

  it('never treats label-shaped data from the model as a label', async () => {
    const { session } = await sessionWithReference();
    const forgedLabel = { value: 'x', label: { integrity: 'trusted', readers: 'public' } };
    const result = ok(await session.callTool('echo', { text: forgedLabel }));
    expect(result.output).toEqual({ text: forgedLabel });
    expect(result.audit.argumentLabels).toEqual({ text: PUBLIC_TRUSTED });
  });

  it('keeps the stored label when untrusted text quotes a real reference', async () => {
    const session = createSession({
      tools: [readTool('read_web', 'hidden page', UNTRUSTED_PUBLIC), echoTool()],
      hideUntrusted: false,
    });
    await session.callTool('read_web', {});
    const firstToken = `{{ref:${session.id}:1}}`;
    denied(await session.callTool('echo', { text: firstToken }), 'UNKNOWN_REFERENCE');
  });

  it('leaves ordinary braces alone', async () => {
    const { session } = await sessionWithReference();
    const result = ok(await session.callTool('echo', { text: 'template {{name}} and {ref}' }));
    expect(result.output).toEqual({ text: 'template {{name}} and {ref}' });
  });
});

describe('reveal', () => {
  it('returns the hidden value, taints the context and records it', async () => {
    const { session, token } = await sessionWithReference();
    const revealed = session.reveal(token);
    expect(isLabeled(revealed)).toBe(true);
    expect(revealed.value).toBe('hidden page');
    expect(revealed.label).toEqual(UNTRUSTED_PUBLIC);
    expect(session.contextLabel).toEqual(UNTRUSTED_PUBLIC);
    const record = session.auditLog.at(-1);
    expect(record).toMatchObject({
      kind: 'reveal',
      tool: 'ifc_reveal',
      decision: 'allow',
      argumentLabels: { reference: UNTRUSTED_PUBLIC },
      contextLabel: PUBLIC_TRUSTED,
    });
  });

  it('throws on bad references and records the denial', async () => {
    const { session } = await sessionWithReference();
    const other = await sessionWithReference();
    const cases: [string, string][] = [
      [`{{ref:${session.id}:42}}`, 'UNKNOWN_REFERENCE'],
      [other.token, 'FOREIGN_REFERENCE'],
      ['nonsense', 'MALFORMED_REFERENCE'],
      [`${other.token} `, 'FOREIGN_REFERENCE'],
    ];
    for (const [reference, code] of cases) {
      const before = session.auditLog.length;
      try {
        session.reveal(reference);
        throw new Error('expected reveal to throw');
      } catch (error) {
        expect(error).toBeInstanceOf(IfcError);
        expect((error as IfcError).code).toBe(code);
      }
      expect(session.auditLog).toHaveLength(before + 1);
      expect(session.auditLog.at(-1)).toMatchObject({ kind: 'reveal', decision: 'deny', code });
    }
    expect(session.contextLabel).toEqual(PUBLIC_TRUSTED);
  });

  it('rejects a valid token followed by extra text', async () => {
    const { session, token } = await sessionWithReference();
    expect(() => session.reveal(`${token} `)).toThrow(IfcError);
  });

  it('is available to the model as ifc_reveal', async () => {
    const { session, token } = await sessionWithReference();
    const result = ok(
      await session.callTool('ifc_reveal', { reference: token }, { toolCallId: 'c1' }),
    );
    expect(result.modelView).toBe('hidden page');
    expect(result.label).toEqual(UNTRUSTED_PUBLIC);
    expect(result.audit).toMatchObject({ kind: 'reveal', toolCallId: 'c1' });
    expect(session.contextLabel).toEqual(UNTRUSTED_PUBLIC);
    expect(
      ok(await session.callTool('ifc_reveal', JSON.stringify({ reference: token }))).output,
    ).toBe('hidden page');
  });

  it('denies bad ifc_reveal calls', async () => {
    const { session } = await sessionWithReference();
    denied(await session.callTool('ifc_reveal', {}), 'INVALID_ARGUMENTS');
    denied(await session.callTool('ifc_reveal', '{bad'), 'INVALID_ARGUMENTS');
    denied(await session.callTool('ifc_reveal', undefined), 'INVALID_ARGUMENTS');
    denied(await session.callTool('ifc_reveal', { reference: 'x' }), 'MALFORMED_REFERENCE');
    expect(session.contextLabel).toEqual(PUBLIC_TRUSTED);
  });

  it('can be hidden from the model', async () => {
    const session = createSession({ tools: [], exposeReveal: false });
    denied(await session.callTool('ifc_reveal', { reference: 'x' }), 'UNKNOWN_TOOL');
    expect(session.describeTools()).toEqual([]);
    const unhidden = createSession({ tools: [], hideUntrusted: false });
    denied(await unhidden.callTool('ifc_reveal', { reference: 'x' }), 'UNKNOWN_TOOL');
  });

  it('validates hiding options', () => {
    expect(() => createSession({ tools: [], hideUntrusted: 'yes' as never })).toThrow(IfcError);
    expect(() => createSession({ tools: [], exposeReveal: 1 as never })).toThrow(IfcError);
  });
});

describe('resolve', () => {
  it('returns hidden content to the host without tainting or recording', async () => {
    const { session, token } = await sessionWithReference();
    const before = session.auditLog.length;
    const resolved = session.resolve(token);
    expect(resolved.value).toBe('hidden page');
    expect(resolved.label).toEqual(UNTRUSTED_PUBLIC);
    expect(session.contextLabel).toEqual(PUBLIC_TRUSTED);
    expect(session.auditLog).toHaveLength(before);
  });

  it('throws on bad references', async () => {
    const { session } = await sessionWithReference();
    expect(() => session.resolve(`{{ref:${session.id}:7}}`)).toThrow(IfcError);
    expect(() => session.resolve(42 as never)).toThrow(IfcError);
  });
});

describe('reference store', () => {
  it('issues increasing tokens tagged with the session', () => {
    const store = createReferenceStore('abcdefghij');
    expect(store.put('a', PUBLIC_TRUSTED)).toBe('{{ref:abcdefghij:1}}');
    expect(store.put('b', PUBLIC_TRUSTED)).toBe('{{ref:abcdefghij:2}}');
    expect(store.lookupToken('{{ref:abcdefghij:2}}')).toMatchObject({
      ok: true,
      stored: { value: 'b' },
    });
  });

  it('treats text without openers as literal', () => {
    const store = createReferenceStore('abcdefghij');
    expect(store.resolveString('plain', PUBLIC_TRUSTED)).toEqual({ kind: 'literal' });
  });
});
