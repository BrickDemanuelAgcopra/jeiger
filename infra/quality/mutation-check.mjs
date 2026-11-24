#!/usr/bin/env node
/**
 * Mutation checks as data — TASK-241 follow-up (owner, 2026-11-22).
 *
 * Each entry of a list (`infra/quality/mutations/*.json`) breaks one guard in one
 * file and names the test that must then fail. For each: the file is copied
 * aside, the guard broken (its `find` must occur exactly once), the named test
 * run, and the file restored in `finally` from the copy — never from git, which
 * would also throw away uncommitted work (the rules' "mutation checks and git
 * checkout" lesson). A mutant the test does not kill fails the run.
 *
 *   node infra/quality/mutation-check.mjs infra/quality/mutations/task-241.json
 *   node infra/quality/mutation-check.mjs --check infra/quality/mutations/task-241.json
 *
 * `--check` only proves every `find` still occurs once (run it beside lint; it
 * starts no test). The full run is `.github/workflows/mutation.yml` — tests run
 * on CI, never on the owner's PC (owner, 2026-10-25).
 */

import { spawnSync } from 'node:child_process';
import { copyFileSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const args = process.argv.slice(2);
const checkOnly = args.includes('--check');
const lists = args.filter((arg) => !arg.startsWith('--'));
if (lists.length === 0) {
  console.error('usage: mutation-check.mjs [--check] <list.json>...');
  process.exit(2);
}

const root = resolve(import.meta.dirname, '../..');
const PACKAGE_DIRS = {
  '@jeiger/contracts': 'packages/contracts',
  api: 'apps/api',
  '@jeiger/web': 'apps/web',
  '@jeiger/business': 'apps/business',
  '@jeiger/mobile': 'apps/mobile',
};

const occurrences = (text, needle) => text.split(needle).length - 1;

let failures = 0;
for (const list of lists) {
  const { mutations } = JSON.parse(readFileSync(resolve(root, list), 'utf8'));
  for (const mutation of mutations) {
    const path = resolve(root, mutation.file);
    const source = readFileSync(path, 'utf8');
    const found = occurrences(source, mutation.find);
    if (found !== 1) {
      console.log(`FAIL ${mutation.id}: its guard occurs ${found} times in ${mutation.file}`);
      failures += 1;
      continue;
    }
    const dir = PACKAGE_DIRS[mutation.package];
    if (dir === undefined) {
      console.log(`FAIL ${mutation.id}: unknown package ${mutation.package}`);
      failures += 1;
      continue;
    }
    if (checkOnly) {
      console.log(`ok   ${mutation.id}: guard found once`);
      continue;
    }

    const aside = join(tmpdir(), `mutation-${mutation.id}-${process.pid}`);
    copyFileSync(path, aside);
    try {
      writeFileSync(path, source.replace(mutation.find, mutation.replace));
      const command =
        mutation.runner === 'jest'
          ? ['exec', 'jest', '--ci', mutation.test]
          : ['exec', 'vitest', 'run', mutation.test];
      const run = spawnSync('pnpm', command, {
        cwd: resolve(root, dir),
        stdio: 'ignore',
        env: { ...process.env, CI: 'true' },
        shell: process.platform === 'win32',
      });
      if (run.status === 0) {
        console.log(`FAIL ${mutation.id}: ${mutation.test} still passed with the guard broken`);
        failures += 1;
      } else {
        console.log(`ok   ${mutation.id}: ${mutation.test} failed, as it must`);
      }
    } finally {
      copyFileSync(aside, path);
      rmSync(aside, { force: true });
    }
  }
}

if (failures > 0) {
  console.log(`${failures} mutation check(s) failed`);
  process.exit(1);
}
console.log(checkOnly ? 'every guard is where the list says' : 'every mutant was killed');
