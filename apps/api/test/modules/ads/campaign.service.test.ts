/**
 * A campaign's life (P79 · `ADS-1`, `ADS-2`): `CampaignService` over an
 * in-memory store that applies each transition the way `AdsStore.transition`
 * does, so every assertion reads the row the decision left behind.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AdCampaignStatus, AdCampaignWrite } from '@jeiger/contracts';

import { CampaignService } from '../../../src/modules/ads/campaigns/campaign.service.js';
import { AdsRejectedError } from '../../../src/modules/ads/ads.errors.js';
import type { AdCampaignRow } from '../../../src/modules/ads/entities/ads.entities.js';
import type { CampaignActor, CampaignPatch } from '../../../src/modules/ads/ads.store.js';
import { fakeConfig } from './support/ads-fakes.js';

const BUSINESS = '11111111-1111-4111-8111-111111111111';
const OTHER = '11111111-1111-4111-8111-111111111119';
const ACTOR = '22222222-2222-4222-8222-222222222222';
const ADMIN = '33333333-3333-4333-8333-333333333333';
const CAMPAIGN = '44444444-4444-4444-8444-444444444444';
const SUBJECT = '55555555-5555-4555-8555-555555555555';
const IMAGE = '66666666-6666-4666-8666-666666666666';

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
    status: 'draft',
    name: 'Spring',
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
    bidMinor: '50',
    dailyBudgetMinor: '1000',
    monthlyBudgetMinor: null,
    pacing: 'asap',
    impressionsPerDay: null,
    clicksPerDay: null,
    currency: 'GBP',
    timezone: 'Europe/London',
    region: 'GB',
    startsAt: null,
    endsAt: null,
    packageId: null,
    priceMinor: null,
    durationDays: null,
    paymentTransactionId: null,
    headline: 'Come in',
    body: null,
    imageMediaId: null,
    cta: 'view',
    reviewStatus: 'pending',
    reviewNote: null,
    reviewReason: null,
    quality: '1.000',
    statusNote: null,
    createdBy: ACTOR,
    createdAt: new Date('2026-01-01T00:00:00Z'),
    updatedAt: new Date('2026-01-01T00:00:00Z'),
    ...over,
  };
}

function write(over: Partial<AdCampaignWrite> = {}): AdCampaignWrite {
  return {
    name: 'Spring',
    objective: 'traffic',
    subject: { type: 'business', id: SUBJECT },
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
    bidMinor: 50,
    dailyBudgetMinor: 1000,
    monthlyBudgetMinor: null,
    pacing: 'asap',
    limits: { impressionsPerDay: null, clicksPerDay: null },
    startsAt: null,
    endsAt: null,
    creative: { headline: 'Come in', body: null, imageMediaId: null, cta: 'view' },
    ...over,
  };
}

class FakeStore {
  readonly rows = new Map<string, AdCampaignRow>();
  readonly moves: { from: AdCampaignStatus; to: AdCampaignStatus; actor: CampaignActor }[] = [];
  readonly patches: CampaignPatch[] = [];
  due: string[] = [];
  /** A status a concurrent writer moves the row to before the lock is taken. */
  raceTo: AdCampaignStatus | null = null;

  transaction = vi.fn(async <T>(work: (manager: unknown) => Promise<T>) => work({}));
  campaignsOf = vi.fn(async (businessId: string) =>
    [...this.rows.values()].filter((row) => row.businessId === businessId),
  );
  findCampaign = vi.fn(async (id: string) => {
    const row = this.rows.get(id);
    return row === undefined ? null : { ...row };
  });
  lockCampaign = vi.fn(async (_manager: unknown, id: string) => {
    const row = this.rows.get(id);
    if (row === undefined) return null;
    if (this.raceTo !== null) {
      row.status = this.raceTo;
      this.raceTo = null;
    }
    return { ...row };
  });
  ensureAdvertiser = vi.fn(async () => undefined);
  insertCampaign = vi.fn(
    async (_manager: unknown, values: Omit<AdCampaignRow, 'id'>, _actor: CampaignActor) => {
      const row = campaign({ ...values, id: CAMPAIGN });
      this.rows.set(row.id, row);
      return { ...row };
    },
  );
  patchCampaign = vi.fn(async (_manager: unknown, id: string, patch: CampaignPatch) => {
    this.patches.push(patch);
    Object.assign(this.rows.get(id) ?? {}, patch);
  });
  transition = vi.fn(
    async (
      _manager: unknown,
      row: AdCampaignRow,
      to: AdCampaignStatus,
      actor: CampaignActor,
      _note: string | null,
      patch: CampaignPatch,
    ) => {
      this.moves.push({ from: row.status, to, actor });
      const stored = this.rows.get(row.id);
      if (stored !== undefined) Object.assign(stored, patch, { status: to });
    },
  );
  dueToComplete = vi.fn(async () => this.due);
  transitionsOf = vi.fn(async () => []);
}

interface Harness {
  readonly service: CampaignService;
  readonly store: FakeStore;
  readonly subjects: {
    assertOwned: ReturnType<typeof vi.fn>;
    assertImage: ReturnType<typeof vi.fn>;
    placeOf: ReturnType<typeof vi.fn>;
  };
  readonly pricing: {
    currencyFor: ReturnType<typeof vi.fn>;
    assertBudget: ReturnType<typeof vi.fn>;
    assertBid: ReturnType<typeof vi.fn>;
  };
  readonly advertisers: { assertBillable: ReturnType<typeof vi.fn> };
  readonly announcer: { changed: ReturnType<typeof vi.fn>; reviewed: ReturnType<typeof vi.fn> };
  readonly audit: { record: ReturnType<typeof vi.fn> };
  readonly billing: { refund: ReturnType<typeof vi.fn> };
}

function harness(config: Record<string, unknown> = {}): Harness {
  const store = new FakeStore();
  const subjects = {
    assertOwned: vi.fn(async () => undefined),
    assertImage: vi.fn(async () => undefined),
    placeOf: vi.fn(async () => ({ region: 'GB', timezone: 'Europe/London' })),
  };
  const pricing = {
    currencyFor: vi.fn(async () => 'GBP'),
    assertBudget: vi.fn(async () => undefined),
    assertBid: vi.fn(async () => undefined),
  };
  const advertisers = { assertBillable: vi.fn(async () => undefined) };
  const announcer = {
    changed: vi.fn(async () => undefined),
    reviewed: vi.fn(async () => undefined),
  };
  const audit = { record: vi.fn(async () => undefined) };
  const billing = { refund: vi.fn(async () => undefined) };
  const service = new CampaignService(
    store as never,
    subjects as never,
    pricing as never,
    advertisers as never,
    announcer as never,
    audit as never,
    fakeConfig(config) as never,
    billing as never,
  );
  return { service, store, subjects, pricing, advertisers, announcer, audit, billing };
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

let h: Harness;
beforeEach(() => {
  h = harness();
});

function seed(over: Partial<AdCampaignRow> = {}): AdCampaignRow {
  const row = campaign(over);
  h.store.rows.set(row.id, row);
  return row;
}

describe('CampaignService reads', () => {
  it('lists a business’s campaigns and hides another business’s behind a 404', async () => {
    seed();
    expect(await h.service.list(BUSINESS)).toHaveLength(1);
    expect((await h.service.get(BUSINESS, CAMPAIGN)).id).toBe(CAMPAIGN);
    expect((await refusal(h.service.get(OTHER, CAMPAIGN))).reason).toBe('not_found');
    expect((await refusal(h.service.get(BUSINESS, SUBJECT))).reason).toBe('not_found');
  });

  it('returns the transitions the store recorded', async () => {
    await h.service.transitions(CAMPAIGN);
    expect(h.store.transitionsOf).toHaveBeenCalledWith(CAMPAIGN);
  });
});

describe('CampaignService.create', () => {
  it('writes a draft priced in the business’s currency and zone, and announces it', async () => {
    const row = await h.service.create(
      BUSINESS,
      ACTOR,
      write({
        monthlyBudgetMinor: 30_000,
        startsAt: '2026-02-01T00:00:00.000Z',
        endsAt: '2026-03-01T00:00:00.000Z',
        creative: { headline: 'Hi', body: 'Body', imageMediaId: IMAGE, cta: 'book' },
      }),
    );
    expect(row).toMatchObject({
      status: 'draft',
      kind: 'auction',
      currency: 'GBP',
      timezone: 'Europe/London',
      region: 'GB',
      monthlyBudgetMinor: '30000',
      bidMinor: '50',
      imageMediaId: IMAGE,
      body: 'Body',
    });
    expect(row.startsAt?.toISOString()).toBe('2026-02-01T00:00:00.000Z');
    expect(row.endsAt?.toISOString()).toBe('2026-03-01T00:00:00.000Z');
    expect(h.store.ensureAdvertiser).toHaveBeenCalled();
    expect(h.subjects.assertImage).toHaveBeenCalledWith(BUSINESS, expect.anything(), IMAGE);
    expect(h.announcer.changed).toHaveBeenCalledWith(expect.anything(), 'created', {
      type: 'user',
      id: ACTOR,
    });
  });

  it('falls back to UTC when the business’s zone is not a zone', async () => {
    h.subjects.placeOf.mockResolvedValueOnce({ region: null, timezone: 'Mars/Olympus' });
    const row = await h.service.create(BUSINESS, ACTOR, write());
    expect(row.timezone).toBe('UTC');
    expect(row.region).toBeNull();
    expect(row.monthlyBudgetMinor).toBeNull();
    expect(row.startsAt).toBeNull();
    expect(h.subjects.assertImage).toHaveBeenCalledWith(BUSINESS, expect.anything(), null);
  });
});

describe('CampaignService.update', () => {
  it('refuses a promotion', async () => {
    seed({ kind: 'event_boost' });
    expect((await refusal(h.service.update(BUSINESS, CAMPAIGN, ACTOR, write()))).reason).toBe(
      'invalid_transition',
    );
  });

  it('edits everything in a draft after re-checking the subject and image', async () => {
    seed();
    const updated = await h.service.update(
      BUSINESS,
      CAMPAIGN,
      ACTOR,
      write({ name: 'Summer', subject: { type: 'business', id: IMAGE } }),
    );
    expect(updated.name).toBe('Summer');
    expect(updated.subjectId).toBe(IMAGE);
    expect(h.subjects.assertOwned).toHaveBeenCalled();
    expect(h.pricing.assertBid).not.toHaveBeenCalled();
    expect(h.announcer.changed).toHaveBeenCalledWith(expect.anything(), 'updated', {
      type: 'user',
      id: ACTOR,
    });
  });

  it('moves a rejected campaign back to draft and resets its review', async () => {
    seed({ status: 'rejected', reviewStatus: 'rejected', reviewNote: 'No' });
    const updated = await h.service.update(BUSINESS, CAMPAIGN, ACTOR, write({ name: 'Fixed' }));
    expect(updated).toMatchObject({
      status: 'draft',
      name: 'Fixed',
      reviewStatus: 'pending',
      reviewNote: null,
    });
    expect(h.store.moves).toEqual([
      { from: 'rejected', to: 'draft', actor: { type: 'advertiser', id: ACTOR } },
    ]);
  });

  it('refuses a campaign in a status that cannot change', async () => {
    seed({ status: 'completed' });
    const error = await refusal(h.service.update(BUSINESS, CAMPAIGN, ACTOR, write()));
    expect(error.reason).toBe('invalid_transition');
    expect(error.message).toContain('completed');
  });

  it('locks the reviewed creative once submitted', async () => {
    seed({ status: 'active' });
    const error = await refusal(
      h.service.update(
        BUSINESS,
        CAMPAIGN,
        ACTOR,
        write({ creative: { headline: 'New words', body: null, imageMediaId: null, cta: 'view' } }),
      ),
    );
    expect(error.reason).toBe('creative_locked');
  });

  it('tunes a live campaign’s settings within the bounds and never moves its start', async () => {
    seed({ status: 'paused', startsAt: new Date('2026-01-02T00:00:00Z') });
    const updated = await h.service.update(
      BUSINESS,
      CAMPAIGN,
      ACTOR,
      write({
        bidMinor: 80,
        dailyBudgetMinor: 2000,
        startsAt: '2027-01-01T00:00:00.000Z',
        endsAt: '2027-02-01T00:00:00.000Z',
      }),
    );
    expect(h.pricing.assertBudget).toHaveBeenCalledWith('GB', 'GBP', 2000);
    expect(h.pricing.assertBid).toHaveBeenCalledWith('cpc', 80, 'GB', 'GBP', expect.any(Date));
    const patch = h.store.patches[0] ?? {};
    expect(patch).not.toHaveProperty('startsAt');
    expect(patch).not.toHaveProperty('headline');
    expect(patch).toMatchObject({ bidMinor: '80', dailyBudgetMinor: '2000' });
    expect(updated.startsAt?.toISOString()).toBe('2026-01-02T00:00:00.000Z');
    expect(updated.endsAt?.toISOString()).toBe('2027-02-01T00:00:00.000Z');
  });

  it('refuses when the campaign moved between the read and the lock', async () => {
    seed({ status: 'active' });
    h.store.raceTo = 'suspended';
    const error = await refusal(h.service.update(BUSINESS, CAMPAIGN, ACTOR, write()));
    expect(error.reason).toBe('invalid_transition');
    expect(error.message).toContain('changed');
  });
});

describe('CampaignService.submit', () => {
  it('refuses anything but an auction draft', async () => {
    seed({ status: 'active' });
    expect((await refusal(h.service.submit(BUSINESS, CAMPAIGN, ACTOR))).reason).toBe(
      'invalid_transition',
    );
    seed({ kind: 'featured_masonry', status: 'draft' });
    expect((await refusal(h.service.submit(BUSINESS, CAMPAIGN, ACTOR))).reason).toBe(
      'invalid_transition',
    );
  });

  it('moves to review under manual review after pricing and billing checks', async () => {
    seed();
    const row = await h.service.submit(BUSINESS, CAMPAIGN, ACTOR);
    expect(row.status).toBe('in_review');
    expect(h.pricing.assertBudget).toHaveBeenCalledWith('GB', 'GBP', 1000);
    expect(h.advertisers.assertBillable).toHaveBeenCalledWith(BUSINESS);
    expect(h.announcer.changed).toHaveBeenCalledWith(expect.anything(), 'submitted', {
      type: 'user',
      id: ACTOR,
    });
  });

  it('approves at once under auto review', async () => {
    h = harness({ 'ads.review_mode': 'auto' });
    seed();
    const row = await h.service.submit(BUSINESS, CAMPAIGN, ACTOR);
    expect(row).toMatchObject({ status: 'active', reviewStatus: 'approved' });
    expect(h.store.moves.map((move) => move.to)).toEqual(['in_review', 'active']);
    expect(h.announcer.changed).toHaveBeenCalledWith(expect.anything(), 'approved', {
      type: 'user',
      id: ACTOR,
    });
  });

  it('skips the bid checks for a campaign with no bid model', async () => {
    seed({ bidModel: null });
    await h.service.submit(BUSINESS, CAMPAIGN, ACTOR);
    expect(h.pricing.assertBid).not.toHaveBeenCalled();
  });
});

describe('CampaignService advertiser moves', () => {
  it('pauses and resumes an auction campaign', async () => {
    seed({ status: 'active' });
    expect((await h.service.pause(BUSINESS, CAMPAIGN, ACTOR)).status).toBe('paused');
    expect((await h.service.resume(BUSINESS, CAMPAIGN, ACTOR)).status).toBe('active');
  });

  it('refuses to pause a promotion and to resume anything not paused', async () => {
    seed({ kind: 'event_boost', status: 'active' });
    expect((await refusal(h.service.pause(BUSINESS, CAMPAIGN, ACTOR))).reason).toBe(
      'invalid_transition',
    );
    const error = await refusal(h.service.resume(BUSINESS, CAMPAIGN, ACTOR));
    expect(error.message).toContain('paused');
  });

  it('refuses a move the table does not allow, naming a terminal status', async () => {
    seed({ status: 'completed' });
    expect((await refusal(h.service.pause(BUSINESS, CAMPAIGN, ACTOR))).message).toBe(
      'The campaign is completed.',
    );
    seed({ status: 'draft' });
    expect((await refusal(h.service.pause(BUSINESS, CAMPAIGN, ACTOR))).message).toBe(
      'A draft campaign cannot become paused.',
    );
  });

  it('refuses a lock on another business’s row', async () => {
    seed({ status: 'active' });
    h.store.lockCampaign.mockResolvedValueOnce(campaign({ businessId: OTHER }));
    expect((await refusal(h.service.pause(BUSINESS, CAMPAIGN, ACTOR))).reason).toBe('not_found');
  });

  it('refunds a promotion cancelled before it went live', async () => {
    seed({ kind: 'event_boost', status: 'in_review', paymentTransactionId: 'tx-1' });
    const row = await h.service.cancel(BUSINESS, CAMPAIGN, ACTOR);
    expect(row.status).toBe('cancelled');
    expect(h.billing.refund).toHaveBeenCalledWith('tx-1', null);
  });

  it('does not refund a running promotion or an auction campaign', async () => {
    seed({ kind: 'event_boost', status: 'active', paymentTransactionId: 'tx-1' });
    await h.service.cancel(BUSINESS, CAMPAIGN, ACTOR);
    seed({ kind: 'auction', status: 'in_review', paymentTransactionId: 'tx-1' });
    await h.service.cancel(BUSINESS, CAMPAIGN, ACTOR);
    seed({ kind: 'event_boost', status: 'in_review', paymentTransactionId: null });
    await h.service.cancel(BUSINESS, CAMPAIGN, ACTOR);
    expect(h.billing.refund).not.toHaveBeenCalled();
  });
});

describe('CampaignService.cancelOwn', () => {
  const organizer = { businessId: null, organizerUserId: ACTOR, kind: 'event_boost' as const };

  it('is a 404 for somebody else’s boost', async () => {
    seed({ ...organizer, organizerUserId: OTHER, status: 'in_review' });
    expect((await refusal(h.service.cancelOwn(ACTOR, CAMPAIGN))).reason).toBe('not_found');
    expect((await refusal(h.service.cancelOwn(ACTOR, SUBJECT))).reason).toBe('not_found');
  });

  it('is a 404 when the row changed hands under the lock', async () => {
    seed({ ...organizer, status: 'in_review' });
    h.store.lockCampaign.mockResolvedValueOnce(null);
    expect((await refusal(h.service.cancelOwn(ACTOR, CAMPAIGN))).reason).toBe('not_found');
  });

  it('cancels and refunds a boost still in review', async () => {
    seed({ ...organizer, status: 'in_review', paymentTransactionId: 'tx-9' });
    const row = await h.service.cancelOwn(ACTOR, CAMPAIGN);
    expect(row.status).toBe('cancelled');
    expect(h.billing.refund).toHaveBeenCalledWith('tx-9', null);
    expect(h.announcer.changed).toHaveBeenCalledWith(expect.anything(), 'cancelled', {
      type: 'user',
      id: ACTOR,
    });
  });

  it('cancels a live boost without a refund, returning the locked row if the re-read misses', async () => {
    seed({ ...organizer, status: 'active', paymentTransactionId: 'tx-9' });
    h.store.findCampaign
      .mockImplementationOnce(async () => ({ ...(h.store.rows.get(CAMPAIGN) as AdCampaignRow) }))
      .mockResolvedValueOnce(null);
    const row = await h.service.cancelOwn(ACTOR, CAMPAIGN);
    expect(row.id).toBe(CAMPAIGN);
    expect(h.billing.refund).not.toHaveBeenCalled();
  });
});

describe('CampaignService.review', () => {
  const NOW = new Date('2026-05-01T00:00:00Z');

  it('refuses a campaign not awaiting review, and an unknown one', async () => {
    seed({ status: 'active' });
    expect((await refusal(h.service.review(CAMPAIGN, ADMIN, true, null))).message).toContain(
      'not awaiting review',
    );
    expect((await refusal(h.service.review(SUBJECT, ADMIN, true, null))).reason).toBe('not_found');
  });

  it('approves an auction campaign without touching its window', async () => {
    seed({ status: 'in_review' });
    const row = await h.service.review(CAMPAIGN, ADMIN, true, 'fine', NOW);
    expect(row).toMatchObject({ status: 'active', reviewStatus: 'approved', reviewNote: 'fine' });
    expect(row.startsAt).toBeNull();
    expect(h.audit.record).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'ads.campaign.approve' }),
      expect.anything(),
    );
    expect(h.announcer.reviewed).toHaveBeenCalledWith(expect.anything(), true, 'fine');
  });

  it('starts a promotion’s window when it is approved', async () => {
    seed({ kind: 'event_boost', status: 'in_review', durationDays: 7 });
    const row = await h.service.review(CAMPAIGN, ADMIN, true, null, NOW);
    expect(row.startsAt?.toISOString()).toBe(NOW.toISOString());
    expect(row.endsAt?.toISOString()).toBe('2026-05-08T00:00:00.000Z');
  });

  it('does not invent a window for a promotion with no duration', async () => {
    seed({ kind: 'event_boost', status: 'in_review', durationDays: null });
    const row = await h.service.review(CAMPAIGN, ADMIN, true, null, NOW);
    expect(row.endsAt).toBeNull();
  });

  it('keeps the rule a rejection names, and clears it when the creative is approved (TASK-319)', async () => {
    seed({ status: 'in_review' });
    const rejected = await h.service.review(CAMPAIGN, ADMIN, false, 'No', NOW, 'trademark');
    expect(rejected).toMatchObject({ reviewStatus: 'rejected', reviewReason: 'trademark' });
    expect(h.audit.record).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'ads.campaign.reject',
        after: expect.objectContaining({ reason: 'trademark' }),
      }),
      expect.anything(),
    );

    // A reviewer who named no rule rejected for `other`: the note says everything.
    h = harness();
    seed({ status: 'in_review' });
    expect(await h.service.review(CAMPAIGN, ADMIN, false, 'See the note', NOW)).toMatchObject({
      reviewReason: 'other',
    });

    // Approved after an edit: the old reason does not outlive the decision.
    h = harness();
    seed({ status: 'in_review', reviewReason: 'trademark' });
    expect(await h.service.review(CAMPAIGN, ADMIN, true, null, NOW)).toMatchObject({
      reviewStatus: 'approved',
      reviewReason: null,
    });
  });

  it('refuses to submit what is filed under a category that may not advertise (TASK-319)', async () => {
    const RESTRICTED = '66666666-6666-4666-8666-666666666666';
    const lineage = vi.fn(async () => ['44444444-4444-4444-8444-444444444444', RESTRICTED]);
    h = harness({ 'ads.restricted_category_ids': [RESTRICTED] });
    Object.assign(h.subjects, {
      categoryLineageOf: lineage,
      listingOf: vi.fn(async () => SUBJECT),
    });
    seed({ status: 'draft' });
    const refused = await refusal(h.service.submit(BUSINESS, CAMPAIGN, ACTOR));
    expect(refused.reason).toBe('restricted_category');
    // Refused before anything is priced or billed.
    expect(h.pricing.assertBudget).not.toHaveBeenCalled();
    expect(h.advertisers.assertBillable).not.toHaveBeenCalled();

    // Filed elsewhere, it is submitted.
    lineage.mockResolvedValue(['44444444-4444-4444-8444-444444444444']);
    expect((await h.service.submit(BUSINESS, CAMPAIGN, ACTOR)).status).not.toBe('draft');

    // The shipped list is empty, and then the listing's categories are not even read.
    h = harness();
    const unread = vi.fn(async () => [RESTRICTED]);
    Object.assign(h.subjects, { categoryLineageOf: unread });
    seed({ status: 'draft' });
    await h.service.submit(BUSINESS, CAMPAIGN, ACTOR);
    expect(unread).not.toHaveBeenCalled();
  });

  it('needs a reason to reject', async () => {
    seed({ status: 'in_review' });
    expect((await refusal(h.service.review(CAMPAIGN, ADMIN, false, null))).message).toContain(
      'reason',
    );
  });

  it('sends a rejected auction campaign back to its owner', async () => {
    seed({ status: 'in_review' });
    const row = await h.service.review(CAMPAIGN, ADMIN, false, 'Blurry');
    expect(row).toMatchObject({ status: 'rejected', reviewStatus: 'rejected' });
    expect(h.billing.refund).not.toHaveBeenCalled();
    expect(h.announcer.changed).toHaveBeenCalledWith(expect.anything(), 'rejected', {
      type: 'admin',
      id: ADMIN,
    });
  });

  it('refunds and closes a rejected paid promotion', async () => {
    seed({ kind: 'featured_masonry', status: 'in_review', paymentTransactionId: 'tx-2' });
    const row = await h.service.review(CAMPAIGN, ADMIN, false, 'No');
    expect(h.billing.refund).toHaveBeenCalledWith('tx-2', ADMIN);
    expect(row.status).toBe('cancelled');
  });

  it('closes a rejected promotion with no payment, and leaves one already moved on', async () => {
    seed({ kind: 'featured_masonry', status: 'in_review', paymentTransactionId: null });
    const row = await h.service.review(CAMPAIGN, ADMIN, false, 'No');
    expect(row.status).toBe('cancelled');
    expect(h.billing.refund).not.toHaveBeenCalled();

    seed({ kind: 'featured_masonry', status: 'in_review', paymentTransactionId: null });
    // The second transaction finds the row already moved by somebody else.
    let calls = 0;
    h.store.lockCampaign.mockImplementation(async (_m: unknown, id: string) => {
      calls += 1;
      const stored = h.store.rows.get(id) as AdCampaignRow;
      return calls === 1 ? { ...stored } : { ...stored, status: 'draft' };
    });
    const after = await h.service.review(CAMPAIGN, ADMIN, false, 'No');
    expect(after.status).toBe('rejected');
  });

  it('is a 404 when the re-read misses', async () => {
    seed({ status: 'in_review' });
    h.store.findCampaign.mockResolvedValueOnce(null);
    expect((await refusal(h.service.review(CAMPAIGN, ADMIN, true, null))).reason).toBe('not_found');
  });
});

describe('CampaignService admin moves', () => {
  it('suspends and reinstates with an audited note', async () => {
    seed({ status: 'active' });
    const suspended = await h.service.suspend(CAMPAIGN, ADMIN, 'fraud');
    expect(suspended).toMatchObject({ status: 'suspended', statusNote: 'fraud' });
    const back = await h.service.reinstate(CAMPAIGN, ADMIN, 'cleared');
    expect(back.status).toBe('active');
    expect(h.audit.record.mock.calls.map((call) => (call[0] as { action: string }).action)).toEqual(
      ['ads.campaign.suspend', 'ads.campaign.reinstate'],
    );
  });

  it('reinstates only a suspended campaign', async () => {
    seed({ status: 'active' });
    expect((await refusal(h.service.reinstate(CAMPAIGN, ADMIN, 'x'))).message).toContain(
      'suspended',
    );
  });

  it('sets a quality score in range and refuses one out of it', async () => {
    seed();
    for (const bad of [0, -1, 1.5, Number.NaN]) {
      // oxlint-disable-next-line no-await-in-loop
      expect((await refusal(h.service.setQuality(CAMPAIGN, ADMIN, bad))).reason).toBe(
        'invalid_quality',
      );
    }
    const row = await h.service.setQuality(CAMPAIGN, ADMIN, 0.5);
    expect(row.quality).toBe('0.500');
    expect(h.audit.record).toHaveBeenCalledWith(
      expect.objectContaining({ before: { quality: 1 }, after: { quality: 0.5 } }),
      expect.anything(),
    );
  });
});

describe('CampaignService.completeDue', () => {
  const NOW = new Date('2026-05-01T00:00:00Z');

  it('completes only campaigns whose window ended and whose status allows it', async () => {
    const ended = new Date('2026-04-30T00:00:00Z');
    h.store.rows.set('a', campaign({ id: 'a', status: 'active', endsAt: ended }));
    h.store.rows.set('b', campaign({ id: 'b', status: 'active', endsAt: null }));
    h.store.rows.set('c', campaign({ id: 'c', status: 'active', endsAt: new Date('2026-06-01') }));
    h.store.rows.set('d', campaign({ id: 'd', status: 'draft', endsAt: ended }));
    h.store.due = ['a', 'b', 'c', 'd', 'missing'];

    expect(await h.service.completeDue(NOW, 10)).toBe(1);
    expect(h.store.rows.get('a')?.status).toBe('completed');
    expect(h.store.rows.get('d')?.status).toBe('draft');
    expect(h.announcer.changed).toHaveBeenCalledTimes(1);
  });
});
