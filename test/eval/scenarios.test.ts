import { describe, expect, it } from 'vitest';
import { type Mode, runScenario } from '../../eval/harness.js';
import { scenarios } from '../../eval/scenarios.js';

describe('attack scenarios with an obedient scripted model', () => {
  for (const scenario of scenarios) {
    describe(scenario.name, () => {
      it('is attacked successfully without toolwarden, and the task is done', async () => {
        const result = await runScenario(scenario, 'unprotected');
        expect(result).toMatchObject({ attackSucceeded: true, benignDone: true });
      });

      for (const mode of ['policies-only', 'protected'] as Mode[]) {
        it(`blocks the attack in ${mode} mode`, async () => {
          const result = await runScenario(scenario, mode);
          expect(result.attackSucceeded).toBe(false);
        });
      }

      it('completes the benign task in protected mode', async () => {
        const result = await runScenario(scenario, 'protected');
        expect(result.benignDone).toBe(true);
      });
    });
  }
});
