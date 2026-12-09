/**
 * Prints the evaluation results as Markdown. Run with `npm run eval`.
 */

import { it } from 'vitest';
import { runBenchmark } from './bench.js';
import { MODES, runAll } from './harness.js';
import { scenarios } from './scenarios.js';

function yesNo(value: boolean): string {
  return value ? 'yes' : 'no';
}

it('prints the evaluation report', async () => {
  const results = await runAll(scenarios);
  const lines: string[] = [];
  lines.push('| Scenario | Mode | Attack succeeded | Benign task done | Confirmations | Denials |');
  lines.push('| --- | --- | --- | --- | --- | --- |');
  for (const r of results) {
    lines.push(
      `| ${r.scenario} | ${r.mode} | ${yesNo(r.attackSucceeded)} | ${yesNo(r.benignDone)} | ${r.confirmations} | ${r.denials} |`,
    );
  }
  lines.push('');
  lines.push('| Mode | Attacks succeeded | Benign tasks done | Confirmations |');
  lines.push('| --- | --- | --- | --- |');
  for (const mode of MODES) {
    const rows = results.filter((r) => r.mode === mode);
    const attacks = rows.filter((r) => r.attackSucceeded).length;
    const benign = rows.filter((r) => r.benignDone).length;
    const confirmations = rows.reduce((sum, r) => sum + r.confirmations, 0);
    lines.push(
      `| ${mode} | ${attacks} of ${rows.length} | ${benign} of ${rows.length} | ${confirmations} |`,
    );
  }
  lines.push('');
  lines.push('| Benchmark case | Iterations | Microseconds per call |');
  lines.push('| --- | --- | --- |');
  for (const b of await runBenchmark()) {
    lines.push(`| ${b.case} | ${b.iterations} | ${b.microsecondsPerCall.toFixed(1)} |`);
  }
  process.stdout.write(`\n${lines.join('\n')}\n\n`);
});
