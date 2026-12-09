import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';

const root = join(import.meta.dirname, '..', '..', 'src');

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((entry) => {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) {
      return sourceFiles(path);
    }
    return path.endsWith('.ts') ? [path] : [];
  });
}

const DECLARATION =
  /^export (declare )?(async )?(function|const|class|interface|type|abstract class|namespace) [A-Za-z_]/;

describe('documentation', () => {
  it('has a TSDoc comment on every exported declaration', () => {
    const missing: string[] = [];
    for (const file of sourceFiles(root)) {
      const lines = readFileSync(file, 'utf8').split('\n');
      lines.forEach((line, index) => {
        if (!DECLARATION.test(line)) {
          return;
        }
        let previous = index - 1;
        while (
          previous >= 0 &&
          ((lines[previous] ?? '').trim() === '' ||
            (lines[previous] ?? '').trim().startsWith('// biome-ignore'))
        ) {
          previous -= 1;
        }
        if (previous < 0 || !(lines[previous] ?? '').trim().endsWith('*/')) {
          missing.push(`${relative(root, file)}:${index + 1}`);
        }
      });
    }
    expect(missing).toEqual([]);
  });
});
