import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

const source = (path: string) => fileURLToPath(new URL(path, import.meta.url));

export default defineConfig({
  resolve: {
    // Examples import the package by name. Tests run them against the source.
    alias: [
      { find: /^toolwarden$/, replacement: source('./src/index.ts') },
      { find: /^toolwarden\/loop$/, replacement: source('./src/adapters/loop/index.ts') },
      { find: /^toolwarden\/ai-sdk$/, replacement: source('./src/adapters/ai-sdk/index.ts') },
      { find: /^toolwarden\/mcp$/, replacement: source('./src/adapters/mcp/index.ts') },
    ],
  },
  test: {
    include: ['test/**/*.test.ts'],
    environment: 'node',
    coverage: {
      provider: 'v8',
      include: ['src/**/*.ts'],
      reporter: ['text', 'lcov'],
      thresholds: {
        lines: 90,
      },
    },
  },
});
