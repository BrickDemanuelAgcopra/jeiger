/* oxlint-disable no-await-in-loop -- migrations run in order, and fixtures are written one by one. */
/**
 * Syndicated and email advertising against real PostgreSQL (every migration)
 * and real Redis (TASK-106e · `MON-3`; ADR-166).
 *
 * The acceptance:
 *
 * - **frequency cap** — a recipient given a unit in one send is capped in the
 *   next inside the window; two slots in one email count two units; a retried
 *   page decides the same and counts nothing twice;
 * - **premium suppression** — a member whose plan grants `ads.free` (or whose
 *   plan cannot be read) receives no unit, and the slot's day says so.
 *
 * And around them: the migration (down/up, the frozen terms, the CHECKs), the
 * slot manager and bookings (priced once by `ad_email`, reviewed, cancelled),
 * the click beacon, the report, erasure; the network registry (no adapter, no
 * activation), opt-in, the sweep (sync, withdraw, retry) and the ingest (the
 * revenue share fixed once, restated figures, junk refused).
 */

import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { Redis } from 'ioredis';
import { DataSource, type MigrationInterface } from 'typeorm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  EMAIL_AD_CLICK_PARAM,
  EmailAdBookingPageSchema,
  EmailAdSlotListSchema,
  NO_EMAIL_ADS,
  type EmailAdsVariables,
} from '@jeiger/contracts';

import { dataSourceOptionsFrom } from '../../src/infra/database/data-source.options.js';
import { AdsRejectedError } from '../../src/modules/ads/ads.errors.js';
import { AdsStore } from '../../src/modules/ads/ads.store.js';
import { EmailAdBookingsService } from '../../src/modules/ads/email/email-ad-bookings.service.js';
import { EmailAdFiller } from '../../src/modules/ads/email/email-ad-filler.service.js';
import { EmailAdMemory, emailAdKeys } from '../../src/modules/ads/email/email-ad-memory.service.js';
import { EmailAdStore } from '../../src/modules/ads/email/email-ad.store.js';
import type { EmailAdFill } from '../../src/modules/ads/email/email-ads.port.js';
import {
  AdNetworkRegistry,
  type AdNetworkAdapter,
  type SyndicatedCampaign,
} from '../../src/modules/ads/syndication/ad-network.registry.js';
import { SyndicationService } from '../../src/modules/ads/syndication/syndication.service.js';
import { SyndicationStore } from '../../src/modules/ads/syndication/syndication.store.js';
import { SyndicatedEmailAds1789011100000 } from '../../src/migrations/1789011100000-SyndicatedEmailAds.js';
import { AdChannelInvoicing1789011400000 } from '../../src/migrations/1789011400000-AdChannelInvoicing.js';
import { AuditService } from '../../src/modules/config/audit.service.js';
import { FeeScheduleRowEntity } from '../../src/modules/monetization/entities/fee-schedule.entity.js';
import { FeeResolverService } from '../../src/modules/monetization/fees/fee-resolver.service.js';
import { FeeStore } from '../../src/modules/monetization/fees/fee.store.js';
import { FakeFlags, fakeConfig } from '../modules/ads/support/ads-fakes.js';

const env = {
  DATABASE_URL: process.env['DATABASE_URL'] ?? '',
  DATABASE_POOL_MAX: 10,
  OTEL_SERVICE_NAME: 'jeiger-api-integration',
};

const MIGRATIONS_DIR = join(import.meta.dirname, '../../src/migrations');
const id = (n: number) => `10e10e10-1066-4000-8000-${String(n).padStart(12, '0')}`;
const BAKERY = id(1);
const FLORIST = id(2);
const OWNER = id(3);
const ADMIN = id(4);
const PRODUCT = id(5);
const ROSES = id(6);
const users = Array.from({ length: 8 }, (_, index) => id(100 + index));
const [ALICE, BOB, CAROL, DAN] = users as [string, string, string, string];
const DAY_MS = 86_400_000;

async function allMigrations(): Promise<MigrationInterface[]> {
  const files = readdirSync(MIGRATIONS_DIR)
    .filter((name) => /^\d+-.+\.ts$/u.test(name))
    .toSorted();
  const migrations: MigrationInterface[] = [];
  for (const file of files) {
    const module = (await import(pathToFileURL(join(MIGRATIONS_DIR, file)).href)) as Record<
      string,
      unknown
    >;
    for (const exported of Object.values(module)) {
      if (typeof exported === 'function' && /\d{13}$/u.test(exported.name)) {
        migrations.push(new (exported as new () => MigrationInterface)());
      }
    }
  }
  return migrations;
}

let dataSource: DataSource;
let redis: Redis;
let flags: FakeFlags;
let config: ReturnType<typeof fakeConfig>;
let emailStore: EmailAdStore;
let memory: EmailAdMemory;
let bookings: EmailAdBookingsService;
let filler: EmailAdFiller;
let syndicationStore: SyndicationStore;
let registry: AdNetworkRegistry;
let syndication: SyndicationService;
/** The campaigns the candidate cache would hold: approved, active, paid up. */
let live: Map<string, ReturnType<typeof candidate>>;
let premium: Set<string>;
let entitlementsDown: boolean;
let billable: boolean;

function candidate(campaignId: string, businessId: string, subjectId: string, headline: string) {
  return {
    campaignId,
    kind: 'auction' as const,
    owner: { type: 'business' as const, id: businessId },
    subject: { type: 'product' as const, id: subjectId },
    creative: { headline, body: null, cta: 'view' as const, imageMediaId: null },
  };
}

const today = () => new Date().toISOString().slice(0, 10);

/**
 * Bookings here run `today()`..`today()`, so a test that straddles 00:00 UTC
 * books yesterday and fills today, and serves nothing: #72's run failed
 * "forgets a person" that way at 00:00 UTC on 2026-10-17. No test in this file
 * takes a minute, so one that would start in the last minute of a UTC day
 * starts in the next one instead.
 */
async function clearOfMidnight(): Promise<void> {
  const now = Date.now();
  const left = 86_400_000 - (now % 86_400_000);
  if (left < 60_000) await new Promise((done) => setTimeout(done, left + 1_000));
}

beforeAll(async () => {
  dataSource = new DataSource(dataSourceOptionsFrom(env));
  await dataSource.initialize();
  await dataSource.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public');
  await dataSource.query('CREATE EXTENSION IF NOT EXISTS postgis');
  const runner = dataSource.createQueryRunner();
  try {
    for (const migration of await allMigrations()) await migration.up(runner);
  } finally {
    await runner.release();
  }
  redis = new Redis(process.env['REDIS_URL'] ?? 'redis://localhost:6379');
}, 240_000);

afterAll(async () => {
  redis?.disconnect();
  if (dataSource?.isInitialized) await dataSource.destroy();
});

beforeEach(async () => {
  await clearOfMidnight();
  await redis.flushdb();
  // Fresh append-only and guarded tables: this migration down and up.
  const runner = dataSource.createQueryRunner();
  try {
    await dataSource.query(
      `DELETE FROM fee_schedule WHERE stream IN ('ad_email', 'ad_syndication_share')`,
    );
    // TASK-106k's invoice lines reference this migration's tables: down first, up last.
    await new AdChannelInvoicing1789011400000().down(runner);
    await new SyndicatedEmailAds1789011100000().down(runner);
    await new SyndicatedEmailAds1789011100000().up(runner);
    await new AdChannelInvoicing1789011400000().up(runner);
  } finally {
    await runner.release();
  }
  for (const table of ['ad_campaign_transitions', 'admin_audit']) {
    await dataSource.query(`ALTER TABLE ${table} DISABLE TRIGGER USER`);
  }
  await dataSource.query(`TRUNCATE ad_campaign_transitions, ad_campaigns, admin_audit CASCADE`);
  for (const table of ['ad_campaign_transitions', 'admin_audit']) {
    await dataSource.query(`ALTER TABLE ${table} ENABLE TRIGGER USER`);
  }

  flags = new FakeFlags();
  config = fakeConfig({ 'ads.email.frequency_cap': { maxAds: 1, windowDays: 7 } });
  live = new Map();
  premium = new Set();
  entitlementsDown = false;
  billable = true;
  const candidates = { candidates: async () => [...live.values()] };
  const entitlements = {
    can: async (context: { userId?: string }) => {
      if (entitlementsDown) throw new Error('plans unreadable');
      return { allowed: premium.has(context.userId ?? '') };
    },
  };
  const fees = new FeeResolverService(
    new FeeStore(dataSource.getRepository(FeeScheduleRowEntity)),
    config as never,
  );
  const audit = new AuditService(dataSource);
  const ads = new AdsStore(dataSource);
  emailStore = new EmailAdStore(dataSource);
  memory = new EmailAdMemory(redis as never);
  bookings = new EmailAdBookingsService(
    emailStore,
    memory,
    ads,
    {
      assertBillable: async () => {
        if (!billable) throw new AdsRejectedError('no_billing', 'no card');
      },
    } as never,
    { viewerKey: async (_user: unknown, ip?: string, ua?: string) => `a:${ip}:${ua}` } as never,
    flags as never,
    audit,
    fees,
  );
  filler = new EmailAdFiller(
    emailStore,
    memory,
    candidates as never,
    flags as never,
    entitlements as never,
    config as never,
  );
  syndicationStore = new SyndicationStore(dataSource);
  registry = new AdNetworkRegistry();
  syndication = new SyndicationService(
    syndicationStore,
    ads,
    registry,
    candidates as never,
    flags as never,
    config as never,
    audit,
    fees,
  );
});

/* -------------------------------------------------------------- fixtures */

async function campaign(
  businessId: string,
  over: { readonly status?: string; readonly kind?: 'auction'; readonly headline?: string } = {},
): Promise<string> {
  const rows = (await dataSource.query(
    `INSERT INTO ad_campaigns (business_id, kind, status, name, objective, subject_type, subject_id,
        placements, targeting, bid_model, bid_minor, daily_budget_minor, currency, timezone, region,
        headline, cta, review_status)
     VALUES ($1, 'auction', $2, 'Loaves', 'traffic', 'product', $3, '{search}', '{}'::jsonb, 'cpc',
        50, 2000, 'GBP', 'Europe/London', 'GB', $4, 'view', 'approved')
     RETURNING id`,
    [
      businessId,
      over.status ?? 'active',
      businessId === BAKERY ? PRODUCT : ROSES,
      over.headline ?? 'Fresh bread',
    ],
  )) as { id: string }[];
  return rows[0]!.id;
}

async function emailPrice(value: number, feeType: 'fixed' | 'pct' = 'fixed', currency = 'GBP') {
  await dataSource.query(
    `INSERT INTO fee_schedule (stream, region, effective_date, fee_type, value, currency)
     VALUES ('ad_email', 'GB', '2026-01-01', $1, $2, $3)`,
    [feeType, value, currency],
  );
}

async function openSlot(position: 'top' | 'bottom' = 'top'): Promise<string> {
  const slot = await bookings.createSlot(
    { templateKey: 'marketing.campaign', position, name: `Newsletter ${position}` },
    ADMIN,
  );
  await bookings.updateSlot(slot.id, { status: 'open' }, ADMIN);
  return slot.id;
}

/** An approved booking written directly, so its allowance can be tiny. */
async function approvedBooking(
  slotId: string,
  campaignId: string,
  businessId: string,
  maxSends: number,
): Promise<string> {
  const terms = {
    feeScheduleId: id(900),
    feeType: 'fixed',
    value: 2500,
    tiers: null,
    min: null,
    max: null,
    currency: 'GBP',
  };
  const rows = (await dataSource.query(
    `INSERT INTO email_ad_bookings (slot_id, campaign_id, business_id, starts_on, ends_on, max_sends,
        currency, fee_schedule_id, fee_terms_json, price_per_thousand_minor, status, decided_at)
     VALUES ($1, $2, $3, $4, $4, $5, 'GBP', $6, $7::jsonb, 2500, 'approved', now())
     RETURNING id`,
    [slotId, campaignId, businessId, today(), maxSends, id(900), JSON.stringify(terms)],
  )) as { id: string }[];
  return rows[0]!.id;
}

function groupOf(fill: EmailAdFill, userId: string) {
  return fill.groups.find((group) => group.userIds.includes(userId));
}

async function rejection(work: () => Promise<unknown>): Promise<string> {
  try {
    await work();
  } catch (error) {
    if (error instanceof AdsRejectedError) return error.reason;
    throw error;
  }
  throw new Error('expected a refusal');
}

const fill = (sendKey: string, userIds: readonly string[] = users.slice(0, 4)) =>
  filler.unitsFor({ templateKey: 'marketing.campaign', sendKey, userIds, country: 'GB' });

/* -------------------------------------------------------------- migration */

describe('migration', () => {
  it('goes down and up, and refuses to revert past an ad_email row', async () => {
    const runner = dataSource.createQueryRunner();
    try {
      await emailPrice(2500);
      await expect(new SyndicatedEmailAds1789011100000().down(runner)).rejects.toThrow(
        'Refusing to revert',
      );
    } finally {
      await runner.release();
    }
  });

  it('freezes a booking’s terms and lets its sends only grow, within the allowance', async () => {
    const slot = await openSlot();
    const booking = await approvedBooking(slot, await campaign(BAKERY), BAKERY, 5);
    await expect(
      dataSource.query(`UPDATE email_ad_bookings SET price_per_thousand_minor = 1 WHERE id = $1`, [
        booking,
      ]),
    ).rejects.toThrow('keeps the terms');
    await expect(
      dataSource.query(`UPDATE email_ad_bookings SET max_sends = 50 WHERE id = $1`, [booking]),
    ).rejects.toThrow('keeps the terms');
    await expect(
      dataSource.query(`UPDATE email_ad_bookings SET sends = 6 WHERE id = $1`, [booking]),
    ).rejects.toThrow('email_ad_bookings_sends_check');
    await dataSource.query(`UPDATE email_ad_bookings SET sends = 2 WHERE id = $1`, [booking]);
    await expect(
      dataSource.query(`UPDATE email_ad_bookings SET sends = 1 WHERE id = $1`, [booking]),
    ).rejects.toThrow('only grow');
    await expect(
      dataSource.query(`DELETE FROM email_ad_bookings WHERE id = $1`, [booking]),
    ).rejects.toThrow('never deleted');
  });

  it('holds a reported day to its terms and its sums', async () => {
    const network = await syndicationStore.transaction((manager) =>
      syndicationStore.insertNetwork(manager, {
        key: 'acme',
        name: 'Acme',
        adapter: 'acme',
        createdBy: ADMIN,
      }),
    );
    const campaignId = await campaign(BAKERY);
    await expect(
      dataSource.query(
        `INSERT INTO ad_syndication_daily (network_id, campaign_id, day, impressions, clicks, currency,
           gross_minor, network_share_minor, net_minor) VALUES ($1, $2, '2026-10-01', 1, 0, 'GBP', 100, 30, 60)`,
        [network.id, campaignId],
      ),
    ).rejects.toThrow('ad_syndication_daily_sum_check');
    await expect(
      dataSource.query(
        `INSERT INTO ad_syndication_daily (network_id, campaign_id, day, impressions, clicks, currency,
           gross_minor, network_share_minor, net_minor) VALUES ($1, $2, '2026-10-01', 1, 0, 'GBP', 100, 30, 70)`,
        [network.id, campaignId],
      ),
    ).rejects.toThrow('ad_syndication_daily_unpriced_check');
  });
});

/* ------------------------------------------------------- slots & bookings */

describe('slots and bookings', () => {
  it('keeps one slot per template and position, audited', async () => {
    await openSlot('top');
    expect(
      await rejection(() =>
        bookings.createSlot(
          { templateKey: 'marketing.campaign', position: 'top', name: 'Again' },
          ADMIN,
        ),
      ),
    ).toBe('slot_taken');
    const audits = (await dataSource.query(
      `SELECT action FROM admin_audit WHERE entity_type = 'email_ad_slot' ORDER BY at, id`,
    )) as { action: string }[];
    expect(audits.map((row) => row.action)).toEqual([
      'ads.email_slot.create',
      'ads.email_slot.update',
    ]);
  });

  it('prices a booking once from a fixed ad_email row, and refuses what it cannot sell', async () => {
    const slot = await openSlot();
    const campaignId = await campaign(BAKERY);
    const write = { slotId: slot, campaignId, startsOn: today(), endsOn: today(), maxSends: 4000 };

    flags.off.add('email_ads');
    expect(await rejection(() => bookings.request(BAKERY, write, OWNER, {}))).toBe(
      'email_ads_unavailable',
    );
    flags.off.clear();
    expect(await rejection(() => bookings.request(BAKERY, write, OWNER, {}))).toBe('not_priced');
    await emailPrice(3000, 'pct');
    expect(await rejection(() => bookings.request(BAKERY, write, OWNER, {}))).toBe('not_priced');
    await dataSource.query(`DELETE FROM fee_schedule WHERE stream = 'ad_email'`);
    await emailPrice(2500, 'fixed', 'EUR');
    expect(await rejection(() => bookings.request(BAKERY, write, OWNER, {}))).toBe(
      'currency_mismatch',
    );
    await dataSource.query(`DELETE FROM fee_schedule WHERE stream = 'ad_email'`);
    await emailPrice(2500);

    expect(await rejection(() => bookings.request(FLORIST, write, OWNER, {}))).toBe('not_found');
    expect(
      await rejection(() =>
        bookings.request(
          BAKERY,
          { ...write, startsOn: new Date(Date.now() - DAY_MS).toISOString().slice(0, 10) },
          OWNER,
          {},
        ),
      ),
    ).toBe('booking_out_of_range');
    const cancelled = await campaign(BAKERY, { status: 'cancelled' });
    expect(
      await rejection(() =>
        bookings.request(BAKERY, { ...write, campaignId: cancelled }, OWNER, {}),
      ),
    ).toBe('campaign_not_eligible');
    billable = false;
    expect(await rejection(() => bookings.request(BAKERY, write, OWNER, {}))).toBe('no_billing');
    billable = true;
    await bookings.updateSlot(slot, { status: 'closed' }, ADMIN);
    expect(await rejection(() => bookings.request(BAKERY, write, OWNER, {}))).toBe('slot_closed');
    await bookings.updateSlot(slot, { status: 'open' }, ADMIN);

    const booked = await bookings.request(BAKERY, write, OWNER, {});
    expect(booked).toMatchObject({
      status: 'in_review',
      pricePerThousandMinor: 2500,
      maxSends: 4000,
      sends: 0,
      chargeSoFarMinor: 0,
      maxChargeMinor: 10_000,
      currency: 'GBP',
    });
    // A later price does not move a booking already requested.
    await dataSource.query(`UPDATE fee_schedule SET active = false WHERE stream = 'ad_email'`);
    await emailPrice(9999);
    expect((await bookings.reportOf(BAKERY, booked.id)).booking.pricePerThousandMinor).toBe(2500);
  });

  it('is decided by an administrator, audited, and cancelled by its business', async () => {
    await emailPrice(2500);
    const slot = await openSlot();
    const campaignId = await campaign(BAKERY);
    const write = { slotId: slot, campaignId, startsOn: today(), endsOn: today(), maxSends: 1000 };
    const first = await bookings.request(BAKERY, write, OWNER, {});
    const second = await bookings.request(BAKERY, write, OWNER, {});

    expect((await bookings.approve(first.id, ADMIN, null)).status).toBe('approved');
    expect((await bookings.reject(second.id, ADMIN, 'Too many loaves')).decisionNote).toBe(
      'Too many loaves',
    );
    expect(await rejection(() => bookings.approve(second.id, ADMIN, null))).toBe(
      'invalid_transition',
    );
    expect(await rejection(() => bookings.cancel(FLORIST, first.id, OWNER))).toBe('not_found');
    expect((await bookings.cancel(BAKERY, first.id, OWNER)).status).toBe('cancelled');
    expect(await rejection(() => bookings.cancel(BAKERY, first.id, OWNER))).toBe(
      'invalid_transition',
    );
    const audits = (await dataSource.query(
      `SELECT action FROM admin_audit WHERE entity_type = 'email_ad_booking' ORDER BY at, id`,
    )) as { action: string }[];
    expect(audits.map((row) => row.action)).toEqual([
      'ads.email_booking.approve',
      'ads.email_booking.reject',
    ]);
    expect((await bookings.list({ status: 'rejected', limit: 10, offset: 0 })).total).toBe(1);
    // The admin list routes answer these exactly (TASK-106n's console parses with them).
    expect(
      EmailAdBookingPageSchema.safeParse(
        await bookings.list({ status: null, limit: 10, offset: 0 }),
      ).success,
    ).toBe(true);
    expect(
      EmailAdSlotListSchema.safeParse({ items: await bookings.slots({ openOnly: false }) }).success,
    ).toBe(true);
  });
});

/* ------------------------------------------------------------- the fill */

describe('the fill', () => {
  it('suppresses premium members: they get no unit, and the slot’s day counts them', async () => {
    const slot = await openSlot();
    const campaignId = await campaign(BAKERY);
    live.set(campaignId, candidate(campaignId, BAKERY, PRODUCT, 'Fresh bread'));
    const booking = await approvedBooking(slot, campaignId, BAKERY, 100);
    premium.add(BOB);

    const result = await fill('send-1');
    expect(groupOf(result, BOB)?.ads).toEqual(NO_EMAIL_ADS);
    expect(groupOf(result, BOB)?.key).toBe('none');
    for (const userId of [ALICE, CAROL, DAN]) {
      const ads = groupOf(result, userId)?.ads as EmailAdsVariables;
      expect(ads.top).toMatchObject({ shown: true, headline: 'Fresh bread', cta: 'view' });
      expect(ads.bottom).toEqual({ shown: false });
    }
    const [day] = (await bookings.report(today(), today())).days;
    expect(day).toMatchObject({
      slotId: slot,
      considered: 4,
      filled: 3,
      suppressedPremium: 1,
      capped: 0,
      unfilled: 0,
    });
    expect((await emailStore.booking(booking))?.sends).toBe(3);
  });

  it('treats a plan that cannot be read as premium — fail toward showing less', async () => {
    const slot = await openSlot();
    const campaignId = await campaign(BAKERY);
    live.set(campaignId, candidate(campaignId, BAKERY, PRODUCT, 'Fresh bread'));
    await approvedBooking(slot, campaignId, BAKERY, 100);
    entitlementsDown = true;
    const result = await fill('send-1');
    expect(result.groups).toEqual([{ key: 'none', userIds: users.slice(0, 4), ads: NO_EMAIL_ADS }]);
  });

  it('caps a recipient across sends inside the window', async () => {
    const slot = await openSlot();
    const campaignId = await campaign(BAKERY);
    live.set(campaignId, candidate(campaignId, BAKERY, PRODUCT, 'Fresh bread'));
    const booking = await approvedBooking(slot, campaignId, BAKERY, 100);

    const first = await fill('send-1', [ALICE, BOB]);
    expect(groupOf(first, ALICE)?.key).not.toBe('none');
    // A second newsletter inside the window: Alice and Bob are capped, Carol is new.
    const second = await fill('send-2', [ALICE, BOB, CAROL]);
    expect(groupOf(second, ALICE)?.ads).toEqual(NO_EMAIL_ADS);
    expect(groupOf(second, BOB)?.ads).toEqual(NO_EMAIL_ADS);
    expect(groupOf(second, CAROL)?.key).not.toBe('none');
    expect((await emailStore.booking(booking))?.sends).toBe(3);
    const [day] = (await bookings.report(today(), today())).days;
    expect(day).toMatchObject({ considered: 5, filled: 3, capped: 2 });

    // Past the window, the cap has room again.
    await redis.zremrangebyscore(
      emailAdKeys.frequency((await memory.recipientKeys([ALICE])).get(ALICE)!),
      '-inf',
      '+inf',
    );
    expect(groupOf(await fill('send-3', [ALICE]), ALICE)?.key).not.toBe('none');
  });

  it('counts two slots in one email as two units, from two advertisers, against the cap', async () => {
    config.values.set('ads.email.frequency_cap', { maxAds: 2, windowDays: 7 });
    const top = await openSlot('top');
    const bottom = await openSlot('bottom');
    const bread = await campaign(BAKERY);
    const roses = await campaign(FLORIST, { headline: 'Roses' });
    live.set(bread, candidate(bread, BAKERY, PRODUCT, 'Fresh bread'));
    live.set(roses, candidate(roses, FLORIST, ROSES, 'Roses'));
    await approvedBooking(top, bread, BAKERY, 100);
    await approvedBooking(bottom, bread, BAKERY, 100);
    await approvedBooking(bottom, roses, FLORIST, 100);

    const first = await fill('send-1', [ALICE]);
    const ads = groupOf(first, ALICE)?.ads as EmailAdsVariables;
    expect(ads.top).toMatchObject({ shown: true, headline: 'Fresh bread' });
    // The bakery already holds the top: the bottom goes to another advertiser.
    expect(ads.bottom).toMatchObject({ shown: true, headline: 'Roses' });
    const second = await fill('send-2', [ALICE]);
    expect(groupOf(second, ALICE)?.ads).toEqual(NO_EMAIL_ADS);
  });

  it('answers a retried page the same groups and keys, and counts nothing twice', async () => {
    const slot = await openSlot();
    const campaignId = await campaign(BAKERY);
    live.set(campaignId, candidate(campaignId, BAKERY, PRODUCT, 'Fresh bread'));
    // Two sends left for three free members: the third is unfilled.
    const booking = await approvedBooking(slot, campaignId, BAKERY, 2);

    const first = await fill('send-1', [ALICE, BOB, CAROL]);
    expect(groupOf(first, CAROL)?.key).toBe('none');
    expect((await emailStore.booking(booking))?.sends).toBe(2);
    // The booking is exhausted now, and the retry still answers what was decided.
    const again = await fill('send-1', [ALICE, BOB, CAROL]);
    expect(again).toEqual(first);
    expect((await emailStore.booking(booking))?.sends).toBe(2);
    const sends = (await dataSource.query(
      `SELECT recipients FROM email_ad_sends WHERE booking_id = $1`,
      [booking],
    )) as { recipients: number }[];
    expect(sends).toEqual([{ recipients: 2 }]);
    const [day] = (await bookings.report(today(), today())).days;
    expect(day).toMatchObject({ considered: 3, filled: 2, unfilled: 1 });
  });

  it('never sends a booking past its allowance when two pages fill it at once', async () => {
    const slot = await openSlot();
    const campaignId = await campaign(BAKERY);
    live.set(campaignId, candidate(campaignId, BAKERY, PRODUCT, 'Fresh bread'));
    const booking = await approvedBooking(slot, campaignId, BAKERY, 3);
    // An atomic grant: never more than is left, nothing once it is gone.
    expect(await emailStore.grant(booking, 2, new Date())).toBe(2);
    expect(await emailStore.grant(booking, 5, new Date())).toBe(1);
    expect(await emailStore.grant(booking, 1, new Date())).toBe(0);

    const other = await approvedBooking(
      slot,
      await campaign(FLORIST, { headline: 'Roses' }),
      FLORIST,
      3,
    );
    const rosesCampaign = (await emailStore.booking(other))!.campaignId;
    live.clear();
    live.set(rosesCampaign, candidate(rosesCampaign, FLORIST, ROSES, 'Roses'));
    // Both pages read three sends left before either takes any.
    const [a, b] = await Promise.all([fill('page-a', [ALICE, BOB]), fill('page-b', [CAROL, DAN])]);
    const given = [a, b].flatMap((result) =>
      result.groups.filter((group) => group.key !== 'none').flatMap((group) => group.userIds),
    );
    expect(given.length).toBeLessThanOrEqual(3);
    expect((await emailStore.booking(other))?.sends).toBe(given.length);
    const recorded = (await dataSource.query(
      `SELECT COALESCE(sum(recipients), 0)::int AS n FROM email_ad_sends WHERE booking_id = $1`,
      [other],
    )) as { n: number }[];
    expect(recorded[0]?.n).toBe(given.length);
  });

  it('fills nothing, and remembers so, when the cap is unset, the switch is off or nothing runs', async () => {
    const slot = await openSlot();
    const campaignId = await campaign(BAKERY);
    await approvedBooking(slot, campaignId, BAKERY, 100);
    // The campaign is not live (paused, past due…): nothing runs.
    expect((await fill('send-0')).groups.map((group) => group.key)).toEqual(['none']);
    live.set(campaignId, candidate(campaignId, BAKERY, PRODUCT, 'Fresh bread'));

    config.values.delete('ads.email.frequency_cap');
    expect((await fill('send-1')).groups.map((group) => group.key)).toEqual(['none']);
    config.values.set('ads.email.frequency_cap', { maxAds: 1, windowDays: 7 });
    // The page decided "nobody": its retry decides the same even now the cap is set.
    expect((await fill('send-1')).groups.map((group) => group.key)).toEqual(['none']);

    flags.off.add('email_ads');
    expect((await fill('send-2')).groups.map((group) => group.key)).toEqual(['none']);
    flags.off.clear();
    expect(
      (
        await filler.unitsFor({
          templateKey: 'account.verification',
          sendKey: 'x',
          userIds: [ALICE],
          country: 'GB',
        })
      ).groups[0]?.key,
    ).toBe('none');
    expect((await fill('send-3')).groups.some((group) => group.key !== 'none')).toBe(true);
  });

  it('links to the subject on JEIGER with a token that names a group, counted once per viewer', async () => {
    const slot = await openSlot();
    const campaignId = await campaign(BAKERY);
    live.set(campaignId, candidate(campaignId, BAKERY, PRODUCT, 'Fresh bread'));
    const booking = await approvedBooking(slot, campaignId, BAKERY, 100);
    const ads = groupOf(await fill('send-1', [ALICE, BOB]), ALICE)?.ads as EmailAdsVariables;
    if (!ads.top.shown) throw new Error('expected a unit');
    const url = new URL(ads.top.url);
    expect(`${url.origin}${url.pathname}`).toBe(`https://jeiger.com/products/${PRODUCT}`);
    const token = url.searchParams.get(EMAIL_AD_CLICK_PARAM)!;
    // Alice and Bob share the group's token: it says which send, never who.
    const bobs = groupOf(await fill('send-1', [ALICE, BOB]), BOB)?.ads as EmailAdsVariables;
    expect(bobs.top).toEqual(ads.top);

    await bookings.click(token, { ip: '203.0.113.1', userAgent: 'mail' });
    await bookings.click(token, { ip: '203.0.113.1', userAgent: 'mail' });
    await bookings.click(token, { ip: '203.0.113.2', userAgent: 'mail' });
    await bookings.click(id(999), { ip: '203.0.113.3', userAgent: 'mail' });
    expect((await emailStore.booking(booking))?.clicks).toBe(2);
    expect((await bookings.reportOf(BAKERY, booking)).days).toEqual([
      { day: today(), sends: 2, clicks: 2 },
    ]);
    expect((await bookings.report(today(), today())).days[0]?.clicks).toBe(2);
  });

  it('forgets a person: their window goes, the rows keep what happened', async () => {
    await emailPrice(2500);
    const slot = await openSlot();
    const campaignId = await campaign(BAKERY);
    live.set(campaignId, candidate(campaignId, BAKERY, PRODUCT, 'Fresh bread'));
    const booked = await bookings.request(
      BAKERY,
      { slotId: slot, campaignId, startsOn: today(), endsOn: today(), maxSends: 1000 },
      OWNER,
      {},
    );
    await bookings.approve(booked.id, ADMIN, null);
    await fill('send-1', [ALICE]);
    const key = (await memory.recipientKeys([ALICE])).get(ALICE)!;
    expect(await redis.exists(emailAdKeys.frequency(key))).toBe(1);
    expect(await memory.forget(ALICE)).toBe(1);
    expect(await redis.exists(emailAdKeys.frequency(key))).toBe(0);

    expect((await emailStore.requestedBy(OWNER)).map((row) => row.id)).toEqual([booked.id]);
    expect(await emailStore.forgetPerson(OWNER)).toBe(1);
    expect(await emailStore.forgetPerson(ADMIN)).toBe(2);
    const row = await emailStore.booking(booked.id);
    expect([row?.requestedBy, row?.decidedBy, row?.status]).toEqual([null, null, 'approved']);
  });
});

/* ------------------------------------------------------------ syndication */

class FakeAdapter implements AdNetworkAdapter {
  readonly key = 'acme';
  readonly upserts: SyndicatedCampaign[] = [];
  readonly withdrawn: string[] = [];
  failing = false;
  delivery: unknown[] = [];

  async upsert(syndicated: SyndicatedCampaign) {
    if (this.failing) throw new Error('acme is down');
    this.upserts.push(syndicated);
    return { externalRef: `acme-${syndicated.campaignId}` };
  }

  async withdraw(externalRef: string) {
    this.withdrawn.push(externalRef);
  }

  async report() {
    return this.delivery;
  }
}

describe('syndication', () => {
  async function activeNetwork(adapter: FakeAdapter) {
    const network = await syndication.createNetwork(
      { key: 'acme_ads', name: 'Acme', adapter: 'acme' },
      ADMIN,
    );
    expect(await rejection(() => syndication.activateNetwork(network.id, ADMIN))).toBe(
      'no_adapter',
    );
    registry.register(adapter);
    return syndication.activateNetwork(network.id, ADMIN);
  }

  it('keeps networks: a draft, no activation without its adapter, retired for good, audited', async () => {
    const adapter = new FakeAdapter();
    const network = await activeNetwork(adapter);
    expect(network).toMatchObject({ status: 'active', adapterRegistered: true });
    expect(
      await rejection(() =>
        syndication.createNetwork({ key: 'acme_ads', name: 'Again', adapter: 'acme' }, ADMIN),
      ),
    ).toBe('network_key_taken');
    expect(
      await rejection(() => syndication.updateNetwork(network.id, { adapter: 'other' }, ADMIN)),
    ).toBe('invalid_transition');
    expect((await syndication.retireNetwork(network.id, ADMIN)).status).toBe('retired');
    expect(await rejection(() => syndication.activateNetwork(network.id, ADMIN))).toBe(
      'invalid_transition',
    );
    expect((await syndication.listNetworks()).adapters).toEqual(['acme']);
    const audits = (await dataSource.query(
      `SELECT action FROM admin_audit WHERE entity_type = 'ad_network' ORDER BY at, id`,
    )) as { action: string }[];
    expect(audits.map((row) => row.action)).toEqual([
      'ads.network.create',
      'ads.network.activate',
      'ads.network.retire',
    ]);
  });

  it('syncs an opted-in live campaign once, and withdraws it when anything stops wanting it', async () => {
    const adapter = new FakeAdapter();
    await activeNetwork(adapter);
    const campaignId = await campaign(BAKERY);
    live.set(campaignId, candidate(campaignId, BAKERY, PRODUCT, 'Fresh bread'));

    flags.off.add('ads_syndication');
    expect(await rejection(() => syndication.optIn(BAKERY, campaignId, OWNER, {}))).toBe(
      'syndication_unavailable',
    );
    flags.off.clear();
    expect(await rejection(() => syndication.optIn(FLORIST, campaignId, OWNER, {}))).toBe(
      'not_found',
    );
    const done = await campaign(BAKERY, { status: 'completed' });
    expect(await rejection(() => syndication.optIn(BAKERY, done, OWNER, {}))).toBe(
      'campaign_not_eligible',
    );
    expect((await syndication.optIn(BAKERY, campaignId, OWNER, {})).optedIn).toBe(true);

    const now = new Date();
    expect(await syndication.sweep(now, 50)).toEqual({ synced: 1, withdrawn: 0, failed: 0 });
    expect(adapter.upserts[0]).toMatchObject({
      campaignId,
      destinationUrl: `https://jeiger.com/products/${PRODUCT}`,
      dailyBudgetMinor: 2000,
      currency: 'GBP',
      region: 'GB',
    });
    expect(await syndication.sweep(now, 50)).toEqual({ synced: 0, withdrawn: 0, failed: 0 });

    // The switch goes off: everything at a network is withdrawn.
    flags.off.add('ads_syndication');
    expect(await syndication.sweep(now, 50)).toEqual({ synced: 0, withdrawn: 1, failed: 0 });
    expect(adapter.withdrawn).toEqual([`acme-${campaignId}`]);
    flags.off.clear();
    expect(await syndication.sweep(now, 50)).toEqual({ synced: 1, withdrawn: 0, failed: 0 });

    // The business withdraws (never gated, even with the switch off).
    flags.off.add('ads_syndication');
    const reach = await syndication.withdraw(BAKERY, campaignId, OWNER, {});
    expect([reach.optedIn, reach.available]).toEqual([false, false]);
    flags.off.clear();
    expect(await syndication.sweep(now, 50)).toEqual({ synced: 0, withdrawn: 1, failed: 0 });

    // Opting in again, then the campaign stops running.
    await syndication.optIn(BAKERY, campaignId, OWNER, {});
    expect((await syndication.sweep(now, 50)).synced).toBe(1);
    live.delete(campaignId);
    expect((await syndication.sweep(now, 50)).withdrawn).toBe(1);
  });

  it('records a failed sync and retries it only after the gap', async () => {
    const adapter = new FakeAdapter();
    await activeNetwork(adapter);
    const campaignId = await campaign(BAKERY);
    live.set(campaignId, candidate(campaignId, BAKERY, PRODUCT, 'Fresh bread'));
    await syndication.optIn(BAKERY, campaignId, OWNER, {});
    adapter.failing = true;
    const now = new Date();
    expect(await syndication.sweep(now, 50)).toEqual({ synced: 0, withdrawn: 0, failed: 1 });
    expect((await syndication.reachOf(BAKERY, campaignId, {})).networks[0]?.status).toBe('failed');
    adapter.failing = false;
    expect(await syndication.sweep(new Date(now.getTime() + 60_000), 50)).toEqual({
      synced: 0,
      withdrawn: 0,
      failed: 0,
    });
    expect(await syndication.sweep(new Date(Date.now() + 61 * 60_000), 50)).toEqual({
      synced: 1,
      withdrawn: 0,
      failed: 0,
    });
  });

  it('fixes each network’s share of a day once, restates figures under it, and refuses junk', async () => {
    const adapter = new FakeAdapter();
    const network = await activeNetwork(adapter);
    const campaignId = await campaign(BAKERY);
    live.set(campaignId, candidate(campaignId, BAKERY, PRODUCT, 'Fresh bread'));
    await syndication.optIn(BAKERY, campaignId, OWNER, {});
    const yesterday = new Date(Date.now() - DAY_MS);
    await syndication.sweep(yesterday, 50);
    await dataSource.query(`UPDATE ad_syndications SET synced_at = $1`, [
      new Date(yesterday.getTime() - 3_600_000),
    ]);
    await dataSource.query(
      `INSERT INTO fee_schedule (stream, region, partner_id, effective_date, fee_type, value, currency)
       VALUES ('ad_syndication_share', 'GB', $1, '2026-01-01', 'pct', 3000, 'GBP')`,
      [network.id],
    );
    const ref = `acme-${campaignId}`;
    adapter.delivery = [
      { externalRef: ref, impressions: 1000, clicks: 12, grossMinor: 10_000, currency: 'GBP' },
      { externalRef: 'nobody-asked', impressions: 1, clicks: 0, grossMinor: 5, currency: 'GBP' },
      { externalRef: ref, impressions: -1, clicks: 0, grossMinor: 5, currency: 'GBP' },
      { externalRef: ref, impressions: 1, clicks: 0, grossMinor: 5, currency: 'EUR' },
      'garbage',
    ];
    expect(await syndication.ingest(new Date())).toEqual({ networks: 1, days: 1, skipped: 4 });
    const day = yesterday.toISOString().slice(0, 10);
    let report = await syndication.report(day, day, null);
    expect(report.rows).toEqual([
      {
        day,
        networkId: network.id,
        networkName: 'Acme',
        currency: 'GBP',
        campaigns: 1,
        impressions: 1000,
        clicks: 12,
        grossMinor: 10_000,
        networkShareMinor: 3000,
        netMinor: 7000,
        unpriced: 0,
      },
    ]);

    // A new rate, then a restatement: the figures move, the share keeps its terms.
    await dataSource.query(
      `UPDATE fee_schedule SET active = false WHERE stream = 'ad_syndication_share'`,
    );
    adapter.delivery = [
      { externalRef: ref, impressions: 1200, clicks: 15, grossMinor: 12_000, currency: 'GBP' },
    ];
    await syndication.ingest(new Date());
    report = await syndication.report(day, day, network.id);
    expect(report.rows[0]).toMatchObject({
      grossMinor: 12_000,
      networkShareMinor: 3600,
      netMinor: 8400,
    });

    // The business sees delivery and spend, never the share.
    const reach = await syndication.reachOf(BAKERY, campaignId, {});
    expect(reach.days).toEqual([
      { day, networkId: network.id, impressions: 1200, clicks: 15, spendMinor: 12_000 },
    ]);
    expect(JSON.stringify(reach)).not.toContain('Share');
  });

  it('reports a day with no share row as unpriced, and forgets who opted in', async () => {
    const adapter = new FakeAdapter();
    await activeNetwork(adapter);
    const campaignId = await campaign(BAKERY);
    live.set(campaignId, candidate(campaignId, BAKERY, PRODUCT, 'Fresh bread'));
    await syndication.optIn(BAKERY, campaignId, OWNER, {});
    const yesterday = new Date(Date.now() - DAY_MS);
    await syndication.sweep(yesterday, 50);
    await dataSource.query(`UPDATE ad_syndications SET synced_at = $1`, [
      new Date(yesterday.getTime() - 3_600_000),
    ]);
    adapter.delivery = [
      {
        externalRef: `acme-${campaignId}`,
        impressions: 10,
        clicks: 1,
        grossMinor: 500,
        currency: 'GBP',
      },
    ];
    await syndication.ingest(new Date());
    const day = yesterday.toISOString().slice(0, 10);
    expect((await syndication.report(day, day, null)).rows[0]).toMatchObject({
      grossMinor: 500,
      networkShareMinor: 0,
      netMinor: 500,
      unpriced: 1,
    });

    expect((await syndicationStore.optInsBy(OWNER)).map((row) => row.campaignId)).toEqual([
      campaignId,
    ]);
    expect(await syndicationStore.forgetPerson(OWNER)).toBe(1);
    expect(await syndicationStore.forgetPerson(ADMIN)).toBe(1);
    expect((await syndicationStore.optIn(campaignId))?.optedInBy).toBeNull();
  });
});
