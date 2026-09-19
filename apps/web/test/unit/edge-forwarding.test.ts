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
