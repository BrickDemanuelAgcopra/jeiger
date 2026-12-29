/**
 * The ads module's HTTP surface — public, business, organizer and admin — and
 * its background half: the processor, the scheduler, the statistics flush,
 * the data-rights contributor and the analytics source.
 *
 * Each controller method is called directly with its services faked: what is
 * asserted is the mapping (a refusal's status, the wire shape, the
 * idempotency key's prefix), not the services' own rules.
 */

import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

import { AdminAdsController } from '../../../src/modules/ads/admin-ads.controller.js';
import { AdsController } from '../../../src/modules/ads/ads.controller.js';
import {
  BusinessAdsController,
  parseOrRefuse,
} from '../../../src/modules/ads/business-ads.controller.js';
import { MeAdsController } from '../../../src/modules/ads/me-ads.controller.js';
import { AdsProcessor, AdsScheduler } from '../../../src/modules/ads/ads.jobs.js';
import {
  ADS_BILLING_JOB,
  ADS_FLUSH_JOB,
  adKeys,
  dirtyMember,
  parseDirtyMember,
} from '../../../src/modules/ads/ads.constants.js';
import { AdStatsService } from '../../../src/modules/ads/stats/ad-stats.service.js';
import { AdsDataRightsContributor } from '../../../src/modules/ads/ads-data-rights.contributor.js';
import { AdsAnalyticsSource } from '../../../src/modules/ads/analytics/ads-analytics.source.js';
import { toAdImage } from '../../../src/modules/ads/serving/ad-image.js';
import { AdsRejectedError } from '../../../src/modules/ads/ads.errors.js';
import type { AdCampaignRow } from '../../../src/modules/ads/entities/ads.entities.js';
import { ConfigValueUnavailableError } from '../../../src/modules/config/config-store.types.js';
import type { Principal } from '../../../src/modules/identity/identity.types.js';
import { FakeAdsRedis, fakeConfig } from './support/ads-fakes.js';

const BUSINESS = '11111111-1111-4111-8111-111111111111';

/** TASK-318 · the credit service both consoles' controllers ask. */
const CREDIT_ENTRY = {
  id: '77777777-7777-4777-8777-777777777777',
  kind: 'grant',
  amountMinor: 500,
  currency: 'GBP',
  source: 'goodwill',
  reason: 'A week of downtime',
  invoiceId: null,
  grantId: null,
  createdAt: '2026-12-28T00:00:00.000Z',
};
const CREDITS_VIEW = {
  balances: [{ currency: 'GBP', balanceMinor: 500 }],
  entries: [CREDIT_ENTRY],
};
/** TASK-320 · the report service the admin console's campaign page asks. */
const adminStats = { report: vi.fn(async () => ({ totals: {}, days: [] })) };
const credits = {
  view: vi.fn(async () => CREDITS_VIEW),
  grant: vi.fn(async () => CREDIT_ENTRY),
  void: vi.fn(async () => ({ ...CREDIT_ENTRY, kind: 'void' })),
};
const USER = '22222222-2222-4222-8222-222222222222';
const CAMPAIGN = '33333333-3333-4333-8333-333333333333';
const PACKAGE = '44444444-4444-4444-8444-444444444444';
const IMAGE = '55555555-5555-4555-8555-555555555555';
const EVENT = '66666666-6666-4666-8666-666666666666';
const NOW = new Date('2026-05-01T12:00:00Z');

const principal = { id: USER } as Principal;

function campaign(over: Partial<AdCampaignRow> = {}): AdCampaignRow {
  return {
    id: CAMPAIGN,
    businessId: BUSINESS,
    organizerUserId: null,
    organizationId: null,
    contractLineId: null,
    enterpriseProduct: null,
    audienceId: null,
    kind: 'auction',
    status: 'active',
    name: 'Spring',
    objective: 'traffic',
    subjectType: 'business',
    subjectId: BUSINESS,
    placements: ['search'],
    targeting: {
      countries: [],
      locationIds: [],
      keywords: [],
      categoryIds: [],
      interests: [],
      platforms: [],
    },
    bidModel: 'cpc',
    bidMinor: '50',
    dailyBudgetMinor: '1000',
    monthlyBudgetMinor: null,
    pacing: 'asap',
    impressionsPerDay: null,
    clicksPerDay: null,
    currency: 'GBP',
    timezone: 'UTC',
    region: 'GB',
    startsAt: NOW,
    endsAt: null,
    packageId: null,
    priceMinor: null,
    durationDays: null,
    paymentTransactionId: null,
    headline: 'H',
    body: null,
    imageMediaId: null,
    cta: 'view',
    reviewStatus: 'approved',
    reviewNote: null,
    reviewReason: null,
    quality: '1.000',
    statusNote: null,
    createdBy: USER,
    createdAt: NOW,
    updatedAt: NOW,
    ...over,
  };
}

const packageRow = {
  row: {
    id: PACKAGE,
    code: 'boost-7',
    kind: 'event_boost' as const,
    name: 'Boost',
    description: null,
    durationDays: 7,
    active: true,
  },
  prices: [
    { packageId: PACKAGE, country: null, currency: 'GBP', amountMinor: '900' },
    { packageId: PACKAGE, country: 'FR', currency: 'EUR', amountMinor: '1000' },
  ],
};

function media(id: string) {
  return {
    id,
    variants: { small: { url: `https://cdn.test/${id}`, width: 100, height: 50 } },
  } as never;
}

/* ------------------------------------------------------------------ public */

describe('AdsController', () => {
  let server: { unitsFor: ReturnType<typeof vi.fn> };
  let clicks: { click: ReturnType<typeof vi.fn> };
  let store: { listPackages: ReturnType<typeof vi.fn> };
  let locations: { ancestors: ReturnType<typeof vi.fn> };
  let mediaCards: { cardsFor: ReturnType<typeof vi.fn> };
  let controller: AdsController;

  beforeEach(() => {
    server = {
      unitsFor: vi.fn(async () => ({
        units: [
          {
            impressionId: 'imp-1',
            placement: 'search',
            campaignId: CAMPAIGN,
            owner: { type: 'business', id: BUSINESS },
            subject: { type: 'business', id: BUSINESS },
            headline: 'H',
            body: null,
            cta: 'view',
            imageMediaId: IMAGE,
            destination: '/b/x',
          },
          {
            impressionId: 'imp-2',
            placement: 'search',
            campaignId: CAMPAIGN,
            owner: { type: 'business', id: BUSINESS },
            subject: { type: 'business', id: BUSINESS },
            headline: 'H',
            body: null,
            cta: 'view',
            imageMediaId: null,
            destination: '/b/x',
          },
        ],
        adFree: false,
        upgradePrompt: null,
      })),
    };
    clicks = { click: vi.fn(async () => '/b/x') };
    store = { listPackages: vi.fn(async () => [packageRow]) };
    locations = { ancestors: vi.fn(async () => [{ id: 'city' }, { id: 'country' }]) };
    mediaCards = { cardsFor: vi.fn(async () => new Map([[IMAGE, media(IMAGE)]])) };
    controller = new AdsController(
      server as never,
      clicks as never,
      store as never,
      locations as never,
      mediaCards as never,
    );
  });

  it('serves labelled units with their images, passing every fact the page gave', async () => {
    const response = await controller.serve(
      {
        user: { id: USER } as never,
        geo: { country: 'GB' },
        ip: '203.0.113.1',
        headers: { 'user-agent': 'UA', 'x-jeiger-platform': 'ios' },
      },
      {
        placement: 'search',
        locationId: 'street',
        categoryId: 'cat',
        pageSubjectId: 'page',
        count: 2,
      } as never,
    );
    expect(response.units).toHaveLength(2);
    expect(response.units[0]).toMatchObject({ sponsored: true, image: { mediaId: IMAGE } });
    expect(response.units[1]?.image).toBeNull();
    const request = server.unitsFor.mock.calls[0]?.[0];
    expect(request).toMatchObject({
      placement: 'search',
      maxUnits: 2,
      facts: {
        country: 'GB',
        locationIds: ['street', 'city', 'country'],
        categoryIds: ['cat'],
        platform: 'ios',
      },
      client: { ip: '203.0.113.1', userAgent: 'UA' },
      excludeSubjectIds: ['page'],
    });
  });

  it('asks for no images when there are none, and keeps a location whose lineage fails', async () => {
    server.unitsFor.mockResolvedValue({ units: [], adFree: true, upgradePrompt: null });
    locations.ancestors.mockRejectedValue(new Error('geo down'));
    const response = await controller.serve({}, {
      placement: 'search',
      locationId: 'street',
      platform: 'web',
    } as never);
    expect(response).toEqual({ units: [], adFree: true, upgradePrompt: null });
    expect(mediaCards.cardsFor).not.toHaveBeenCalled();
    const request = server.unitsFor.mock.calls[0]?.[0];
    expect(request.facts).toMatchObject({ locationIds: ['street'], platform: 'web' });
    expect(request).not.toHaveProperty('excludeSubjectIds');

    await controller.serve({}, { placement: 'search' } as never);
    const bare = server.unitsFor.mock.calls[1]?.[0];
    expect(bare.facts).not.toHaveProperty('locationIds');
    expect(bare.facts).not.toHaveProperty('categoryIds');
  });

  it('reports a click and answers the destination', async () => {
    expect(
      await controller.click({ user: { id: USER } as never, headers: {} }, {
        impressionId: 'A'.repeat(22),
      } as never),
    ).toEqual({ destination: '/b/x' });
  });

  it('prices each package for the requested or edge country, and hides an unpriced one', async () => {
    const fr = await controller.packages({}, { country: 'FR' });
    expect(fr.items[0]?.prices).toEqual([{ country: 'FR', currency: 'EUR', amountMinor: 1000 }]);
    const gb = await controller.packages({ geo: { country: 'GB' } }, {});
    expect(gb.items[0]?.prices).toEqual([{ country: null, currency: 'GBP', amountMinor: 900 }]);
    store.listPackages.mockResolvedValue([{ ...packageRow, prices: [packageRow.prices[1]] }]);
    expect((await controller.packages({}, {})).items).toEqual([]);
  });
});

/* ---------------------------------------------------------------- business */

describe('BusinessAdsController', () => {
  let campaigns: Record<string, ReturnType<typeof vi.fn>>;
  let advertisers: Record<string, ReturnType<typeof vi.fn>>;
  let promotions: { purchase: ReturnType<typeof vi.fn> };
  let invoices: { payByHand: ReturnType<typeof vi.fn> };
  let stats: { report: ReturnType<typeof vi.fn> };
  let optimizer: { suggest: ReturnType<typeof vi.fn> };
  let subjects: { targetingOptions: ReturnType<typeof vi.fn> };
  const TARGETS = {
    categories: [{ id: BUSINESS, name: 'Pizza', own: true }],
    locations: [],
    interests: [{ key: 'hiking', label: 'Senderismo' }],
  };
  let controller: BusinessAdsController;
  const params = { businessId: BUSINESS, campaignId: CAMPAIGN };
  const write = {
    name: 'Spring',
    objective: 'traffic',
    subject: { type: 'business', id: BUSINESS },
    placements: ['search'],
    bidModel: 'cpc',
    bidMinor: 50,
    dailyBudgetMinor: 1000,
    creative: { headline: 'H', cta: 'view' },
  };

  beforeEach(() => {
    const row = campaign();
    campaigns = {
      list: vi.fn(async () => [row]),
      create: vi.fn(async () => row),
      get: vi.fn(async () => row),
      update: vi.fn(async () => row),
      submit: vi.fn(async () => row),
      pause: vi.fn(async () => row),
      resume: vi.fn(async () => row),
      cancel: vi.fn(async () => row),
    };
    advertisers = {
      view: vi.fn(async () => ({
        row: {
          businessId: BUSINESS,
          billingUserId: USER,
          status: 'active',
          createdAt: NOW,
          updatedAt: NOW,
        },
        hasPaymentMethod: true,
      })),
      setBillingMember: vi.fn(async () => undefined),
      invoices: vi.fn(async () => []),
    };
    promotions = { purchase: vi.fn(async () => ({ campaignId: CAMPAIGN })) };
    invoices = { payByHand: vi.fn(async () => ({ transactionId: 'tx' })) };
    stats = { report: vi.fn(async () => ({ totals: {} })) };
    optimizer = { suggest: vi.fn(async () => []) };
    subjects = { targetingOptions: vi.fn(async () => TARGETS) };
    controller = new BusinessAdsController(
      campaigns as never,
      advertisers as never,
      promotions as never,
      invoices as never,
      stats as never,
      optimizer as never,
      subjects as never,
      credits as never,
    );
  });

  it('answers what the business may aim at, in the language asked for (TASK-316)', async () => {
    expect(await controller.targetingOptions(BUSINESS, { locale: 'es' })).toEqual(TARGETS);
    expect(subjects.targetingOptions).toHaveBeenCalledWith(BUSINESS, 'es');
    await controller.targetingOptions(BUSINESS, {});
    expect(subjects.targetingOptions).toHaveBeenLastCalledWith(BUSINESS, undefined);
  });

  it('shows and sets the advertiser, and lists invoices', async () => {
    expect(await controller.advertiser(BUSINESS)).toMatchObject({ hasPaymentMethod: true });
    expect(await controller.becomeBillingMember(BUSINESS, principal)).toMatchObject({
      billingUserId: USER,
    });
    expect(await controller.listInvoices(BUSINESS)).toEqual({ items: [] });
  });

  it('maps a refused billing member to its status', async () => {
    advertisers['setBillingMember']?.mockRejectedValue(
      new AdsRejectedError('billing_member_not_allowed', 'no'),
    );
    await expect(controller.becomeBillingMember(BUSINESS, principal)).rejects.toMatchObject({
      status: 403,
    });
  });

  it('pays an invoice from the edge country', async () => {
    await controller.payInvoice(BUSINESS, 'inv', principal, { geo: { country: 'GB' } }, {
      paymentMethodId: 'pm',
    } as never);
    expect(invoices.payByHand).toHaveBeenCalledWith(BUSINESS, 'inv', USER, 'GB', 'pm');
    await controller.payInvoice(BUSINESS, 'inv', principal, {}, {} as never);
    expect(invoices.payByHand).toHaveBeenLastCalledWith(BUSINESS, 'inv', USER, null, undefined);
  });

  it('runs every campaign route and answers wire shapes', async () => {
    expect((await controller.list(BUSINESS)).items[0]?.id).toBe(CAMPAIGN);
    expect((await controller.create(BUSINESS, principal, write as never)).id).toBe(CAMPAIGN);
    expect((await controller.get(params as never)).id).toBe(CAMPAIGN);
    expect((await controller.update(params as never, principal, write as never)).id).toBe(CAMPAIGN);
    await controller.submit(params as never, principal);
    await controller.pause(params as never, principal);
    await controller.resume(params as never, principal);
    await controller.cancel(params as never, principal);
    await controller.report(params as never, { from: '2026-05-01', to: '2026-05-07' } as never);
    expect(stats.report).toHaveBeenCalledWith(expect.anything(), '2026-05-01', '2026-05-07');
    expect(await controller.suggestions(params as never)).toEqual({ items: [] });
    expect(optimizer.suggest).toHaveBeenCalled();
  });

  it('refuses an invalid body with the issues, before any service is asked', async () => {
    await expect(controller.create(BUSINESS, principal, {} as never)).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(campaigns['create']).not.toHaveBeenCalled();
  });

  it('maps a service refusal', async () => {
    campaigns['get']?.mockRejectedValue(new AdsRejectedError('not_found', 'gone'));
    await expect(controller.get(params as never)).rejects.toBeInstanceOf(NotFoundException);
    await expect(controller.suggestions(params as never)).rejects.toBeInstanceOf(NotFoundException);
  });

  it('buys a promotion keyed by the idempotency header, in either shape', async () => {
    const body = {
      packageId: PACKAGE,
      subject: { type: 'product', id: IMAGE },
      creative: { headline: 'H', cta: 'shop' },
    };
    await controller.buy(
      BUSINESS,
      principal,
      { headers: { 'idempotency-key': 'k1' } },
      body as never,
    );
    expect(promotions.purchase.mock.calls[0]?.[0].idempotencyKey).toBe('ad-promotion:k1');
    await controller.buy(
      BUSINESS,
      principal,
      { headers: { 'idempotency-key': ['k2', 'k3'] } },
      body as never,
    );
    expect(promotions.purchase.mock.calls[1]?.[0].idempotencyKey).toBe('ad-promotion:k2');
    await controller.buy(BUSINESS, principal, {}, body as never);
    expect(promotions.purchase.mock.calls[2]?.[0].idempotencyKey).toBeUndefined();
  });

  it('parseOrRefuse answers the data or a 400 naming each issue', () => {
    const schema = z.object({ a: z.string() }).strict();
    expect(parseOrRefuse(schema, { a: 'x' })).toEqual({ a: 'x' });
    try {
      parseOrRefuse(schema, { a: 1 });
      throw new Error('expected a refusal');
    } catch (error) {
      expect(error).toBeInstanceOf(BadRequestException);
      expect((error as BadRequestException).getResponse()).toMatchObject({
        issues: [{ path: 'a' }],
      });
    }
  });
});

/* --------------------------------------------------------------- organizer */

describe('MeAdsController', () => {
  let promotions: {
    purchaseAsOrganizer: ReturnType<typeof vi.fn>;
    boostsOf: ReturnType<typeof vi.fn>;
  };
  let campaigns: { cancelOwn: ReturnType<typeof vi.fn> };
  let controller: MeAdsController;
  const body = {
    packageId: PACKAGE,
    eventId: EVENT,
    creative: { headline: 'H', cta: 'view' },
  };

  beforeEach(() => {
    promotions = {
      purchaseAsOrganizer: vi.fn(async () => ({ campaignId: CAMPAIGN })),
      boostsOf: vi.fn(async () => [campaign({ businessId: null, organizerUserId: USER })]),
    };
    campaigns = { cancelOwn: vi.fn(async () => campaign()) };
    controller = new MeAdsController(promotions as never, campaigns as never);
  });

  it('buys a boost with the buyer’s country and key', async () => {
    await controller.buy(
      principal,
      { geo: { country: 'GB' }, headers: { 'idempotency-key': ['k'] } },
      body as never,
    );
    expect(promotions.purchaseAsOrganizer).toHaveBeenCalledWith(
      expect.objectContaining({ buyerId: USER, country: 'GB', idempotencyKey: 'ad-promotion:k' }),
    );
    await controller.buy(principal, {}, body as never);
    expect(promotions.purchaseAsOrganizer).toHaveBeenLastCalledWith(
      expect.objectContaining({ country: null, idempotencyKey: undefined }),
    );
  });

  it('maps a refused boost', async () => {
    promotions.purchaseAsOrganizer.mockRejectedValue(
      new AdsRejectedError('boost_unavailable', 'off'),
    );
    await expect(controller.buy(principal, {}, body as never)).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  it('lists and cancels', async () => {
    expect((await controller.list(principal)).items[0]?.owner).toEqual({
      type: 'organizer',
      id: USER,
    });
    expect((await controller.cancel(principal, CAMPAIGN)).id).toBe(CAMPAIGN);
  });
});

/* ------------------------------------------------------------------- admin */

describe('AdminAdsController', () => {
  let store: Record<string, ReturnType<typeof vi.fn>>;
  let campaigns: Record<string, ReturnType<typeof vi.fn>>;
  let candidates: { invalidate: ReturnType<typeof vi.fn> };
  let audit: { record: ReturnType<typeof vi.fn> };
  let controller: AdminAdsController;
  const packageWrite = {
    code: 'boost-7',
    kind: 'event_boost',
    name: 'Boost',
    durationDays: 7,
    prices: [{ country: null, currency: 'GBP', amountMinor: 900 }],
  };

  function build(config: { get: (key: string) => Promise<unknown> } = fakeConfig()) {
    controller = new AdminAdsController(
      store as never,
      campaigns as never,
      candidates as never,
      config as never,
      audit as never,
      credits as never,
      adminStats as never,
    );
  }

  beforeEach(() => {
    store = {
      paidInvoicesBetween: vi.fn(async () => []),
      listAdvertisers: vi.fn(async () => ({
        rows: [
          {
            businessId: BUSINESS,
            billingUserId: USER,
            status: 'past_due',
            createdAt: NOW,
            updatedAt: NOW,
          },
        ],
        total: 1,
      })),
      listCampaigns: vi.fn(async () => ({ rows: [campaign()], total: 1 })),
      findCampaign: vi.fn(async () => campaign()),
      listPackages: vi.fn(async () => [packageRow]),
      transaction: vi.fn(async (work: (manager: unknown) => Promise<unknown>) => work({})),
      findPackage: vi.fn(async () => packageRow),
      savePackage: vi.fn(async () => PACKAGE),
    };
    campaigns = {
      transitions: vi.fn(async () => [
        {
          fromStatus: 'in_review',
          toStatus: 'active',
          actorType: 'admin',
          actorId: USER,
          note: null,
          at: NOW,
        },
      ]),
      review: vi.fn(async () => campaign()),
      suspend: vi.fn(async () => campaign({ status: 'suspended' })),
      reinstate: vi.fn(async () => campaign()),
      setQuality: vi.fn(async () => campaign({ quality: '0.500' })),
    };
    candidates = { invalidate: vi.fn() };
    audit = { record: vi.fn(async () => undefined) };
    build();
  });

  it('reports revenue for the window', async () => {
    const report = await controller.revenueSplit({
      from: '2026-05-01T00:00:00.000Z',
      to: '2026-06-01T00:00:00.000Z',
    } as never);
    expect(report).toMatchObject({ from: '2026-05-01T00:00:00.000Z', currencies: [] });
  });

  it('lists advertisers and campaigns with default paging', async () => {
    expect((await controller.advertisers({} as never)).items[0]).toMatchObject({
      hasPaymentMethod: false,
      status: 'past_due',
    });
    expect(store['listAdvertisers']).toHaveBeenCalledWith({
      status: undefined,
      limit: 50,
      offset: 0,
    });
    await controller.advertisers({ status: 'active', limit: 5, offset: 5 } as never);
    expect((await controller.list({} as never)).total).toBe(1);
    await controller.list({ status: 'in_review', limit: 1, offset: 2 } as never);
    expect(store['listCampaigns']).toHaveBeenLastCalledWith(
      expect.objectContaining({ status: 'in_review', limit: 1, offset: 2 }),
    );
  });

  it('shows one campaign with its transitions, or 404', async () => {
    const detail = await controller.get(CAMPAIGN);
    expect(detail.transitions).toEqual([
      {
        from: 'in_review',
        to: 'active',
        actorType: 'admin',
        actorId: USER,
        note: null,
        at: NOW.toISOString(),
      },
    ]);
    store['findCampaign']?.mockResolvedValue(null);
    await expect(controller.get(CAMPAIGN)).rejects.toBeInstanceOf(NotFoundException);
  });

  it('decides and drops the candidate cache after each decision', async () => {
    await controller.review(CAMPAIGN, principal, { approve: false, note: 'no' } as never);
    expect(campaigns['review']).toHaveBeenCalledWith(
      CAMPAIGN,
      USER,
      false,
      'no',
      expect.any(Date),
      null,
    );
    // TASK-319 · a rejection carries the rule it names; an approval never does.
    await controller.review(CAMPAIGN, principal, {
      approve: false,
      note: 'no',
      reason: 'trademark',
    } as never);
    expect(campaigns['review']).toHaveBeenLastCalledWith(
      CAMPAIGN,
      USER,
      false,
      'no',
      expect.any(Date),
      'trademark',
    );
    await controller.review(CAMPAIGN, principal, { approve: true, reason: 'trademark' } as never);
    expect(campaigns['review']).toHaveBeenLastCalledWith(
      CAMPAIGN,
      USER,
      true,
      null,
      expect.any(Date),
      null,
    );
    await controller.suspend(CAMPAIGN, principal, { note: 'fraud' } as never);
    await controller.reinstate(CAMPAIGN, principal, { note: 'ok' } as never);
    expect(
      (await controller.quality(CAMPAIGN, principal, { quality: 0.5 } as never)).creative.quality,
    ).toBe(0.5);
    expect(candidates.invalidate).toHaveBeenCalledTimes(6);
  });

  it('maps a refused decision and does not drop the cache', async () => {
    campaigns['review']?.mockRejectedValue(new AdsRejectedError('invalid_transition', 'no'));
    await expect(
      controller.review(CAMPAIGN, principal, { approve: true } as never),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(candidates.invalidate).not.toHaveBeenCalled();
  });

  it('lists packages with every price', async () => {
    expect((await controller.packages()).items[0]?.prices).toHaveLength(2);
  });

  it('creates a package and audits it', async () => {
    const saved = await controller.createPackage(principal, packageWrite as never);
    expect(saved.id).toBe(PACKAGE);
    expect(audit.record.mock.calls[0]?.[0]).toMatchObject({
      action: 'ads.package.create',
      before: undefined,
    });
  });

  it('updates a package with the before image, or 404s an unknown one', async () => {
    await controller.updatePackage(PACKAGE, principal, packageWrite as never);
    expect(audit.record.mock.calls[0]?.[0]).toMatchObject({
      action: 'ads.package.update',
      before: { id: PACKAGE },
    });
    store['findPackage']?.mockResolvedValueOnce(null);
    await expect(
      controller.updatePackage(PACKAGE, principal, packageWrite as never),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('answers a taken code as a conflict and rethrows any other save failure', async () => {
    store['savePackage']?.mockRejectedValueOnce(Object.assign(new Error('dup'), { code: '23505' }));
    const conflict = controller.createPackage(principal, packageWrite as never);
    await expect(conflict).rejects.toBeInstanceOf(ConflictException);
    store['savePackage']?.mockRejectedValueOnce(new Error('db down'));
    await expect(controller.createPackage(principal, packageWrite as never)).rejects.toThrow(
      'db down',
    );
  });

  it('404s a package that vanished after saving', async () => {
    store['findPackage']?.mockResolvedValueOnce(null);
    await expect(controller.createPackage(principal, packageWrite as never)).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  it('refuses an invalid package body', async () => {
    await expect(
      controller.createPackage(principal, { code: 'X' } as never),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('explains every rule, marking an unset one, and rethrows a real failure', async () => {
    build({
      get: async (key: string) => {
        if (key === 'ads.weights') throw new ConfigValueUnavailableError(key);
        return 1;
      },
    });
    const { keys } = await controller.rules();
    expect(keys.find((entry) => entry.key === 'ads.weights')).toEqual({
      key: 'ads.weights',
      value: null,
      unset: true,
    });
    expect(keys.find((entry) => entry.key === 'ads.organizer_boosts_max')?.unset).toBe(false);
    build({ get: async () => Promise.reject(new Error('db down')) });
    await expect(controller.rules()).rejects.toThrow('db down');
  });
});

/* ---------------------------------------------------------------- jobs */

class FakeQueues {
  readonly added: { name: string; options: unknown }[] = [];
  readonly schedulers: { id: string; repeat: unknown; template: unknown }[] = [];
  failing = false;

  async add(_queue: string, name: string, _data: unknown, options: unknown): Promise<unknown> {
    this.added.push({ name, options });
    return {};
  }

  queueFor() {
    if (this.failing) throw new Error('redis is down');
    return {
      upsertJobScheduler: async (id: string, repeat: unknown, template: unknown) => {
        this.schedulers.push({ id, repeat, template });
        return {};
      },
    };
  }

  async deadLetter(): Promise<void> {}
}

function job(name: string): never {
  return { name, data: undefined, attemptsMade: 0, opts: { attempts: 1 } } as never;
}

describe('AdsProcessor and AdsScheduler', () => {
  it('flushes, completes and asks for another flush while there is more', async () => {
    const queues = new FakeQueues();
    const stats = { flush: vi.fn(async () => ({ flushed: 3, more: true })) };
    const campaigns = { completeDue: vi.fn(async () => 2) };
    // P106e · the flush also sweeps syndication; its failure never fails the flush.
    const syndication = {
      sweep: vi.fn(async () => ({ synced: 1, withdrawn: 1, failed: 0 })),
      ingest: vi.fn(),
    };
    const processor = new AdsProcessor(
      queues as never,
      stats as never,
      campaigns as never,
      {} as never,
      { endPastTerm: vi.fn(async () => 0) } as never,
      { run: vi.fn(async () => ({ contracts: 0, invoices: 0, charged: 0, failed: 0 })) } as never,
      {} as never,
      syndication as never,
    );
    expect(await processor.process(job(ADS_FLUSH_JOB))).toEqual({ job: ADS_FLUSH_JOB, count: 7 });
    expect(queues.added).toHaveLength(1);
    stats.flush.mockResolvedValueOnce({ flushed: 0, more: false });
    syndication.sweep.mockRejectedValueOnce(new Error('database down'));
    expect(await processor.process(job(ADS_FLUSH_JOB))).toEqual({ job: ADS_FLUSH_JOB, count: 2 });
    expect(queues.added).toHaveLength(1);
    expect(syndication.sweep).toHaveBeenCalledTimes(2);
  });

  it('drains the dirty set before billing', async () => {
    const stats = {
      flush: vi
        .fn()
        .mockResolvedValueOnce({ flushed: 1, more: true })
        .mockResolvedValueOnce({ flushed: 0, more: false }),
    };
    const invoices = {
      run: vi.fn(async () => ({ advertisers: 1, invoices: 4, failed: 0 })),
      // TASK-318 · the declined cards whose retry is due are charged first.
      retryDue: vi.fn(async () => ({ retried: 2, failed: 1 })),
    };
    const calls = { releaseEnded: vi.fn(async () => 1) };
    // P106e · yesterday's syndicated delivery is ingested before the invoices (TASK-106k: they
    // bill it); its failure is logged and never stops the money.
    const syndication = { ingest: vi.fn(async () => Promise.reject(new Error('network down'))) };
    const processor = new AdsProcessor(
      new FakeQueues() as never,
      stats as never,
      {} as never,
      invoices as never,
      { endPastTerm: vi.fn(async () => 0) } as never,
      { run: vi.fn(async () => ({ contracts: 0, invoices: 0, charged: 0, failed: 0 })) } as never,
      calls as never,
      syndication as never,
    );
    expect(await processor.process(job(ADS_BILLING_JOB))).toEqual({
      job: ADS_BILLING_JOB,
      count: 6,
    });
    expect(invoices.retryDue.mock.invocationCallOrder[0]).toBeLessThan(
      invoices.run.mock.invocationCallOrder[0] ?? 0,
    );
    expect(stats.flush).toHaveBeenCalledTimes(2);
    expect(syndication.ingest).toHaveBeenCalledTimes(1);
    expect(syndication.ingest.mock.invocationCallOrder[0]).toBeLessThan(
      invoices.run.mock.invocationCallOrder[0] ?? 0,
    );
    // P101d · the daily run releases the tracking numbers of ended campaigns.
    expect(calls.releaseEnded).toHaveBeenCalledOnce();
  });

  it('fails a job name it does not know', async () => {
    const processor = new AdsProcessor(
      new FakeQueues() as never,
      {} as never,
      {} as never,
      {} as never,
      { endPastTerm: vi.fn(async () => 0) } as never,
      { run: vi.fn(async () => ({ contracts: 0, invoices: 0, charged: 0, failed: 0 })) } as never,
      {} as never,
      {} as never,
    );
    await expect(processor.process(job('nope'))).rejects.toThrow('unknown job name');
  });

  it('schedules both crons in UTC, and survives a Redis outage at boot', async () => {
    const queues = new FakeQueues();
    const scheduler = new AdsScheduler(
      queues as never,
      fakeConfig({ 'ads.flush_cron': '*/5 * * * *', 'ads.billing_cron': '0 3 * * *' }) as never,
    );
    await scheduler.onApplicationBootstrap();
    expect(queues.schedulers.map((s) => s.repeat)).toEqual([
      { pattern: '*/5 * * * *', tz: 'UTC' },
      { pattern: '0 3 * * *', tz: 'UTC' },
    ]);
    queues.failing = true;
    await expect(scheduler.onApplicationBootstrap()).resolves.toBeUndefined();
    const broken = new AdsScheduler(
      queues as never,
      {
        get: async () => Promise.reject('not an error'),
      } as never,
    );
    await expect(broken.onApplicationBootstrap()).resolves.toBeUndefined();
  });
});

/* ------------------------------------------------------------------- stats */

describe('AdStatsService', () => {
  it('copies each dirty counter set into a row and reports whether more remain', async () => {
    const redis = new FakeAdsRedis();
    const member = dirtyMember(CAMPAIGN, '2026-05-01', 'search');
    await redis.sadd(adKeys.dirty(), member, 'broken');
    await redis.set(adKeys.stat('imp', CAMPAIGN, '2026-05-01', 'search'), '10', 'EX', 60);
    await redis.set(adKeys.stat('spend', CAMPAIGN, '2026-05-01', 'search'), 'junk', 'EX', 60);
    const store = { upsertStats: vi.fn(async () => undefined) };
    const service = new AdStatsService(store as never, { client: redis } as never);

    expect(await service.flush(2)).toEqual({ flushed: 1, more: true });
    expect(store.upsertStats).toHaveBeenCalledWith([
      {
        campaignId: CAMPAIGN,
        day: '2026-05-01',
        placement: 'search',
        impressions: 10,
        clicks: 0,
        invalidClicks: 0,
        spendMillis: 0,
        leads: 0,
        conversions: 0,
      },
    ]);
    expect(await service.flush(2)).toEqual({ flushed: 0, more: false });
  });

  it('puts the groups back when the write fails', async () => {
    const redis = new FakeAdsRedis();
    const member = dirtyMember(CAMPAIGN, '2026-05-01', 'search');
    await redis.sadd(adKeys.dirty(), member);
    const service = new AdStatsService(
      { upsertStats: vi.fn(async () => Promise.reject(new Error('db'))) } as never,
      { client: redis } as never,
    );
    await expect(service.flush()).rejects.toThrow('db');
    expect(redis.sets.get(adKeys.dirty())?.has(member)).toBe(true);
  });

  it('reports days and totals, rounding spend once over the total', async () => {
    const store = {
      statsBetween: vi.fn(async () => [
        {
          day: '2026-05-01',
          placement: 'search',
          impressions: '10',
          clicks: '2',
          invalidClicks: '1',
          spendMillis: '1500',
          leads: '1',
          conversions: '0',
        },
        {
          day: '2026-05-02',
          placement: 'search',
          impressions: '5',
          clicks: '1',
          invalidClicks: '0',
          spendMillis: '1500',
          leads: '0',
          conversions: '1',
        },
      ]),
    };
    const service = new AdStatsService(store as never, {} as never);
    const report = await service.report(campaign(), '2026-05-01', '2026-05-02');
    expect(report.days.map((day) => day.spendMinor)).toEqual([1, 1]);
    expect(report.totals).toEqual({
      impressions: 15,
      clicks: 3,
      invalidClicks: 1,
      spendMinor: 3,
      leads: 1,
      conversions: 1,
    });
  });

  it('parses a dirty member and refuses a malformed one', () => {
    expect(parseDirtyMember(dirtyMember('c', 'd', 'search'))).toEqual({
      campaignId: 'c',
      day: 'd',
      placement: 'search',
    });
    expect(parseDirtyMember('only|two')).toBeNull();
  });
});

/* ------------------------------------------------ data rights and analytics */

describe('AdsDataRightsContributor', () => {
  it('registers erase and export, detaching billing and cancelling boosts', async () => {
    let registered:
      | {
          erase: (userId: string) => Promise<unknown>;
          exportFor: (userId: string) => Promise<unknown>;
        }
      | undefined;
    const registry = { register: vi.fn((entry: typeof registered) => (registered = entry)) };
    const store = {
      detachBillingUser: vi.fn(async () => 2),
      cancelAndDetachOrganizer: vi.fn(async () => ({ cancelled: 1, detached: 3 })),
      advertisersBilledBy: vi.fn(async () => [
        { businessId: BUSINESS, status: 'active', createdAt: NOW },
      ]),
      campaignsOfOrganizer: vi.fn(async () => [
        campaign({ subjectId: EVENT, endsAt: NOW }),
        campaign({ subjectId: EVENT, startsAt: null }),
      ]),
    };
    new AdsDataRightsContributor(
      registry as never,
      store as never,
      {
        transaction: async <T>(work: (manager: never) => Promise<T>) => work({} as never),
        forgetAccount: vi.fn(async () => 1),
        contractsAcceptedBy: vi.fn(async () => []),
      } as never,
    ).onModuleInit();
    expect(await registered?.erase(USER)).toEqual({
      removed: {},
      retained: { advertisers_billed: 2, event_boosts_cancelled: 3, ad_contracts_named: 1 },
    });
    const exported = (await registered?.exportFor(USER)) as {
      advertising: unknown[];
      eventBoosts: { startsAt: string | null; endsAt: string | null }[];
    };
    expect(exported.advertising).toEqual([
      { businessId: BUSINESS, role: 'billing member', status: 'active', since: NOW.toISOString() },
    ]);
    expect(exported.eventBoosts[0]).toMatchObject({ endsAt: NOW.toISOString() });
    expect(exported.eventBoosts[1]).toMatchObject({ startsAt: null, endsAt: null });
    expect(store.campaignsOfOrganizer).toHaveBeenCalledWith(USER, 500);
  });
});

describe('AdsAnalyticsSource', () => {
  it('registers itself and turns a day’s rows into counts and spend', async () => {
    let factsFor: ((from: Date) => Promise<unknown>) | undefined;
    const registry = {
      register: vi.fn((entry: { factsFor: (from: Date) => Promise<unknown> }) => {
        factsFor = entry.factsFor;
      }),
    };
    const dataSource = {
      query: vi.fn(async (_sql: string, _parameters: unknown[]) => [
        {
          business_id: BUSINESS,
          placement: 'search',
          currency: 'GBP',
          impressions: '10',
          clicks: '2',
          invalid_clicks: '0',
          leads: '1',
          conversions: '0',
          spend_minor: '5',
        },
      ]),
    };
    const source = new AdsAnalyticsSource(registry as never, dataSource as never);
    source.onModuleInit();
    const facts = (await factsFor?.(NOW)) as { metric: string }[];
    expect(dataSource.query.mock.calls[0]?.[1]).toEqual(['2026-05-01']);
    // A zero count is no fact, so the two zero columns contribute nothing.
    expect(new Set(facts.map((fact) => fact.metric))).toEqual(
      new Set(['ads.impressions', 'ads.clicks', 'ads.leads', 'ads.spend']),
    );
  });
});

describe('toAdImage', () => {
  it('draws nothing for a missing or variant-less picture', () => {
    expect(toAdImage(undefined)).toBeNull();
    expect(toAdImage({ id: IMAGE, variants: {} } as never)).toBeNull();
    expect(toAdImage(media(IMAGE))).toMatchObject({ mediaId: IMAGE, aspect: 0.5 });
  });

  it('draws no picture marked sensitive, even one with a public URL (TASK-117m, q633)', () => {
    expect(toAdImage({ ...(media(IMAGE) as object), sensitive: true } as never)).toBeNull();
  });
});

describe('ad credits on both consoles (TASK-318)', () => {
  const CREDIT = '77777777-7777-4777-8777-777777777777';
  const admin = new AdminAdsController(
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    credits as never,
    adminStats as never,
  );
  const business = new BusinessAdsController(
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    credits as never,
  );

  beforeEach(() => {
    for (const stub of Object.values(credits)) stub.mockClear();
  });

  it('shows a business and an administrator the same ledger', async () => {
    expect(await business.creditsOf(BUSINESS)).toEqual(CREDITS_VIEW);
    expect(await admin.creditsOf(BUSINESS)).toEqual(CREDITS_VIEW);
    expect(credits.view).toHaveBeenCalledWith(BUSINESS);
  });

  it('grants as the administrator who pressed, with the reason', async () => {
    const body = {
      amountMinor: 500,
      currency: 'GBP',
      source: 'goodwill',
      reason: 'A week of downtime',
    };
    expect(await admin.grantCredit(BUSINESS, principal, body as never)).toEqual(CREDIT_ENTRY);
    expect(credits.grant).toHaveBeenCalledWith(BUSINESS, body, USER);
  });

  it('refuses a grant that is not a positive amount of a currency, before asking anything', async () => {
    for (const bad of [
      { amountMinor: 0, currency: 'GBP', source: 'goodwill', reason: 'nothing' },
      { amountMinor: 500, currency: 'pounds', source: 'goodwill', reason: 'no currency' },
      { amountMinor: 500, currency: 'GBP', source: 'goodwill', reason: 'x' },
    ]) {
      // oxlint-disable-next-line no-await-in-loop -- three bodies, in order.
      await expect(admin.grantCredit(BUSINESS, principal, bad as never)).rejects.toMatchObject({
        status: 400,
      });
    }
    expect(credits.grant).not.toHaveBeenCalled();
  });

  it('voids by the credit’s id and maps a refusal', async () => {
    await admin.voidCredit(CREDIT, principal, { reason: 'Granted twice' });
    expect(credits.void).toHaveBeenCalledWith(CREDIT, 'Granted twice', USER);
    credits.void.mockRejectedValueOnce(
      new AdsRejectedError('invalid_transition', 'This credit cannot be voided.', {
        refusal: 'nothing_left',
      }),
    );
    await expect(admin.voidCredit(CREDIT, principal, { reason: 'Again' })).rejects.toMatchObject({
      status: 409,
    });
  });
});

describe('the admin console’s reads and its cancel (TASK-320)', () => {
  const store = {
    listInvoices: vi.fn(async () => ({
      rows: [
        {
          id: '88888888-8888-4888-8888-888888888888',
          businessId: BUSINESS,
          periodStart: '2026-12-01',
          periodEnd: '2026-12-01',
          amountMinor: '1034',
          emailMinor: '0',
          syndicatedMinor: '0',
          currency: 'GBP',
          status: 'paid',
          transactionId: null,
          attempts: 1,
          createdAt: new Date('2026-12-02T00:00:00Z'),
        },
      ],
      total: 1,
    })),
    findCampaign: vi.fn(async (id: string) => (id === CAMPAIGN ? { id: CAMPAIGN } : null)),
  };
  const campaigns = {
    cancelByAdmin: vi.fn(async () => {
      throw new AdsRejectedError('invalid_transition', 'A paid promotion is not cancelled here.');
    }),
  };
  const candidates = { invalidate: vi.fn() };
  const admin = new AdminAdsController(
    store as never,
    campaigns as never,
    candidates as never,
    {} as never,
    {} as never,
    credits as never,
    adminStats as never,
  );

  it('lists businesses’ invoices with the page’s defaults and its filters', async () => {
    const page = await admin.invoices({ businessId: BUSINESS, status: 'paid' } as never);
    expect(page).toMatchObject({ total: 1, items: [{ amountMinor: 1034, status: 'paid' }] });
    expect(store.listInvoices).toHaveBeenCalledWith({
      businessId: BUSINESS,
      status: 'paid',
      limit: 50,
      offset: 0,
    });
  });

  it('reads any campaign’s report, and a campaign that is not there is a 404', async () => {
    await admin.report(CAMPAIGN, { from: '2026-12-01', to: '2026-12-07' });
    expect(adminStats.report).toHaveBeenCalledWith({ id: CAMPAIGN }, '2026-12-01', '2026-12-07');
    await expect(
      admin.report('99999999-9999-4999-8999-999999999999', {
        from: '2026-12-01',
        to: '2026-12-07',
      }),
    ).rejects.toMatchObject({ status: 404 });
  });

  it('maps the service’s refusal to cancel a promotion, and drops no cache for it', async () => {
    await expect(admin.cancel(CAMPAIGN, principal, { note: 'Fraud' })).rejects.toMatchObject({
      status: 409,
    });
    expect(candidates.invalidate).not.toHaveBeenCalled();
  });
});
