/**
 * The phone app carries the website's arena as one built page (TASK-302, PRD
 * §12 q1505). Built again here and compared, so a change to the arena that was
 * not built into the app fails on the website's own tests.
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

const web = resolve(import.meta.dirname, '../..');
const carried = resolve(import.meta.dirname, '../../../mobile/assets/arena/arena-page.json');

describe('the phone’s arena page', () => {
  it('is this website’s arena: run `pnpm --filter @jeiger/web build:phone-arena` if not', () => {
    const dir = mkdtempSync(join(tmpdir(), 'phone-arena-'));
    try {
      const built = join(dir, 'page.json');
      execFileSync(process.execPath, [join(web, 'scripts/build-phone-arena.mjs'), built], {
        cwd: web,
        // Built as a person would build it, not as a test.
        env: { ...process.env, NODE_ENV: 'production', VITEST: '' },
      });
      // Not `toBe` on the text: a mismatch would print the whole page.
      expect(readFileSync(built, 'utf8') === readFileSync(carried, 'utf8')).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 60_000);
});
