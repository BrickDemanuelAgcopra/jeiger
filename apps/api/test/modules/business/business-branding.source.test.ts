/**
 * TASK-101o (q998) · `BUSINESS_BRANDING`: a co-brand partner's logo is drawn
 * by the listing page's own `branding` rule — a published listing, a logo,
 * and the upgrade, or nothing.
 */

import { describe, expect, it } from 'vitest';

import { BusinessBrandingSource } from '../../../src/modules/business/page/business-branding.source.js';

const LISTING = '7a777777-0000-4000-8000-000000000001';
const LOGO = '7a777777-0000-4000-8000-000000000002';

function source(row: Record<string, unknown> | undefined, branding: boolean) {
  const asked: unknown[] = [];
  const store = { findById: async (id: string) => (id === LISTING ? row : undefined) };
  const upgrades = {
    upgradesFor: async (seen: unknown) => {
      asked.push(seen);
      return { branding };
    },
    // TASK-326 · the Enhanced profile, answered by the same service.
    keepsCompetitorsOut: async (seen: unknown) => {
      asked.push(seen);
      return branding;
    },
  };
  return { port: new BusinessBrandingSource(store as never, upgrades as never), asked };
}

describe('BusinessBrandingSource', () => {
  it('answers the logo of a published listing whose page carries branding', async () => {
    const row = { id: LISTING, status: 'published', logoMediaId: LOGO };
    const { port, asked } = source(row, true);
    expect(await port.logoOf(LISTING)).toBe(LOGO);
    // The page's own decision, asked of the row itself.
    expect(asked).toEqual([row]);
  });

  it('answers nothing without branding, a logo, a published listing or the listing', async () => {
    expect(
      await source({ id: LISTING, status: 'published', logoMediaId: LOGO }, false).port.logoOf(
        LISTING,
      ),
    ).toBeNull();
    const noLogo = source({ id: LISTING, status: 'published', logoMediaId: null }, true);
    expect(await noLogo.port.logoOf(LISTING)).toBeNull();
    expect(noLogo.asked).toEqual([]);
    expect(
      await source({ id: LISTING, status: 'draft', logoMediaId: LOGO }, true).port.logoOf(LISTING),
    ).toBeNull();
    expect(await source(undefined, true).port.logoOf(LISTING)).toBeNull();
  });
});

describe('BusinessBrandingSource — a page kept clear of competitors (TASK-326)', () => {
  it('asks the page’s own rule about the row, and answers no for a listing that does not exist', async () => {
    const row = { id: LISTING, status: 'published', logoMediaId: null };
    const held = source(row, true);
    expect(await held.port.keepsCompetitorsOut(LISTING)).toBe(true);
    expect(held.asked).toEqual([row]);

    expect(await source(row, false).port.keepsCompetitorsOut(LISTING)).toBe(false);
    const missing = source(undefined, true);
    expect(await missing.port.keepsCompetitorsOut(LISTING)).toBe(false);
    expect(missing.asked).toEqual([]);
  });
});
