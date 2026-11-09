/**
 * Every function a migration file exports is loaded by TypeORM as a migration
 * (`DirectoryExportedClassesLoader` keeps any `typeof === 'function'` export),
 * and one whose name does not end in a 13-digit timestamp stops `db:migrate`
 * before anything runs. v0.7.30's first deploy failed that way over a helper
 * (TASK-233). A migration file exports its class and, at most, data.
 */

import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

const MIGRATIONS = fileURLToPath(new URL('../../src/migrations', import.meta.url));

describe('migration files', () => {
  const files = readdirSync(MIGRATIONS).filter((name) => name.endsWith('.ts'));

  it('finds the migrations', () => {
    expect(files.length).toBeGreaterThan(100);
  });

  it('export no function, and only classes named with their timestamp', () => {
    const offenders: string[] = [];
    for (const name of files) {
      const source = readFileSync(join(MIGRATIONS, name), 'utf8');
      if (/^export\s+(?:async\s+)?function\b/mu.test(source)) offenders.push(`${name}: function`);
      if (/^export\s+const\s+\w+\s*=\s*(?:async\s*)?\(/mu.test(source)) {
        offenders.push(`${name}: arrow function`);
      }
      for (const match of source.matchAll(/^export\s+class\s+(\w+)/gmu)) {
        if (!/\d{13}$/u.test(match[1] ?? '')) offenders.push(`${name}: class ${match[1]}`);
      }
    }
    expect(offenders).toEqual([]);
  });
});
