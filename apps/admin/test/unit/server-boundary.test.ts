/**
 * The server/client boundary, asserted over the source rather than trusted.
 *
 * Three rules, each of which has a failure mode that is hard to spot in review
 * and easy to spot here:
 *
 * 1. **Everything in `lib/server/` imports `server-only`.** That is what makes
 *    a Client Component importing one a *build* failure rather than a token in
 *    a browser bundle.
 * 2. **`ADMIN_IP_ALLOWLIST` is never public.** A `NEXT_PUBLIC_` version of it
 *    would publish the operator's office ranges to every visitor.
 * 3. **A `'use server'` module exports only async functions.** Every export of
 *    one becomes an RPC endpoint the browser may call, and Next rejects the
 *    whole module's exports if any is not a function — which surfaces as a
 *    missing import in some unrelated file. P31 hit exactly that with a
 *    `const` beside an action.
 */

import { readFileSync, readdirSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const SRC = resolve(import.meta.dirname, '../../src');

function filesUnder(directory: string): string[] {
  return readdirSync(directory).flatMap((entry) => {
    const path = resolve(directory, entry);
    if (statSync(path).isDirectory()) return filesUnder(path);
    return /\.tsx?$/u.test(entry) ? [path] : [];
  });
}

const sources = filesUnder(SRC).map((path) => ({
  path,
  relative: path.slice(SRC.length + 1).replaceAll('\\', '/'),
  text: readFileSync(path, 'utf8'),
}));

describe('lib/server', () => {
  const serverModules = sources.filter((file) => file.relative.startsWith('lib/server/'));

  it('has modules to check', () => {
    expect(serverModules.length).toBeGreaterThan(5);
  });

  it.each(serverModules)('$relative imports server-only, first', (file) => {
    expect(file.text.startsWith("import 'server-only';")).toBe(true);
  });

  it('is never imported from a file marked "use client"', () => {
    // The build enforces this too; naming it here makes the failure legible.
    const offenders = sources
      .filter((file) => file.text.trimStart().startsWith("'use client'"))
      .filter((file) =>
        /from '@\/lib\/server\//u.test(file.text.replace(/import type[^;]+;/gu, '')),
      )
      .map((file) => file.relative);

    expect(offenders).toEqual([]);
  });
});

describe('ADMIN_IP_ALLOWLIST', () => {
  it('is never exposed as a NEXT_PUBLIC_ value', () => {
    const offenders = sources
      .filter((file) => file.text.includes('NEXT_PUBLIC_ADMIN_IP_ALLOWLIST'))
      .map((file) => file.relative);

    expect(offenders).toEqual([]);
  });

  it('is read in the proxy alone', () => {
    /*
     * `proxy.ts` reads `process.env` directly rather than through
     * `lib/server/env.ts`, deliberately: it runs before and outside a request
     * scope on every request, and parsing the whole environment there would be
     * work on the app's hottest path. That exception is fine — a second one
     * would not be, because it would be a second place the list could be
     * wrong.
     */
    const readers = sources
      .filter((file) => file.text.includes("'ADMIN_IP_ALLOWLIST'"))
      .map((file) => file.relative);

    expect(readers).toEqual(['proxy.ts']);
  });

  it('never reaches the value the browser is handed', () => {
    const env = sources.find((file) => file.relative === 'lib/server/env.ts');
    const publicEnv = env?.text.slice(env.text.indexOf('export function publicEnv')) ?? '';
    expect(publicEnv).not.toContain('ALLOWLIST');
  });
});

describe("'use server' modules", () => {
  const actions = sources.filter((file) => file.text.trimStart().startsWith("'use server'"));

  it('are the action files, and only those', () => {
    expect(actions.map((file) => file.relative).toSorted()).toEqual(
      [
        'actions/config.actions.ts',
        'actions/flags.actions.ts',
        'actions/maintenance.actions.ts',
        'actions/roles.actions.ts',
        'actions/session.actions.ts',
        'actions/users.actions.ts',
      ].toSorted(),
    );
  });

  it.each(actions)('$relative exports only async functions', (file) => {
    /*
     * Every export becomes an RPC endpoint. A `const` among them makes Next
     * answer "The module has no exports at all", which surfaces as a missing
     * import somewhere else entirely — a confusing way to learn the rule, and
     * the reason `MAINTENANCE_CONFIRMATION` lives in `lib/maintenance.ts`.
     *
     * Type-only exports are erased and are therefore fine.
     */
    const exports = [...file.text.matchAll(/^export (?!type |interface )(\w+)/gmu)].map(
      ([, keyword]) => keyword,
    );

    expect(exports.length).toBeGreaterThan(0);
    for (const keyword of exports) {
      expect(keyword, `${file.relative} exports a non-function`).toBe('async');
    }
  });

  it('never hands the guard out as an endpoint', () => {
    // `authorise` returns the operator's access token. Marking its module
    // `'use server'` would publish a route that hands a token to anyone asking.
    const guard = sources.find((file) => file.relative === 'actions/guard.ts');
    expect(guard?.text.startsWith("import 'server-only';")).toBe(true);
  });
});
