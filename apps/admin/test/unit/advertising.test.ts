/**
 * Advertising ▸ Boosts/Spotlights, at the three seams a test can hold still
 * (P87e · TASK-087e).
 *
 * The screen itself is a Server Component over an API; what is worth asserting
 * without a server is the part that is a *decision* rather than a fetch:
 *
 * 1. **the node asks for the permission its routes ask for**, and that
 *    permission is non-mutating — which is the whole of whether the Read-only
 *    Auditor can see this console at all (P55, and P54's "assert the split as
 *    a property of the shipped catalogue, so nothing ever names a role");
 * 2. **the price-line format is one format**, shared with Subscriptions ▸
 *    Consumables rather than copied, so an operator who prices a Notes pack in
 *    the morning is not learning a second syntax in the afternoon;
 * 3. **the write is a different permission from the read**, because the page
 *    draws the forms on one and the table on the other.
 */

import { describe, expect, it } from 'vitest';
import { PERMISSIONS } from '@jeiger/contracts';

import { formatAdPriceLines, parseAdPriceLines } from '../../src/lib/ad-packages';
import { navNodeAt, navSectionOf } from '../../src/lib/nav';

const NODE_PATH = '/advertising/boosts-spotlights';

describe('the Boosts/Spotlights node', () => {
  it('exists, is built, and is the task that built it', () => {
    const node = navNodeAt(NODE_PATH);
    expect(node?.label).toBe('Boosts/Spotlights');
    expect(node?.built).toBe(true);
    expect(node?.task).toBe('TASK-087');
  });

  it('sits inside the Advertising section P95 built around it', () => {
    /*
     * The Money precedent: this child shipped with its feature (P87e) while
     * the section stayed TASK-095's. P95 built the section — and handed the
     * three enterprise children to TASK-101 rather than shipping placeholders
     * that claim to be built.
     */
    const section = navSectionOf(NODE_PATH);
    expect(section?.label).toBe('Advertising');
    // P95 built the section around it; the node keeps the task that built it.
    expect(section?.built).toBe(true);
    expect(section?.task).toBe('TASK-095');
    expect(navNodeAt(NODE_PATH)?.task).toBe('TASK-087');
  });

  it('asks for permission.ad.read, which is what its routes ask for', () => {
    // `GET /admin/ads/packages`, `…/campaigns` and `…/rules` are all `READ =
    // 'permission.ad.read'`. P95 moved the section itself off `…manage` for the
    // same reason, so the node now inherits the key it used to override.
    expect(navNodeAt(NODE_PATH)?.permission).toBe('permission.ad.read');
    expect(navSectionOf(NODE_PATH)?.permission).toBe('permission.ad.read');
  });

  it('is drawn on a non-mutating permission and written on a mutating one', () => {
    const read = PERMISSIONS.find((entry) => entry.key === 'permission.ad.read');
    const manage = PERMISSIONS.find((entry) => entry.key === 'permission.ad.manage');
    expect(read?.mutating).toBe(false);
    expect(manage?.mutating).toBe(true);
    // Internal, never business- or group-scoped: a scoped key on an internal
    // section is invisible to every operator and nothing else catches it.
    expect(read?.scopes).toContain('internal');
    expect(read?.scopes).not.toContain('business');
    expect(read?.scopes).not.toContain('group');
  });
});

describe('a package’s price lines', () => {
  it('reads a country price and a global one, in minor units', () => {
    const read = parseAdPriceLines('GB GBP 2500\n* USD 2999');
    expect(read.ok).toBe(true);
    if (!read.ok) return;
    expect(read.prices).toEqual([
      { country: 'GB', currency: 'GBP', amountMinor: 2500 },
      { country: null, currency: 'USD', amountMinor: 2999 },
    ]);
  });

  it('upper-cases a country and a currency, and ignores blank lines', () => {
    const read = parseAdPriceLines('\n  gb  gbp  2500 \n\n');
    expect(read.ok).toBe(true);
    if (!read.ok) return;
    expect(read.prices).toEqual([{ country: 'GB', currency: 'GBP', amountMinor: 2500 }]);
  });

  it('refuses a line it cannot read, naming the line', () => {
    const read = parseAdPriceLines('GB GBP 2500\n£25 in Britain');
    expect(read.ok).toBe(false);
    if (read.ok) return;
    expect(read.errors).toHaveLength(1);
    expect(read.errors[0]?.line).toBe(2);
  });

  it('refuses a decimal, because money here is integer minor units', () => {
    // `25.00` is not "2500 pence"; accepting it would be a second money
    // arithmetic, which CLAUDE.md forbids outright.
    expect(parseAdPriceLines('GB GBP 25.00').ok).toBe(false);
  });

  it('round-trips what the edit form shows back into what the action sends', () => {
    const prices = [
      { country: null, currency: 'USD', amountMinor: 2999 },
      { country: 'GB', currency: 'GBP', amountMinor: 2500 },
    ];
    const read = parseAdPriceLines(formatAdPriceLines(prices));
    expect(read.ok).toBe(true);
    if (!read.ok) return;
    // The order the field shows is the global first; the set is what matters.
    expect(
      [...read.prices].sort((a, b) => (a.country ?? '').localeCompare(b.country ?? '')),
    ).toEqual([...prices].sort((a, b) => (a.country ?? '').localeCompare(b.country ?? '')));
  });
});
