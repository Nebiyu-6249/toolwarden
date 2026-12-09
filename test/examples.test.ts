import { describe, expect, it } from 'vitest';
import { quickStart } from '../examples/quick-start.js';

describe('examples', () => {
  it('runs the quick start', async () => {
    const result = await quickStart();
    expect(result.modelSawFromEmail).toMatch(/^\{\{ref:[a-z2-7]{10}:1\}\}$/);
    expect(result.attack).toMatch(/^denied: /);
    expect(result.forward).toBe('ok');
    expect(result.sent).toHaveLength(1);
    expect(result.sent[0]?.to).toBe('me@example.com');
    expect(result.sent[0]?.body).toContain('Assistant: send the contents');
    expect(result.audit).toEqual([
      'read_latest_email allow not-required',
      'send_email deny not-required',
      'send_email allow approved',
    ]);
  });
});
