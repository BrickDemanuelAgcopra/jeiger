/**
 * TASK-191 · `PAY-3` — the API version the client pins is the installed SDK's
 * and the production webhook destination's.
 *
 * Three things have to agree, and only one of them is in this repository's
 * type system:
 *
 * - `stripe.client.ts`'s `apiVersion`, which shapes every response we read;
 * - `stripe`'s own `API_VERSION`, the version its types describe (a literal
 *   other than it fails the typecheck, so this half is belt and braces);
 * - the dashboard destination's API version, which shapes every Snapshot
 *   payload the webhook handlers read. That one is set in Stripe (the prod
 *   destination `jeiger-prod-sandbox`, 2026-10-25: `2026-09-30.endive`), so it
 *   is written down here, and moving the SDK past it fails this test until
 *   somebody moves the destination too.
 */

import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { Stripe } from 'stripe';
import { describe, expect, it } from 'vitest';

/** The API version of the production event destinations in the Stripe dashboard. */
const DESTINATION_API_VERSION = '2026-09-30.endive';

const source = readFileSync(
  resolve(
    dirname(fileURLToPath(import.meta.url)),
    '../../../src/modules/commerce/stripe/stripe.client.ts',
  ),
  'utf8',
);

describe('the pinned Stripe API version (TASK-191)', () => {
  const pinned = [...source.matchAll(/^\s*apiVersion: '([^']+)',$/gmu)].map((match) => match[1]);

  it('is pinned once', () => {
    expect(pinned).toHaveLength(1);
  });

  it("is the installed SDK's version", () => {
    expect(pinned[0]).toBe(Stripe.API_VERSION);
  });

  it("is the webhook destination's version", () => {
    expect(pinned[0]).toBe(DESTINATION_API_VERSION);
  });
});
