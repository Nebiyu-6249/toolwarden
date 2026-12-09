/**
 * Microbenchmark: the cost of `session.callTool` compared with calling a
 * tool's `execute` directly. Not part of the published package.
 */

import { z } from 'zod';
import { createSession, defineTool, label, PUBLIC_TRUSTED } from '../src/index.js';

export interface BenchResult {
  readonly case: string;
  readonly iterations: number;
  readonly microsecondsPerCall: number;
}

const input = z.object({ id: z.number() });
const output = { title: 'Quarterly report', size: 4096, tags: ['finance', 'q3'] };

async function measure(name: string, iterations: number, run: () => Promise<unknown>) {
  for (let i = 0; i < Math.min(2000, iterations); i++) {
    await run();
  }
  const start = performance.now();
  for (let i = 0; i < iterations; i++) {
    await run();
  }
  const elapsed = performance.now() - start;
  return { case: name, iterations, microsecondsPerCall: (elapsed * 1000) / iterations };
}

/** Run the benchmark cases. Each case uses a fresh session. */
export async function runBenchmark(iterations = 20_000): Promise<BenchResult[]> {
  const execute = async ({ id }: { id: number }) => ({ id, ...output });
  const trusted = defineTool({
    name: 'get_doc',
    effect: 'read',
    input,
    outputLabel: PUBLIC_TRUSTED,
    execute,
  });
  const untrusted = defineTool({
    name: 'get_doc',
    effect: 'read',
    input,
    outputLabel: label({ integrity: 'untrusted', readers: ['user'] }),
    execute,
  });
  const send = defineTool({
    name: 'send',
    effect: 'external',
    input: z.object({ to: z.string(), body: z.string() }),
    sink: ({ to }) => ({ recipients: [to] }),
    outputLabel: PUBLIC_TRUSTED,
    execute: async () => 'sent',
  });

  const results: BenchResult[] = [];
  results.push(
    await measure('direct execute with schema validation', iterations, async () => {
      const checked = await input['~standard'].validate({ id: 1 });
      return execute(checked.issues === undefined ? checked.value : { id: 0 });
    }),
  );
  const trustedSession = createSession({ tools: [trusted] });
  results.push(
    await measure('callTool: read tool, trusted output', iterations, () =>
      trustedSession.callTool('get_doc', { id: 1 }),
    ),
  );
  const hiddenSession = createSession({ tools: [untrusted] });
  results.push(
    await measure('callTool: read tool, output hidden behind a reference', iterations, () =>
      hiddenSession.callTool('get_doc', { id: 1 }),
    ),
  );
  const sendSession = createSession({ tools: [send] });
  results.push(
    await measure('callTool: external tool with sink, default policies', iterations, () =>
      sendSession.callTool('send', { to: 'user', body: 'hello' }),
    ),
  );
  return results;
}
