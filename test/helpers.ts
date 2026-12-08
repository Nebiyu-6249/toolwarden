import { z } from 'zod';
import {
  defineTool,
  type Effect,
  type Label,
  label,
  type PolicyContext,
  PUBLIC_TRUSTED,
  type ResolvedSink,
} from '../src/index.js';

export const UNTRUSTED_PUBLIC: Label = label({ integrity: 'untrusted', readers: 'public' });
export const TRUSTED_USER: Label = label({ integrity: 'trusted', readers: ['user'] });
export const UNTRUSTED_USER: Label = label({ integrity: 'untrusted', readers: ['user'] });

/** A policy context with sensible defaults, for testing policies directly. */
export function policyContext(overrides: Partial<PolicyContext> = {}): PolicyContext {
  return {
    tool: { name: 'tool', effect: 'external' as Effect },
    input: {},
    argumentLabels: {},
    dataLabel: PUBLIC_TRUSTED,
    contextLabel: PUBLIC_TRUSTED,
    sink: undefined as ResolvedSink | undefined,
    principal: 'user',
    ...overrides,
  };
}

/** A read tool that returns `output` with `outputLabel`. */
export function readTool(name: string, output: unknown, outputLabel?: Label) {
  return defineTool({
    name,
    effect: 'read',
    input: z.object({ query: z.string().optional() }),
    ...(outputLabel === undefined ? {} : { outputLabel }),
    execute: () => output,
  });
}

/** An email-style sink tool that records what it sent. */
export function sendTool(sent: { to: string; body: string }[] = []) {
  return defineTool({
    name: 'send_email',
    effect: 'external',
    input: z.object({ to: z.string(), body: z.string() }),
    sink: ({ to }) => ({ recipients: [to] }),
    outputLabel: PUBLIC_TRUSTED,
    execute: ({ to, body }) => {
      sent.push({ to, body });
      return { sent: true };
    },
  });
}
