/**
 * An organizer buying a boost of their own event (P87a · `EVT-10`; ADR-106).
 *
 * The refusals, in the order the service applies them — each one a decision
 * that is somebody's money or somebody's event, and each one asked *before* the
 * row is written, so a refusal costs nothing and leaves nothing behind.
 *
 * What is deliberately not here: the ranking half, which only a cluster can
 * prove and which `search-ranking.integration.test.ts` proves; and the payment
 * lifecycle, which is `PromotionService.paymentSettled`'s and unchanged.
 */

import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  PERSONAL_PROMOTION_KINDS,
  PROMOTION_RULES,
  type AdEventBoostPurchase,
} from '@jeiger/contracts';

import { PromotionService } from '../../../src/modules/ads/promotions/promotion.service.js';
import { SponsoredSubjects } from '../../../src/modules/ads/serving/sponsored-subjects.service.js';
import { campaignOwnerOf } from '../../../src/modules/ads/ads.views.js';
import { AdsRejectedError } from '../../../src/modules/ads/ads.errors.js';
import { AdSubjectsService } from '../../../src/modules/ads/campaigns/ad-subjects.service.js';
import type { AdCampaignRow } from '../../../src/modules/ads/entities/ads.entities.js';
import { FakeFlags, fakeConfig } from './support/ads-fakes.js';

const BUYER = '11111111-1111-4111-8111-111111111111';
const STRANGER = '11111111-1111-4111-8111-111111111112';
const EVENT = '22222222-2222-4222-8222-222222222222';
const PACKAGE = '33333333-3333-4333-8333-333333333333';
const CAMPAIGN = '44444444-4444-4444-8444-444444444444';

const PURCHASE: AdEventBoostPurchase = {
  packageId: PACKAGE,
  eventId: EVENT,
  creative: { headline: 'Come along', body: null, imageMediaId: null, cta: 'view' },
};

interface Harness {
  readonly service: PromotionService;
  readonly flags: FakeFlags;
  readonly store: {
    findPackage: ReturnType<typeof vi.fn>;
    liveBoostCount: ReturnType<typeof vi.fn>;
    insertCampaign: ReturnType<typeof vi.fn>;
    patchCampaign: ReturnType<typeof vi.fn>;
    transaction: ReturnType<typeof vi.fn>;
    campaignsOfOrganizer: ReturnType<typeof vi.fn>;
    lockCampaign: ReturnType<typeof vi.fn>;
    transition: ReturnType<typeof vi.fn>;
  };
  readonly subjects: {
    assertOrganizerOwned: ReturnType<typeof vi.fn>;
    liveSubjects: ReturnType<typeof vi.fn>;
  };
  readonly billing: { checkout: ReturnType<typeof vi.fn> };
}

function harness(over: { readonly config?: Record<string, unknown> } = {}): Harness {
  const flags = new FakeFlags();
  const store = {
    findPackage: vi.fn(async () => ({
      row: {
        id: PACKAGE,
        code: 'boost-7',
        kind: 'event_boost' as const,
        name: 'Seven-day boost',
        durationDays: 7,
        active: true,
      },
      prices: [{ country: null, currency: 'GBP', amountMinor: '2500' }],
    })),
    liveBoostCount: vi.fn(async () => 0),
    insertCampaign: vi.fn(async (_m: unknown, row: unknown) => ({
      ...(row as object),
      id: CAMPAIGN,
    })),
    patchCampaign: vi.fn(async () => undefined),
    transaction: vi.fn(async (work: (manager: unknown) => Promise<unknown>) => work({})),
    campaignsOfOrganizer: vi.fn(async () => [] as AdCampaignRow[]),
    lockCampaign: vi.fn(async () => ({ id: CAMPAIGN, status: 'awaiting_payment' })),
    transition: vi.fn(async () => undefined),
  };
  const subjects = {
    assertOrganizerOwned: vi.fn(async () => ({
      eventId: EVENT,
      organizerUserId: BUYER,
      timezone: 'Europe/London',
    })),
    liveSubjects: vi.fn(async () => new Set([`event:${EVENT}`])),
  };
  const billing = {
    checkout: vi.fn(async () => ({
      transactionId: 'tx-1',
      status: 'pending' as const,
      clientSecret: 'secret',
    })),
  };
  const announcer = { changed: vi.fn(async () => undefined) };
  const service = new PromotionService(
    store as never,
    subjects as never,
    announcer as never,
    fakeConfig(over.config ?? {}) as never,
    flags as never,
    billing as never,
  );
  return { service, flags, store, subjects, billing };
}

function buy(h: Harness, request: AdEventBoostPurchase = PURCHASE) {
  return h.service.purchaseAsOrganizer({
    buyerId: BUYER,
    flags: {},
    country: 'GB',
    request,
  });
}

async function refusal(work: Promise<unknown>): Promise<AdsRejectedError> {
  try {
    await work;
  } catch (error) {
    if (error instanceof AdsRejectedError) return error;
    throw error;
  }
  throw new Error('expected a refusal');
}

describe('PromotionService.purchaseAsOrganizer', () => {
  let h: Harness;
  beforeEach(() => {
    h = harness();
  });

  it('buys a boost, fixing the price at sale and taking the clock from the event', async () => {
    const result = await buy(h);

    expect(result).toMatchObject({ campaignId: CAMPAIGN, amountMinor: 2500, currency: 'GBP' });
    const written = h.store.insertCampaign.mock.calls[0]?.[1] as Record<string, unknown>;
    expect(written).toMatchObject({
      businessId: null,
      organizerUserId: BUYER,
      kind: 'event_boost',
      status: 'awaiting_payment',
      subjectType: 'event',
      subjectId: EVENT,
      priceMinor: '2500',
      durationDays: 7,
      // The buyer's country prices it; the event's zone is the campaign's day.
      region: 'GB',
      timezone: 'Europe/London',
    });
    // No advertiser row, no bid, no budget: the postpaid half is a business's.
    expect(written['bidModel']).toBeNull();
    expect(written['dailyBudgetMinor']).toBeNull();
    expect(h.billing.checkout).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'boost', businessId: null, payerUserId: BUYER }),
    );
  });

  /*
   * Feature map §11 asks for the Event Boost with "geo & interest targeting",
   * and the auction has carried the dimension since P79. The dials a package
   * has no use for stay empty rather than being invented.
   */
  it('carries geo and interest targeting and leaves the auction’s dials empty', async () => {
    await buy(h, {
      ...PURCHASE,
      targeting: { countries: ['GB'], interests: ['hiking'], locationIds: [], platforms: [] },
    });
    const written = h.store.insertCampaign.mock.calls[0]?.[1] as { targeting: unknown };
    expect(written.targeting).toEqual({
      countries: ['GB'],
      locationIds: [],
      keywords: [],
      categoryIds: [],
      interests: ['hiking'],
      platforms: [],
    });
  });

  /* ------------------------------------------------------------- refusals */

  it('refuses when either flag is off, and writes nothing', async () => {
    h.flags.off.add('event_boost');
    expect((await refusal(buy(h))).reason).toBe('boost_unavailable');

    h.flags.off.clear();
    h.flags.off.add('ads');
    expect((await refusal(buy(h))).reason).toBe('boost_unavailable');

    expect(h.store.insertCampaign).not.toHaveBeenCalled();
    expect(h.billing.checkout).not.toHaveBeenCalled();
  });

  /* A flag that cannot be read resolves off — the `FlagsService` rule. */
  it('refuses when a flag cannot be read', async () => {
    const broken = { isOn: async () => Promise.reject(new Error('redis is down')) };
    const service = new PromotionService(
      h.store as never,
      h.subjects as never,
      { changed: vi.fn() } as never,
      fakeConfig() as never,
      broken as never,
      h.billing as never,
    );
    const error = await refusal(
      service.purchaseAsOrganizer({ buyerId: BUYER, flags: {}, country: 'GB', request: PURCHASE }),
    );
    expect(error.reason).toBe('boost_unavailable');
  });

  it('refuses somebody else’s event', async () => {
    h.subjects.assertOrganizerOwned.mockRejectedValueOnce(
      new AdsRejectedError('subject_not_owned', 'not yours'),
    );
    expect((await refusal(buy(h))).reason).toBe('subject_not_owned');
    expect(h.store.insertCampaign).not.toHaveBeenCalled();
  });

  it('refuses an event that is not published or has already happened', async () => {
    h.subjects.liveSubjects.mockResolvedValueOnce(new Set<string>());
    expect((await refusal(buy(h))).reason).toBe('subject_not_live');
    expect(h.store.insertCampaign).not.toHaveBeenCalled();
  });

  it('refuses a package that is not sold where the buyer is', async () => {
    h.store.findPackage.mockResolvedValueOnce({
      row: {
        id: PACKAGE,
        code: 'x',
        kind: 'event_boost',
        name: 'n',
        durationDays: 7,
        active: true,
      },
      prices: [{ country: 'US', currency: 'USD', amountMinor: '2500' }],
    });
    expect((await refusal(buy(h))).reason).toBe('not_sold_here');
  });

  /*
   * A featured masonry placement promotes a product, and a product belongs to a
   * business — so a person offered that package is refused before any money
   * moves, rather than acquiring a campaign nothing will ever serve for them.
   */
  it('refuses a package a person may not buy', async () => {
    h.store.findPackage.mockResolvedValueOnce({
      row: {
        id: PACKAGE,
        code: 'x',
        kind: 'featured_masonry',
        name: 'n',
        durationDays: 7,
        active: true,
      },
      prices: [{ country: null, currency: 'GBP', amountMinor: '2500' }],
    });
    expect((await refusal(buy(h))).reason).toBe('placement_not_sold');
  });

  it('refuses a boost past the per-organizer cap', async () => {
    const capped = harness({ config: { 'ads.organizer_boosts_max': 2 } });
    capped.store.liveBoostCount.mockResolvedValueOnce(2);
    const error = await refusal(
      capped.service.purchaseAsOrganizer({
        buyerId: BUYER,
        flags: {},
        country: 'GB',
        request: PURCHASE,
      }),
    );
    expect(error.reason).toBe('too_many_boosts');
    expect(error.message).toContain('2');
    expect(capped.store.insertCampaign).not.toHaveBeenCalled();
  });

  /*
   * A creative's picture must be one the business or the promoted product owns
   * (`assertImage`), and an organizer has neither. Refusing says so; accepting
   * it and quietly dropping it would let somebody pay for a creative they
   * thought they had chosen.
   */
  it('refuses an image, because an organizer owns no gallery to take one from', async () => {
    const error = await refusal(
      buy(h, { ...PURCHASE, creative: { ...PURCHASE.creative, imageMediaId: STRANGER } }),
    );
    expect(error.reason).toBe('image_not_owned');
    expect(h.store.insertCampaign).not.toHaveBeenCalled();
  });

  /*
   * The row is written before the payment is started, so a payment can never
   * arrive for nothing — and a checkout that throws closes the row it made.
   */
  it('closes the campaign when the payment cannot be started', async () => {
    h.billing.checkout.mockRejectedValueOnce(new Error('stripe is down'));
    await expect(buy(h)).rejects.toThrow('stripe is down');
    expect(h.store.insertCampaign).toHaveBeenCalled();
    expect(h.store.transition).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ id: CAMPAIGN }),
      'cancelled',
      { type: 'system', id: null },
      expect.stringContaining('payment'),
    );
  });
});

describe('campaignOwnerOf', () => {
  it('reads either column, and answers null only for an erased organizer’s row', () => {
    expect(
      campaignOwnerOf({ organizationId: null, businessId: 'b1', organizerUserId: null }),
    ).toEqual({
      type: 'business',
      id: 'b1',
    });
    expect(
      campaignOwnerOf({ organizationId: null, businessId: null, organizerUserId: BUYER }),
    ).toEqual({
      type: 'organizer',
      id: BUYER,
    });
    // `ad_campaigns_owner_check` permits this only on a cancelled row, which is
    // what `AUTH-6` leaves behind: cancel the boost, then detach the person.
    expect(
      campaignOwnerOf({ organizationId: null, businessId: null, organizerUserId: null }),
    ).toBeNull();
  });
});

describe('SPONSORED_SUBJECTS', () => {
  it('answers the ids a promotion is running on', async () => {
    const store = { promotedSubjectIds: vi.fn(async () => [EVENT]) };
    const port = new SponsoredSubjects(store as never);
    await expect(port.promotedIds('event', [EVENT, STRANGER])).resolves.toEqual(new Set([EVENT]));
  });

  it('asks nothing for an empty page', async () => {
    const store = { promotedSubjectIds: vi.fn() };
    const port = new SponsoredSubjects(store as never);
    await expect(port.promotedIds('event', [])).resolves.toEqual(new Set());
    expect(store.promotedSubjectIds).not.toHaveBeenCalled();
  });

  /*
   * The whole reason this is a port that never throws: failing the document
   * build would take an event **out of search** because an advertisement could
   * not be checked, which is the wrong way round. Not featured is the ranking
   * the platform had before `EVT-10`.
   */
  it('answers "none featured" when it cannot read, rather than failing', async () => {
    const store = {
      promotedSubjectIds: vi.fn(async () => Promise.reject(new Error('postgres is down'))),
    };
    const port = new SponsoredSubjects(store as never);
    await expect(port.promotedIds('event', [EVENT])).resolves.toEqual(new Set());
  });
});

/*
 * `ad_campaigns_organizer_check` writes its vocabulary **literally** rather than
 * interpolating the catalogue, because a `${list(X)}` CHECK never widens on a
 * database created earlier (P75/P86a) — every test database is fresh, so only
 * staging would see the drift. A literal plus this test is what forces an
 * explicit migration when the catalogue changes.
 */
describe('the organizer CHECK matches the catalogue', () => {
  it('names exactly the one kind and subject a person may buy', () => {
    const migration = readFileSync(
      new URL('../../../src/migrations/1789007300000-OrganizerEventBoost.ts', import.meta.url),
      'utf8',
    );
    expect(PERSONAL_PROMOTION_KINDS).toEqual(['event_boost']);
    const [only] = PERSONAL_PROMOTION_KINDS;
    expect(PROMOTION_RULES[only!].subject).toBe('event');
    expect(migration).toContain(`kind = '${only!}' AND subject_type = 'event'`);
  });
});

describe('who may boost an event (AdSubjectsService.assertOrganizerOwned)', () => {
  function subjects(type: string, organizerUserId: string | null = BUYER): AdSubjectsService {
    const events = { factsFor: vi.fn(async () => ({ eventId: EVENT, type, organizerUserId })) };
    return new AdSubjectsService(
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      events as never,
    );
  }

  it('admits the organizer of an ordinary event and nobody else', async () => {
    await expect(subjects('standard').assertOrganizerOwned(BUYER, EVENT)).resolves.toMatchObject({
      eventId: EVENT,
    });
    await expect(subjects('standard').assertOrganizerOwned(STRANGER, EVENT)).rejects.toMatchObject({
      reason: 'subject_not_owned',
    });
  });

  it('refuses the staff member an official event names — its money is not theirs (P88f, q701)', async () => {
    await expect(subjects('community').assertOrganizerOwned(BUYER, EVENT)).rejects.toMatchObject({
      reason: 'subject_not_owned',
    });
  });
});
