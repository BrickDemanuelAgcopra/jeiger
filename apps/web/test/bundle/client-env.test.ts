/**
 * P28 acceptance criterion: **only `NEXT_PUBLIC_*` in the client bundle.**
 *
 * CLAUDE.md (Frontend): "only `NEXT_PUBLIC_*` reaches the browser". Next inlines
 * `process.env.NEXT_PUBLIC_*` into the client chunks at build time, and a
 * server value that found its way into a Client Component would be inlined the
 * same way — baked into the image, served to every visitor, and invisible in
 * code review because the leak is a build-time substitution rather than a line
 * of source.
 *
 * So this test reads the **built output**, not the source.
 *
 * ## It runs against `.next/static` and therefore needs a build
 *
 * That is why it is its own Vitest project (`bundle`) with its own script:
 * `pnpm test:bundle` builds and then runs it, and CI runs it after the build
 * step. Putting it in `pnpm test` would mean either a failing suite on a clean
 * checkout or a test that silently skips itself — and a skipped acceptance
 * criterion is not one.
 *
 * ## What it looks for
 *
 * The **values**, not the names. A variable name in a chunk proves nothing (a
 * string like `"CSRF_SECRET"` could be a key in an error message); the secret
 * itself appearing is the actual leak. `.env` supplies distinctive values and
 * the build inlines whatever it is going to inline.
 */

import { readdirSync, readFileSync, statSync } from 'node:fs';
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const APP_ROOT = resolve(import.meta.dirname, '../..');
const STATIC_DIR = join(APP_ROOT, '.next/static');

/**
 * Every `.js` file the browser could download.
 *
 * `.next/static` is exactly what `web.Dockerfile` copies for the CDN to serve,
 * so this is the set a visitor can actually fetch.
 */
function clientChunks(directory: string): string[] {
  if (!existsSync(directory)) return [];

  return readdirSync(directory).flatMap((entry) => {
    const path = join(directory, entry);
    if (statSync(path).isDirectory()) return clientChunks(path);
    return path.endsWith('.js') ? [path] : [];
  });
}

const chunks = clientChunks(STATIC_DIR);
const bundle = chunks.map((path) => readFileSync(path, 'utf8')).join('\n');

/**
 * Server-only values, from `.env.example`, which the build reads as `.env`.
 *
 * Each is distinctive enough that a match is a real leak rather than a
 * coincidence — `replace_me_with_32_bytes_of_random` does not occur by chance.
 */
const SERVER_ONLY_VALUES: readonly [string, string][] = [
  ['CSRF_SECRET', 'replace_me_with_32_bytes_of_random'],
  ['API_INTERNAL_URL', 'http://127.0.0.1:3001'],
  ['OTEL_SERVICE_NAME', 'jeiger-web-consumer'],
];

describe('the client bundle', () => {
  it('exists, so a green run means something', () => {
    // Without this, every assertion below passes against an empty string.
    expect(
      chunks.length,
      `no chunks under ${STATIC_DIR} — run \`pnpm build\` before \`pnpm test:bundle\``,
    ).toBeGreaterThan(0);
    expect(bundle.length).toBeGreaterThan(10_000);
  });

  it.each(SERVER_ONLY_VALUES)('does not contain %s', (name, value) => {
    expect(bundle.includes(value), `${name}'s value reached a client chunk`).toBe(false);
  });

  it('does not contain the `server-only` marker module', () => {
    // If a `'use client'` file imported `lib/server/*`, the build would already
    // have failed — this is the belt to that braces.
    expect(bundle).not.toContain('This module cannot be imported from a Client Component');
  });

  it('contains the app\'s own client code, so the test is not vacuously green', () => {
    /*
     * The converse assertion, and the one that makes the others meaningful: if
     * the chunks held only framework code — a changed build layout, a moved
     * directory — every "does not contain" above would pass while scanning
     * nothing of ours.
     *
     * These two cookie names are read by Client Components (`readCsrfCookie`
     * and `SessionRefresher`), so their presence proves the scan covered the
     * app's client modules. Neither is a secret: one is a CSRF token's public
     * half, the other an expiry timestamp.
     */
    expect(bundle, 'no JEIGER client code found in the chunks').toContain('jg_csrf');
    expect(bundle).toContain('jg_at_exp');
  });

  it('inlines no environment variable this app did not declare public', () => {
    /*
     * A structural check rather than a value one: anything shaped like an env
     * substitution left in a chunk should be a `NEXT_PUBLIC_` name. Next
     * rewrites `process.env.NEXT_PUBLIC_X` to its value, so a surviving
     * `process.env.SOMETHING` in client code is a variable that will be read at
     * runtime in the browser — where it is always `undefined`, and where the
     * name itself may describe server configuration.
     */
    const referenced = [...bundle.matchAll(/process\.env\.([A-Z][A-Z0-9_]{2,})/gu)].map(
      (match) => match[1] ?? '',
    );

    const leaked = [...new Set(referenced)].filter(
      (name) => !name.startsWith('NEXT_PUBLIC_') && !ALLOWED_RUNTIME_NAMES.has(name),
    );

    expect(leaked, `client chunks reference non-public env: ${leaked.join(', ')}`).toEqual([]);
  });
});

/**
 * Names React and Next themselves read in client code.
 *
 * `NODE_ENV` is the standard development/production switch every React build
 * branches on, and `__NEXT_*` are the framework's own runtime flags. Neither
 * describes JEIGER configuration.
 */
const ALLOWED_RUNTIME_NAMES = new Set(['NODE_ENV']);
