import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

const here = dirname(fileURLToPath(import.meta.url));
const READMES = ['../README.md', '../../../README.md'];

/** Every ```ts / ```tsx fence of a README must be a type-checked example file. */
describe.each(READMES)('%s', (readme) => {
  const text = readFileSync(join(here, readme), 'utf8');
  const fences = [
    ...text.matchAll(
      /(<!-- example: ([\w.-]+) -->\n\n)?```(ts|tsx)\n([\s\S]*?)```/g
    )
  ];

  it('has code samples', () => {
    expect(fences.length).toBeGreaterThan(0);
  });

  it.each(fences.map((f) => [f[2] ?? '(no marker)', f] as const))(
    'sample %s is the example file',
    (name, fence) => {
      expect(name, 'a ts/tsx fence needs an example marker').not.toBe(
        '(no marker)'
      );
      const file = readFileSync(join(here, name), 'utf8');
      expect(fence[4]?.trimEnd()).toBe(file.trimEnd());
    }
  );
});
