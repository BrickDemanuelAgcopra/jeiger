/**
 * `ADS-2`'s promotions bought by a business (`PromotionService.purchase`) and
 * the payment outcome that moves them (`paymentSettled`). The organizer's
 * boost refusals are `organizer-boost.test.ts`'s.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AdCampaignStatus, AdPromotionPurchase } from '@jeiger/contracts';

import { PromotionService } from '../../../src/modules/ads/promotions/promotion.service.js';
import { AdsRejectedError } from '../../../src/modules/ads/ads.errors.js';
import type { AdCampaignRow } from '../../../src/modules/ads/entities/ads.entities.js';
import type { CampaignPatch } from '../../../src/modules/ads/ads.store.js';
import { FakeFlags, fakeConfig } from './support/ads-fakes.js';

const BUSINESS = '11111111-1111-4111-8111-111111111111';
const BUYER = '22222222-2222-4222-8222-222222222222';
const PRODUCT = '33333333-3333-4333-8333-333333333333';
const PACKAGE = '44444444-4444-4444-8444-444444444444';
const CAMPAIGN = '55555555-5555-4555-8555-555555555555';
const EVENT = '66666666-6666-4666-8666-666666666666';

const REQUEST: AdPromotionPurchase = {
  packageId: PACKAGE,
  subject: { type: 'product', id: PRODUCT },
  creative: { headline: 'New in', body: null, imageMediaId: null, cta: 'shop' },
};

async function refusal(work: Promise<unknown>): Promise<AdsRejectedError> {
  try {
    await work;
  } catch (error) {
    if (error instanceof AdsRejectedError) return error;
    throw error;
  }
  throw new Error('expected a refusal');
}

function harness(config: Record<string, unknown> = {}) {
  const rows = new Map<string, AdCampaignRow>();
  const flags = new FakeFlags();
  const store = {
    findPackage: vi.fn(async () => ({
      row: {
        id: PACKAGE,
        code: 'featured-7',
        kind: 'featured_masonry' as const,
        name: 'Featured',
        durationDays: 7,
        active: true,
      },
      prices: [
        { country: null, currency: 'GBP', amountMinor: '2000' },
        { country: 'FR', currency: 'EUR', amountMinor: '2500' },
      ],
    })),
    transaction: vi.fn(async (work: (manager: unknown) => Promise<unknown>) => work({})),
    ensureAdvertiser: vi.fn(async () => undefined),
    insertCampaign: vi.fn(async (_m: unknown, values: Omit<AdCampaignRow, 'id'>) => {
      const row = { ...values, id: CAMPAIGN, paymentTransactionId: null } as AdCampaignRow;
      rows.set(CAMPAIGN, row);
      return { ...row };
    }),
    patchCampaign: vi.fn(async (_m: unknown, id: string, patch: CampaignPatch) => {
      Object.assign(rows.get(id) ?? {}, patch);
    }),
    lockCampaign: vi.fn(async (_m: unknown, id: string) => {
      const row = rows.get(id);
      return row === undefined ? null : { ...row };
    }),
    lockCampaignByPayment: vi.fn(async (_m: unknown, tx: string) => {
      const row = [...rows.values()].find((r) => r.paymentTransactionId === tx);
      return row === undefined ? null : { ...row };
    }),
    transition: vi.fn(
      async (
        _m: unknown,
        row: AdCampaignRow,
        to: AdCampaignStatus,
        _a: unknown,
        _n: unknown,
        patch: CampaignPatch = {},
      ) => {
        Object.assign(rows.get(row.id) ?? {}, patch, { status: to });
      },
    ),
    campaignsOfOrganizer: vi.fn(async () => []),
    liveBoostCount: vi.fn(async () => 0),
  };
  const subjects = {
    placeOf: vi.fn(async () => ({ region: 'GB' as string | null, timezone: 'Europe/London' })),
    assertOwned: vi.fn(async () => undefined),
    assertImage: vi.fn(async () => undefined),
    assertOrganizerOwned: vi.fn(async () => ({ eventId: EVENT, timezone: null as string | null })),
    liveSubjects: vi.fn(async () => new Set([`event:${EVENT}`])),
  };
  const announcer = { changed: vi.fn(async () => undefined) };
  const billing = {
    checkout: vi.fn(async () => ({
      transactionId: 'tx-1',
      status: 'pending' as 'pending' | 'succeeded' | 'cancelled' | 'requires_action',
      clientSecret: 'secret' as string | null,
    })),
    refund: vi.fn(async () => undefined),
  };
  const service = new PromotionService(
    store as never,
    subjects as never,
    announcer as never,
    fakeConfig(config) as never,
    flags as never,
    billing as never,
  );
  return { service, rows, store, subjects, announcer, billing, flags };
}

describe('PromotionService.purchase', () => {
  let h: ReturnType<typeof harness>;
  beforeEach(() => {
    h = harness();
  });

  const buy = (request: AdPromotionPurchase = REQUEST, idempotencyKey?: string) =>
    h.service.purchase({ businessId: BUSINESS, buyerId: BUYER, request, idempotencyKey });

  it('writes the promotion awaiting payment at the business’s price, then checks out', async () => {
    const result = await buy({
      ...REQUEST,
      targeting: { countries: ['GB'], locationIds: [], platforms: ['web'] },
      paymentMethodId: CAMPAIGN,
    });
    expect(result).toEqual({
      campaignId: CAMPAIGN,
      transactionId: 'tx-1',
      status: 'pending',
      clientSecret: 'secret' as string | null,
      amountMinor: 2000,
      currency: 'GBP',
    });
    const written = h.rows.get(CAMPAIGN);
    expect(written).toMatchObject({
      kind: 'featured_masonry',
      status: 'awaiting_payment',
      objective: 'awareness',
      placements: ['home_masonry'],
      priceMinor: '2000',
      durationDays: 7,
      timezone: 'Europe/London',
      paymentTransactionId: 'tx-1',
    });
    expect(written?.targeting).toMatchObject({ countries: ['GB'], platforms: ['web'] });
    expect(h.billing.checkout).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'boost',
        businessId: BUSINESS,
        idempotencyKey: `ad-promotion:${CAMPAIGN}`,
        paymentMethodId: CAMPAIGN,
      }),
    );
    expect(h.announcer.changed).toHaveBeenCalledWith(expect.anything(), 'created', {
      type: 'user',
      id: BUYER,
    });
  });

  it('prices in the business’s own country and uses the caller’s idempotency key', async () => {
    h.subjects.placeOf.mockResolvedValue({ region: 'FR', timezone: 'Nowhere/Real' });
    const result = await buy(REQUEST, 'key-1');
    expect(result).toMatchObject({ amountMinor: 2500, currency: 'EUR' });
    expect(h.rows.get(CAMPAIGN)?.timezone).toBe('UTC');
    expect(h.billing.checkout).toHaveBeenCalledWith(
      expect.objectContaining({ idempotencyKey: 'key-1' }),
    );
  });

  it('promotes an event as a conversion objective', async () => {
    h.store.findPackage.mockResolvedValueOnce({
      row: {
        id: PACKAGE,
        code: 'boost',
        kind: 'event_boost' as never,
        name: 'Boost',
        durationDays: 3,
        active: true,
      },
      prices: [{ country: null, currency: 'GBP', amountMinor: '900' }],
    });
    await buy({ ...REQUEST, subject: { type: 'event', id: EVENT } });
    expect(h.rows.get(CAMPAIGN)?.objective).toBe('conversions');
  });

  it('refuses an unknown, inactive or unpriced package, and the wrong subject kind', async () => {
    h.store.findPackage.mockResolvedValueOnce(null as never);
    expect((await refusal(buy())).reason).toBe('not_found');

    const inactive = await h.store.findPackage();
    h.store.findPackage.mockResolvedValueOnce({
      ...inactive,
      row: { ...inactive.row, active: false },
    });
    expect((await refusal(buy())).reason).toBe('package_inactive');

    h.store.findPackage.mockResolvedValueOnce({
      ...inactive,
      prices: [{ country: 'FR', currency: 'EUR', amountMinor: '1' }],
    });
    h.subjects.placeOf.mockResolvedValueOnce({ region: null, timezone: 'UTC' });
    expect((await refusal(buy())).reason).toBe('not_sold_here');

    const wrong = await refusal(buy({ ...REQUEST, subject: { type: 'business', id: BUSINESS } }));
    expect(wrong.reason).toBe('placement_not_sold');
    expect(h.store.insertCampaign).not.toHaveBeenCalled();
  });

  it('refuses a promotion for what is filed under a category that may not advertise (TASK-319)', async () => {
    const RESTRICTED = '77777777-7777-4777-8777-777777777777';
    const lineage = vi.fn(async () => ['88888888-8888-4888-8888-888888888888', RESTRICTED]);
    const listingOf = vi.fn(async () => BUSINESS);
    h = harness({ 'ads.restricted_category_ids': [RESTRICTED] });
    Object.assign(h.subjects, { categoryLineageOf: lineage, listingOf });
    const refused = await refusal(buy());
    expect(refused.reason).toBe('restricted_category');
    expect(listingOf).toHaveBeenCalledWith(REQUEST.subject);
    expect(lineage).toHaveBeenCalledWith(BUSINESS);
    // Refused before a row is written or a card is asked.
    expect(h.store.insertCampaign).not.toHaveBeenCalled();
    expect(h.billing.checkout).not.toHaveBeenCalled();

    // Filed elsewhere, it is sold.
    lineage.mockResolvedValue(['88888888-8888-4888-8888-888888888888']);
    expect((await buy()).campaignId).toBe(CAMPAIGN);

    // The shipped list is empty, and then the listing's categories are not even read.
    h = harness();
    const unread = vi.fn(async () => [RESTRICTED]);
    Object.assign(h.subjects, { categoryLineageOf: unread });
    await buy();
    expect(unread).not.toHaveBeenCalled();
  });

  it('closes the campaign and rethrows when checkout cannot start', async () => {
    h.billing.checkout.mockRejectedValueOnce(new Error('stripe down'));
    await expect(buy()).rejects.toThrow('stripe down');
    expect(h.rows.get(CAMPAIGN)?.status).toBe('cancelled');
  });

  it('moves a paid promotion to review at once', async () => {
    h.billing.checkout.mockResolvedValueOnce({
      transactionId: 'tx-1',
      status: 'succeeded',
      clientSecret: null,
    });
    await buy();
    expect(h.rows.get(CAMPAIGN)?.status).toBe('in_review');
  });

  it('cancels a promotion whose checkout was cancelled', async () => {
    h.billing.checkout.mockResolvedValueOnce({
      transactionId: 'tx-1',
      status: 'cancelled',
      clientSecret: null,
    });
    await buy();
    expect(h.rows.get(CAMPAIGN)?.status).toBe('cancelled');
  });
});

describe('PromotionService.purchaseAsOrganizer settles synchronously', () => {
  it('uses the event’s zone, and goes live straight away under auto review', async () => {
    const h = harness({ 'ads.review_mode': 'auto' });
    h.store.findPackage.mockResolvedValue({
      row: {
        id: PACKAGE,
        code: 'boost',
        kind: 'event_boost' as never,
        name: 'Boost',
        durationDays: 2,
        active: true,
      },
      prices: [{ country: null, currency: 'GBP', amountMinor: '900' }],
    });
    h.subjects.assertOrganizerOwned.mockResolvedValue({
      eventId: EVENT,
      timezone: 'Europe/Paris',
    });
    h.billing.checkout.mockResolvedValueOnce({
      transactionId: 'tx-1',
      status: 'succeeded',
      clientSecret: null,
    });
    await h.service.purchaseAsOrganizer({
      buyerId: BUYER,
      flags: {},
      country: null,
      request: {
        packageId: PACKAGE,
        eventId: EVENT,
        creative: { headline: 'Come', body: 'Please', imageMediaId: null, cta: 'view' },
      },
      idempotencyKey: 'org-key',
    });
    const row = h.rows.get(CAMPAIGN);
    expect(row).toMatchObject({
      status: 'active',
      reviewStatus: 'approved',
      timezone: 'Europe/Paris',
    });
    expect((row?.endsAt?.getTime() ?? 0) - (row?.startsAt?.getTime() ?? 0)).toBe(2 * 86_400_000);
    expect(h.billing.checkout).toHaveBeenCalledWith(
      expect.objectContaining({ idempotencyKey: 'org-key', region: null }),
    );
  });

  it('lists an organizer’s boosts', async () => {
    const h = harness();
    await h.service.boostsOf(BUYER);
    expect(h.store.campaignsOfOrganizer).toHaveBeenCalledWith(BUYER);
  });
});

describe('PromotionService.paymentSettled', () => {
  function seeded(status: AdCampaignStatus, config: Record<string, unknown> = {}) {
    const h = harness(config);
    h.rows.set(CAMPAIGN, {
      id: CAMPAIGN,
      status,
      durationDays: 7,
      paymentTransactionId: 'tx-1',
    } as AdCampaignRow);
    return h;
  }

  it('ignores a transaction that pays for no campaign', async () => {
    const h = harness();
    await h.service.paymentSettled('tx-x', 'succeeded');
    expect(h.announcer.changed).not.toHaveBeenCalled();
  });

  it('moves a paid campaign to review once and announces it', async () => {
    const h = seeded('awaiting_payment');
    await h.service.paymentSettled('tx-1', 'succeeded');
    await h.service.paymentSettled('tx-1', 'succeeded');
    expect(h.rows.get(CAMPAIGN)?.status).toBe('in_review');
    expect(h.announcer.changed).toHaveBeenCalledTimes(1);
    expect(h.announcer.changed).toHaveBeenCalledWith(expect.anything(), 'paid', {
      type: 'system',
      id: null,
    });
    expect(h.billing.refund).not.toHaveBeenCalled();
  });

  it('under auto review, skips going live when the re-read misses or there is no duration', async () => {
    const h = seeded('awaiting_payment', { 'ads.review_mode': 'auto' });
    h.store.lockCampaign.mockResolvedValueOnce(null);
    await h.service.paymentSettled('tx-1', 'succeeded');
    expect(h.rows.get(CAMPAIGN)?.status).toBe('in_review');

    const g = seeded('awaiting_payment', { 'ads.review_mode': 'auto' });
    Object.assign(g.rows.get(CAMPAIGN) ?? {}, { durationDays: null });
    await g.service.paymentSettled('tx-1', 'succeeded');
    expect(g.rows.get(CAMPAIGN)?.status).toBe('in_review');
    expect(g.store.lockCampaign).not.toHaveBeenCalled();
  });

  it('leaves a declined card waiting and cancels a cancelled intent', async () => {
    const h = seeded('awaiting_payment');
    await h.service.paymentSettled('tx-1', 'failed');
    expect(h.rows.get(CAMPAIGN)?.status).toBe('awaiting_payment');
    await h.service.paymentSettled('tx-1', 'cancelled');
    expect(h.rows.get(CAMPAIGN)?.status).toBe('cancelled');
    expect(h.announcer.changed).toHaveBeenCalledWith(expect.anything(), 'cancelled', {
      type: 'system',
      id: null,
    });
  });

  it('refunds money that arrives for a promotion already cancelled', async () => {
    const h = seeded('cancelled');
    await h.service.paymentSettled('tx-1', 'succeeded');
    expect(h.billing.refund).toHaveBeenCalledWith('tx-1', null);
  });

  it('keeps nothing and refunds nothing for a live one, or a failure of a cancelled one', async () => {
    const h = seeded('active');
    await h.service.paymentSettled('tx-1', 'succeeded');
    const g = seeded('cancelled');
    await g.service.paymentSettled('tx-1', 'failed');
    expect(h.billing.refund).not.toHaveBeenCalled();
    expect(g.billing.refund).not.toHaveBeenCalled();
  });

  it('swallows a refund already fully made and rethrows any other refund failure', async () => {
    const h = seeded('cancelled');
    h.billing.refund.mockRejectedValueOnce(Object.assign(new Error('x'), { reason: 'too_large' }));
    await expect(h.service.paymentSettled('tx-1', 'succeeded')).resolves.toBeUndefined();
    h.billing.refund.mockRejectedValueOnce(new Error('stripe down'));
    await expect(h.service.paymentSettled('tx-1', 'succeeded')).rejects.toThrow('stripe down');
  });
});
