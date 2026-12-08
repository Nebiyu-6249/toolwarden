import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const root = join(import.meta.dirname, '..', '..', 'src');

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((entry) => {
    const path = join(dir, entry);
    return statSync(path).isDirectory() ? sourceFiles(path) : path.endsWith('.ts') ? [path] : [];
  });
}

const forbidden: [string, RegExp][] = [
  ['node: imports', /from\s+['"]node:/],
  ['eval', /\beval\s*\(/],
  ['new Function', /new\s+Function\s*\(/],
  ['network access', /\b(fetch|XMLHttpRequest|WebSocket)\s*\(/],
  ['timers', /\b(setTimeout|setInterval)\s*\(/],
  ['Math.random', /Math\.random/],
  ['console output', /\bconsole\./],
  ['process access', /\bprocess\./],
  ['emoji', /[\u{1F000}-\u{1FAFF}]|[\u{2600}-\u{27BF}]|\u{FE0F}/u],
];

describe('source purity', () => {
  const files = sourceFiles(root);

  it('finds the source files', () => {
    expect(files.length).toBeGreaterThan(5);
  });

  for (const [name, pattern] of forbidden) {
    it(`has no ${name}`, () => {
      const offenders = files.filter((file) => pattern.test(readFileSync(file, 'utf8')));
      expect(offenders).toEqual([]);
    });
  }

  it('declares no mutable module-level state', () => {
    const offenders = files.filter((file) =>
      /^(export\s+)?(let|var)\s/m.test(readFileSync(file, 'utf8')),
    );
    expect(offenders).toEqual([]);
  });
});
