/**
 * The auction's cached campaign state (`AdCandidateCache`) and what the ads
 * module tells the rest of JEIGER (`AdsAnnouncer`).
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

import { AdCandidateCache } from '../../../src/modules/ads/serving/ad-candidate.cache.js';
import { AdsAnnouncer, formatMinor } from '../../../src/modules/ads/ads.announcer.js';
import type {
  AdCampaignRow,
  AdInvoiceRow,
} from '../../../src/modules/ads/entities/ads.entities.js';
import { fakeConfig } from './support/ads-fakes.js';

const BUSINESS = '11111111-1111-4111-8111-111111111111';
const ORGANIZER = '22222222-2222-4222-8222-222222222222';
const SUBJECT = '33333333-3333-4333-8333-333333333333';
const NOW = new Date('2026-05-01T12:00:00Z');

function row(id: string, over: Partial<AdCampaignRow> = {}): AdCampaignRow {
  return {
    id,
    businessId: BUSINESS,
    organizerUserId: null,
    organizationId: null,
    contractLineId: null,
    enterpriseProduct: null,
    audienceId: null,
    kind: 'auction',
    status: 'active',
    name: id,
    objective: 'traffic',
    subjectType: 'business',
    subjectId: SUBJECT,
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
    bidMinor: '100',
    dailyBudgetMinor: '1000',
    monthlyBudgetMinor: null,
    pacing: 'asap',
    impressionsPerDay: null,
    clicksPerDay: null,
    currency: 'GBP',
    timezone: 'UTC',
    region: 'GB',
    startsAt: null,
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
    quality: '0.800',
    statusNote: null,
    createdBy: ORGANIZER,
    createdAt: NOW,
    updatedAt: NOW,
    ...over,
  };
}

describe('AdCandidateCache', () => {
  let rows: AdCampaignRow[];
  let store: {
    servingCampaigns: ReturnType<typeof vi.fn>;
    advertisersOfStatus: ReturnType<typeof vi.fn>;
    performanceSince: ReturnType<typeof vi.fn>;
  };
  let subjects: { liveSubjects: ReturnType<typeof vi.fn> };
  let pricing: { boundsFor: ReturnType<typeof vi.fn> };
  let cache: AdCandidateCache;

  beforeEach(() => {
    rows = [];
    store = {
      servingCampaigns: vi.fn(async () => rows),
      advertisersOfStatus: vi.fn(async () => new Map([[BUSINESS, { status: 'active' }]])),
      performanceSince: vi.fn(async () => new Map([['a', { impressions: 50, clicks: 2 }]])),
    };
    subjects = { liveSubjects: vi.fn(async () => new Set([`business:${SUBJECT}`])) };
    pricing = { boundsFor: vi.fn(async () => ({ floorMinor: 10, ceilingMinor: 60 })) };
    cache = new AdCandidateCache(
      store as never,
      subjects as never,
      pricing as never,
      fakeConfig({ 'ads.cache_seconds': 30 }) as never,
    );
  });

  it('builds an auction candidate with the ceiling applied and its performance', async () => {
    rows = [row('a', { monthlyBudgetMinor: '9000' })];
    const [candidate] = await cache.candidates(NOW);
    expect(candidate).toMatchObject({
      campaignId: 'a',
      owner: { type: 'business', id: BUSINESS },
      quality: 0.8,
      auction: {
        bidModel: 'cpc',
        priceMinor: 60,
        dailyBudgetMinor: 1000,
        monthlyBudgetMinor: 9000,
        performance: { impressions: 50, clicks: 2 },
      },
    });
  });

  it('serves a promotion with no auction terms, owned by an organizer', async () => {
    rows = [row('p', { kind: 'event_boost', businessId: null, organizerUserId: ORGANIZER })];
    const [candidate] = await cache.candidates(NOW);
    expect(candidate).toMatchObject({ auction: null, owner: { type: 'organizer' } });
    expect(store.advertisersOfStatus).toHaveBeenCalledWith([]);
  });

  it('leaves out every campaign that must not serve', async () => {
    rows = [
      row('dead-subject', { subjectId: BUSINESS }),
      row('bad-targeting', { targeting: { countries: 'GB' } as never }),
      row('no-owner', { kind: 'event_boost', businessId: null }),
      row('auction-no-business', { businessId: null, organizerUserId: ORGANIZER }),
      row('past-due', { businessId: ORGANIZER }),
      row('no-bid', { bidModel: null }),
      row('no-budget', { dailyBudgetMinor: null }),
      row('below-floor', { bidMinor: '5', region: null }),
    ];
    store.advertisersOfStatus.mockResolvedValue(
      new Map([
        [BUSINESS, { status: 'active' }],
        [ORGANIZER, { status: 'past_due' }],
      ]),
    );
    expect(await cache.candidates(NOW)).toEqual([]);
  });

  it('does not serve a bid whose bounds cannot be read, and defaults missing performance', async () => {
    rows = [row('x', { currency: 'EUR' }), row('y')];
    pricing.boundsFor.mockImplementation(async (_m: string, _r: string, currency: string) => {
      if (currency === 'EUR') throw new Error('mismatch');
      return { floorMinor: null, ceilingMinor: null };
    });
    const candidates = await cache.candidates(NOW);
    expect(candidates.map((c) => c.campaignId)).toEqual(['y']);
    expect(candidates[0]?.auction).toMatchObject({
      priceMinor: 100,
      performance: { impressions: 0, clicks: 0 },
    });
    pricing.boundsFor.mockResolvedValue(null);
    cache.invalidate();
    expect(await cache.candidates(NOW)).toEqual([]);
  });

  it('asks the bounds once per model, region and currency within a build', async () => {
    rows = [row('a'), row('b')];
    await cache.candidates(NOW);
    expect(pricing.boundsFor).toHaveBeenCalledTimes(1);
  });

  it('caches for its lifetime, shares a build, and rebuilds when invalidated or expired', async () => {
    rows = [row('a')];
    const [first, second] = await Promise.all([cache.candidates(NOW), cache.candidates(NOW)]);
    expect(first).toBe(second);
    await cache.candidates(new Date(NOW.getTime() + 10_000));
    expect(store.servingCampaigns).toHaveBeenCalledTimes(1);
    await cache.candidates(new Date(NOW.getTime() + 31_000));
    expect(store.servingCampaigns).toHaveBeenCalledTimes(2);
    cache.invalidate();
    await cache.candidates(new Date(NOW.getTime() + 31_000));
    expect(store.servingCampaigns).toHaveBeenCalledTimes(3);
  });
});

/* ----------------------------------------------------------------- announcer */

describe('AdsAnnouncer', () => {
  let events: { publish: ReturnType<typeof vi.fn> };
  let notifications: { trigger: ReturnType<typeof vi.fn> };
  let businesses: { get: ReturnType<typeof vi.fn> };
  let announcer: AdsAnnouncer;

  beforeEach(() => {
    events = { publish: vi.fn(async () => undefined) };
    notifications = { trigger: vi.fn(async () => undefined) };
    businesses = { get: vi.fn(async () => ({ name: 'Café' })) };
    announcer = new AdsAnnouncer(
      events as never,
      notifications as never,
      businesses as never,
      fakeConfig({ 'notification.web_base_url': 'https://jeiger.test' }) as never,
    );
  });

  it('publishes ids, the owner and the promoted subject, never a bid', async () => {
    await announcer.changed(row('a'), 'approved', { type: 'admin', id: ORGANIZER });
    await announcer.changed(row('b'), 'completed', { type: 'system', id: null });
    const [first, second] = events.publish.mock.calls.map((call) => call[0]);
    expect(first).toMatchObject({
      name: 'ad_campaign.updated',
      actor: { type: 'admin', id: ORGANIZER },
      payload: {
        campaignId: 'a',
        owner: { type: 'business', id: BUSINESS },
        subjectId: SUBJECT,
        change: 'approved',
      },
    });
    expect(JSON.stringify(first)).not.toContain('bid');
    expect(second.actor).toEqual({ type: 'system' });
  });

  it('never fails the decision when publishing fails', async () => {
    events.publish.mockRejectedValueOnce(new Error('bus down'));
    await expect(
      announcer.changed(row('a'), 'paused', { type: 'user', id: ORGANIZER }),
    ).resolves.toBeUndefined();
    events.publish.mockRejectedValueOnce('a string');
    await expect(
      announcer.changed(row('a'), 'paused', { type: 'user', id: ORGANIZER }),
    ).resolves.toBeUndefined();
  });

  it('tells a business member about a review with a link to the campaign', async () => {
    await announcer.reviewed(row('a'), false, 'Blurry');
    const [request] = notifications.trigger.mock.calls.map((call) => call[0]);
    expect(request).toMatchObject({
      templateKey: 'business.ad_reviewed',
      recipients: [{ userId: ORGANIZER }],
      variables: {
        businessName: 'Café',
        approved: false,
        note: 'Blurry',
        campaignUrl: `https://jeiger.test/businesses/${BUSINESS}/ads/campaigns/a`,
      },
    });
    expect(request.idempotencyKey).toBe(`ad-reviewed:a:rejected:${NOW.getTime()}`);
  });

  it('links an organizer to their own boost and names no business', async () => {
    await announcer.reviewed(
      row('b', { kind: 'event_boost', businessId: null, organizerUserId: ORGANIZER }),
      true,
      null,
    );
    const [request] = notifications.trigger.mock.calls.map((call) => call[0]);
    expect(request.variables).toMatchObject({
      businessName: '',
      note: '',
      campaignUrl: 'https://jeiger.test/me/boosts/b',
    });
    expect(request.idempotencyKey).toContain(':approved:');
  });

  it('tells nobody when there is nobody to tell', async () => {
    await announcer.reviewed(row('a', { createdBy: null }), true, null);
    const failed: AdInvoiceRow = {
      id: 'inv',
      businessId: BUSINESS,
      creditMinor: '0',
      nextRetryAt: null,
      organizationId: null,
      contractId: null,
      dueAt: null,
      feesMinor: '0',
      emailMillis: '0',
      emailMinor: '0',
      syndicatedMinor: '0',
      syndicatedShareMinor: '0',
      billingUserId: null,
      currency: 'GBP',
      periodStart: '2026-05-01',
      periodEnd: '2026-05-01',
      amountMinor: '1250',
      spendMillis: '1250000',
      status: 'failed',
      transactionId: null,
      attempts: 1,
      lastError: null,
      paidAt: null,
      createdAt: NOW,
      updatedAt: NOW,
    };
    await announcer.paymentFailed(failed);
    expect(notifications.trigger).not.toHaveBeenCalled();

    await announcer.paymentFailed({ ...failed, billingUserId: ORGANIZER });
    expect(notifications.trigger.mock.calls[0]?.[0]).toMatchObject({
      templateKey: 'business.ad_payment_failed',
      variables: {
        businessName: 'Café',
        amount: '£12.50',
        billingUrl: `https://jeiger.test/businesses/${BUSINESS}/ads/billing`,
      },
      idempotencyKey: 'ad-payment-failed:inv:1',
    });
  });

  it('names an unreadable business generically and swallows a failed send', async () => {
    businesses.get.mockRejectedValue(new Error('gone'));
    notifications.trigger.mockRejectedValueOnce(new Error('queue down'));
    await expect(announcer.reviewed(row('a'), true, null)).resolves.toBeUndefined();
    await announcer.reviewed(row('a'), true, null);
    expect(notifications.trigger.mock.calls[1]?.[0].variables.businessName).toBe('Your business');
  });

  it('formats minor units without a float, for every exponent and sign', () => {
    expect(formatMinor(1250, 'EUR')).toBe('€12.50');
    expect(formatMinor(-5, 'GBP')).toBe('-£0.05');
    expect(formatMinor(500, 'JPY')).toBe('¥500');
  });
});
