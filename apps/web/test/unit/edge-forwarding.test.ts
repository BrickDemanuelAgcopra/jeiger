/**
 * Every call a Server Action makes to the API carries the edge's headers
 * (P75 · PDD §19 step 3; `GEO-1`, `FLAG-1`).
 *
 * The API decides a region- or city-targeted capability from the country and
 * city the edge wrote on the *browser's* request (`geo.ip_headers`); the BFF
 * is a second hop and has to hand them on (`forwardedFromHeaders`). Until P75
 * thirteen action files did not: every write they made was judged as coming
 * from nowhere, so a pilot-region Meetup (PDD §19 step 2) or a pilot-city Date
 * Event (step 3) could never be created from the web, and the API's per-client
 * throttle saw the web pod rather than the person. The Phase 3 gate's journey
 * — the first spec to send the headers — found it.
 *
 * So this is a sweep rather than a spot check: each `apiFetch({…})` /
 * `rawApiFetch({…})` in `src/actions` must name `forward` in its request
 * object, and `lib/server/can.ts` must forward to `/me/can`.
 *
 * P94j (PRD §12 q454) extends it to the reads in `src/lib/server`, ten of which
 * still forwarded nothing — among them the masonry feed, whose order comes from
 * a per-region seed. The rule is one line: **a read made for this request
 * forwards; a `"use cache"` read never does.** A cached answer is shared by
 * everybody who asks, so a cache keyed without the country would serve one
 * market's answer to another (a cached read that depends on the country takes
 * it as an argument and sends it itself — `lib/server/cms.ts`), and a
 * `"use cache"` scope cannot call `headers()` anyway.
 */

import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const SRC = join(import.meta.dirname, '../../src');
const ACTIONS = join(SRC, 'actions');

/** The request object of each call: from `({` to its matching `})`. */
function requestObjects(source: string): string[] {
  const objects: string[] = [];
  const opener = /\b(?:apiFetch|rawApiFetch)(?:<[^()]*?>)?\(\{/gu;
  for (const match of source.matchAll(opener)) {
    let depth = 1;
    let index = (match.index ?? 0) + match[0].length;
    const start = index;
    while (depth > 0 && index < source.length) {
      const char = source[index];
      if (char === '{') depth += 1;
      if (char === '}') depth -= 1;
      index += 1;
    }
    objects.push(source.slice(start, index));
  }
  return objects;
}

/** The source with its comments blanked, so a comment saying "use cache" decides nothing. */
function withoutComments(source: string): string {
  return source.replaceAll(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/gu, (comment) =>
    ' '.repeat(comment.length),
  );
}

/**
 * Whether `offset` sits in a function whose body says `'use cache'`: the text
 * from the nearest `function` keyword before it. Arrow functions are the
 * per-request `cache(async () => …)` reads, which never say it.
 */
function inCachedScope(code: string, offset: number): boolean {
  const before = code.slice(0, offset);
  const start = before.lastIndexOf('function');
  return start >= 0 && /['"]use cache['"]/u.test(before.slice(start));
}

/** Each call's request object, with whether it is in a cached scope. */
function calls(source: string): { body: string; cached: boolean }[] {
  const code = withoutComments(source);
  const found: { body: string; cached: boolean }[] = [];
  const opener = /\b(?:apiFetch|rawApiFetch)(?:<[^()]*?>)?\(\{/gu;
  for (const match of code.matchAll(opener)) {
    const [body = ''] = requestObjects(code.slice(match.index ?? 0));
    found.push({ body, cached: inCachedScope(code, match.index ?? 0) });
  }
  return found;
}

/** A request object that forwards: by name, or by spreading search's viewer context. */
function forwards(body: string): boolean {
  return /\bforward\b/u.test(body) || body.includes('...(await viewerContext())');
}

/**
 * Helpers that call the API on behalf of `"use cache"` scopes only, so the call
 * inside them is cached though its own function does not say so. Each is held
 * to that: every call site of the helper must itself be in a cached scope.
 */
const CACHED_ONLY_HELPERS: Readonly<Record<string, readonly string[]>> = {
  'cms.ts': ['readOrNull'],
};

const files = readdirSync(ACTIONS).filter((name) => name.endsWith('.actions.ts'));

describe('Server Actions forward the edge headers to the API', () => {
  it('finds the action files', () => {
    expect(files.length).toBeGreaterThan(10);
  });

  it.each(files)('%s', (name) => {
    const source = readFileSync(join(ACTIONS, name), 'utf8');
    const missing = requestObjects(source).filter((body) => !/\bforward\b/u.test(body));
    expect(
      missing.map((body) => body.slice(0, 120).replaceAll(/\s+/gu, ' ')),
      `${name}: an API call without \`forward: await forwardedFromHeaders()\``,
    ).toEqual([]);
  });

  it('lib/server/can.ts sends the geo headers to /me/can', () => {
    const source = readFileSync(join(SRC, 'lib/server/can.ts'), 'utf8');
    expect(source).toContain('forwardedFromHeaders()');
    expect(source).toMatch(/\.\.\.geo/u);
  });
});

const SERVER = join(SRC, 'lib/server');
/** `api-client.ts` is the client itself; its calls are the forwarding. */
const readModules = readdirSync(SERVER).filter(
  (name) => name.endsWith('.ts') && name !== 'api-client.ts',
);

describe('lib/server reads forward the edge headers, and cached reads do not (q454)', () => {
  it('finds the read modules, the ten q454 names among them', () => {
    for (const name of [
      'account',
      'business',
      'cached',
      'content',
      'feed',
      'media',
      'messaging',
      'notifications',
      'social',
      'taxonomy',
    ]) {
      expect(readModules).toContain(`${name}.ts`);
    }
  });

  it.each(readModules)('%s', (name) => {
    const source = readFileSync(join(SERVER, name), 'utf8');
    const helpers = CACHED_ONLY_HELPERS[name] ?? [];
    const code = withoutComments(source);
    const insideHelper = (body: string): boolean =>
      helpers.some((helper) => {
        const start = code.indexOf(`function ${helper}`);
        const at = code.indexOf(body);
        const next = code.indexOf('function', start + 1);
        return start >= 0 && at > start && (next < 0 || at < next);
      });
    const found = calls(source);
    const unforwarded = found
      .filter((call) => !call.cached && !forwards(call.body) && !insideHelper(call.body))
      .map((call) => call.body.slice(0, 120).replaceAll(/\s+/gu, ' '));
    const cachedReadingHeaders = found
      .filter((call) => call.cached && /forwardedFromHeaders/u.test(call.body))
      .map((call) => call.body.slice(0, 120).replaceAll(/\s+/gu, ' '));
    expect(unforwarded, `${name}: a per-request read without \`forward\``).toEqual([]);
    expect(cachedReadingHeaders, `${name}: a "use cache" read forwarding this request`).toEqual([]);
  });

  it.each(Object.entries(CACHED_ONLY_HELPERS))(
    '%s: each cached-only helper is called only from cached scopes',
    (name, helpers) => {
      const code = withoutComments(readFileSync(join(SERVER, name), 'utf8'));
      for (const helper of helpers) {
        const sites = [...code.matchAll(new RegExp(String.raw`\b${helper}\(`, 'gu'))]
          .map((match) => match.index ?? 0)
          .filter((index) => !code.slice(Math.max(index - 9, 0), index).includes('function'));
        expect(sites.length, `${helper} has callers`).toBeGreaterThan(0);
        for (const index of sites)
          expect(inCachedScope(code, index), `${helper} at ${index}`).toBe(true);
      }
    },
  );

  it('tells a cached scope from a per-request one', () => {
    const source = [
      "export async function a() { 'use cache'; return apiFetch({ path: '/x' }); }",
      "export async function b() { return apiFetch({ path: '/y' }); }",
    ].join('\n');
    expect(calls(source).map((call) => call.cached)).toEqual([true, false]);
    // A comment that says "use cache" is not a cached scope.
    expect(
      calls("/* 'use cache' */\nconst c = cache(async () => apiFetch({ path: '/z' }));"),
    ).toEqual([{ body: " path: '/z' }", cached: false }]);
  });
});
