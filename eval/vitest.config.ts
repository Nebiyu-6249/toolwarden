import { defineConfig } from 'vitest/config';

// Runs the evaluation report. Not part of `npm test`.
export default defineConfig({
  test: {
    include: ['eval/**/*.eval.ts'],
    environment: 'node',
    testTimeout: 300_000,
  },
});
