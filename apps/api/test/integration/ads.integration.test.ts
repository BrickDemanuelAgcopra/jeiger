/* oxlint-disable no-await-in-loop -- steps here run in the order the assertions depend on. */
/**
 * Advertising end to end against PostgreSQL and Redis (P79 · `ADS-1`,
 * `ADS-2`; PDD §13 "Ad auction"; ADR-087).
 *
 * The acceptance criteria, on the real tables, the real counters and the real
 * ledger: a campaign is **priced** (budget bounds, the `fee_schedule` floor,
 * a billable advertiser) before it may spend; the **auction** serves through
 * the cached campaign state; **pacing** stops a campaign at its Redis budget;
 * an **ad-free** viewer gets nothing; clicks are **billed or filtered**; the
 * counters **flush** into the report; the daily run **invoices** completed
 * days once, a decline makes the advertiser **past due** (and unserved) until
 * it pays through the real webhook path; and a **promotion** is bought, paid,
 * reviewed and served ahead of a bid.
 *
 * What is faked is what belongs to other modules or the outside: the
 * subject/ownership port, Stripe (`FakeStripeGateway`), the billing member's
 * saved card, flags, `can()`, the notification engine and the event bus.
 */

import { randomUUID } from 'node:crypto';

import { Redis } from 'ioredis';
import { Stripe } from 'stripe';
import { DataSource } from 'typeorm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { AdCampaignWrite, DomainEventEnvelope } from '@jeiger/contracts';

import { dataSourceOptionsFrom } from '../../src/infra/database/data-source.options.js';
import { CreateConfigAndAdminAudit1789000000000 } from '../../src/migrations/1789000000000-CreateConfigAndAdminAudit.js';
import { CreatePlansAndQuotas1789000700000 } from '../../src/migrations/1789000700000-CreatePlansAndQuotas.js';
import { ListingUserSubscriptions1789019300000 } from '../../src/migrations/1789019300000-ListingUserSubscriptions.js';
import { CreateCommerceTables1789001900000 } from '../../src/migrations/1789001900000-CreateCommerceTables.js';
import { TransactionAttribution1789008500000 } from '../../src/migrations/1789008500000-TransactionAttribution.js';
import { TransactionBrand1789011610000 } from '../../src/migrations/1789011610000-TransactionBrand.js';
import { StoreBilling1789005900000 } from '../../src/migrations/1789005900000-StoreBilling.js';
import { LifetimePlans1789008600000 } from '../../src/migrations/1789008600000-LifetimePlans.js';
import { PriceBooks1789008700000 } from '../../src/migrations/1789008700000-PriceBooks.js';
import { OrganizerPlanPricing1789008800000 } from '../../src/migrations/1789008800000-OrganizerPlanPricing.js';
import { OrganizerSubscriptionQuantity1789008810000 } from '../../src/migrations/1789008810000-OrganizerSubscriptionQuantity.js';
import { ListingBillingSubscriptions1789019310000 } from '../../src/migrations/1789019310000-ListingBillingSubscriptions.js';
import { CreateAds1789006000000 } from '../../src/migrations/1789006000000-CreateAds.js';
import { AdInvoiceSplit1789008940000 } from '../../src/migrations/1789008940000-AdInvoiceSplit.js';
import { AdsFeeStreams1789006010000 } from '../../src/migrations/1789006010000-AdsFeeStreams.js';
import { OrganizerEventBoost1789007300000 } from '../../src/migrations/1789007300000-OrganizerEventBoost.js';
import { EnterpriseAds1789010100000 } from '../../src/migrations/1789010100000-EnterpriseAds.js';
import { AdsOfflineAttribution1789010200000 } from '../../src/migrations/1789010200000-AdsOfflineAttribution.js';
import { AdAudiencesAndCreatives1789010300000 } from '../../src/migrations/1789010300000-AdAudiencesAndCreatives.js';
import { SyndicatedEmailAds1789011100000 } from '../../src/migrations/1789011100000-SyndicatedEmailAds.js';
import { AdChannelInvoicing1789011400000 } from '../../src/migrations/1789011400000-AdChannelInvoicing.js';
import { AdCredits1789018900000 } from '../../src/migrations/1789018900000-AdCredits.js';
import { AdReviewReason1789019000000 } from '../../src/migrations/1789019000000-AdReviewReason.js';
import { AdsAnnouncer } from '../../src/modules/ads/ads.announcer.js';
import { AdsRejectedError } from '../../src/modules/ads/ads.errors.js';
import { AdsEventListener } from '../../src/modules/ads/ads.listener.js';
import { AdsStore } from '../../src/modules/ads/ads.store.js';
import { EnterpriseAdsStore } from '../../src/modules/ads/enterprise/enterprise-ads.store.js';
import { AdCreditService } from '../../src/modules/ads/billing/ad-credit.service.js';
import { AdInvoiceService } from '../../src/modules/ads/billing/ad-invoice.service.js';
import { AdPricingService } from '../../src/modules/ads/campaigns/ad-pricing.service.js';
import { AdvertiserService } from '../../src/modules/ads/campaigns/advertiser.service.js';
import { CampaignService } from '../../src/modules/ads/campaigns/campaign.service.js';
import { PromotionService } from '../../src/modules/ads/promotions/promotion.service.js';
import { AdCandidateCache } from '../../src/modules/ads/serving/ad-candidate.cache.js';
import { AdCountersService } from '../../src/modules/ads/serving/ad-counters.service.js';
import { AdServer } from '../../src/modules/ads/serving/ad-server.service.js';
import { ClickService } from '../../src/modules/ads/serving/click.service.js';
import type { SponsoredUnitsRequest } from '../../src/modules/ads/serving/sponsored-units.port.js';
import { ViewerKeysService } from '../../src/modules/ads/serving/viewer-keys.service.js';
import { AdStatsService } from '../../src/modules/ads/stats/ad-stats.service.js';
import { AdBillingService } from '../../src/modules/commerce/ad-billing/ad-billing.service.js';
import { AdPaymentAnnouncer } from '../../src/modules/commerce/ad-billing/ad-payment.announcer.js';
import { WebhookEventRow } from '../../src/modules/commerce/entities/commerce-ops.entity.js';
import { TransactionRow } from '../../src/modules/commerce/entities/transaction.entity.js';
import { LedgerService } from '../../src/modules/commerce/ledger/ledger.service.js';
import { LedgerStore } from '../../src/modules/commerce/ledger/ledger.store.js';
import { RefundService } from '../../src/modules/commerce/refunds/refund.service.js';
import { PaymentIntentWebhookHandler } from '../../src/modules/commerce/webhooks/handlers/payment-intent.handler.js';
import { WebhookDispatcherService } from '../../src/modules/commerce/webhooks/webhook-dispatcher.service.js';
import { WebhookLogStore } from '../../src/modules/commerce/webhooks/webhook-log.store.js';
import { AuditService } from '../../src/modules/config/audit.service.js';
import { FeeScheduleRowEntity } from '../../src/modules/monetization/entities/fee-schedule.entity.js';
import { FeeResolverService } from '../../src/modules/monetization/fees/fee-resolver.service.js';
import { FeeStore } from '../../src/modules/monetization/fees/fee.store.js';
import {
  FakeEntitlements,
  FakeFlags,
  WEIGHTS,
  fakeConfig,
  openInventory,
} from '../modules/ads/support/ads-fakes.js';
import {
  FakeStripeGateway,
  TEST_WEBHOOK_SECRET,
  signedStripeDelivery,
  stripeEvent,
} from '../modules/commerce/support/commerce-fakes.js';
import {
  attributedLedger,
  expectEveryTransactionAttributed,
} from '../support/ledger-attribution.js';

const env = {
  DATABASE_URL: process.env['DATABASE_URL'] ?? '',
  DATABASE_POOL_MAX: 20,
  OTEL_SERVICE_NAME: 'jeiger-api-integration',
};

const BAKERY = '79797979-aaaa-4aaa-8aaa-797979797901';
const FLORIST = '79797979-bbbb-4bbb-8bbb-797979797902';
const OWNER = '79797979-cccc-4ccc-8ccc-797979797903';
const ADMIN = '79797979-dddd-4ddd-8ddd-797979797904';
const VIEWER = '79797979-eeee-4eee-8eee-797979797905';
const CAKE = '79797979-1111-4111-8111-797979797906';
const ROSES = '79797979-2222-4222-8222-797979797907';
// P87a: a person and the event they organize, which no business hosts.
const ORGANIZER = '79797979-3333-4333-8333-797979797908';
const ORGANIZED_EVENT = '79797979-4444-4444-8444-797979797909';

// Noon in London on the day the ads run; the billing run is the next afternoon.
const SERVED_AT = new Date('2026-09-18T11:00:00Z');
const BILLED_AT = new Date('2026-09-19T15:00:00Z');

let dataSource: DataSource;
let redis: Redis;
let store: AdsStore;
let stripe: FakeStripeGateway;
let config: ReturnType<typeof fakeConfig>;
let flags: FakeFlags;
let entitlements: FakeEntitlements;
let campaigns: CampaignService;
let advertisers: AdvertiserService;
let promotions: PromotionService;
let invoices: AdInvoiceService;
let credits: AdCreditService;
let stats: AdStatsService;
let cache: AdCandidateCache;
let server: AdServer;
let clicks: ClickService;
let listener: AdsEventListener;
let ledger: LedgerService;
let dispatcher: WebhookDispatcherService;
let published: DomainEventEnvelope[];
let triggers: { templateKey: string; recipients: unknown }[];
let savedCards: Set<string>;

const OWNERS: Record<string, string> = { [CAKE]: BAKERY, [ROSES]: FLORIST };

function write(overrides: Partial<AdCampaignWrite> = {}): AdCampaignWrite {
  return {
    name: 'Autumn cakes',
    objective: 'traffic',
    subject: { type: 'product', id: CAKE },
    placements: ['home_masonry', 'search'],
    targeting: {
      countries: [],
      locationIds: [],
      keywords: [],
      categoryIds: [],
      interests: [],
      platforms: [],
    },
    bidModel: 'cpm',
    bidMinor: 200,
    dailyBudgetMinor: 1000,
    pacing: 'asap',
    limits: { impressionsPerDay: null, clicksPerDay: null },
    creative: { headline: 'Fresh every morning', cta: 'shop' },
    ...overrides,
  };
}

function serveRequest(overrides: Partial<SponsoredUnitsRequest> = {}): SponsoredUnitsRequest {
  return {
    placement: 'home_masonry',
    viewer: { userId: VIEWER, entitlement: { userId: VIEWER }, flags: {} },
    facts: { country: 'GB' },
    client: { ip: '203.0.113.20', userAgent: 'integration' },
    now: SERVED_AT,
    ...overrides,
  };
}

async function feeRow(stream: 'ad_cpc' | 'ad_cpm', min: number | null, max: number | null) {
  await dataSource.query(
    `INSERT INTO fee_schedule (stream, region, effective_date, fee_type, value, currency, min, max)
     VALUES ($1, 'GB', '2026-01-01', 'pct', 10000, 'GBP', $2, $3)`,
    [stream, min, max],
  );
}

/** A campaign of the bakery's, submitted and approved. */
async function liveCampaign(overrides: Partial<AdCampaignWrite> = {}, businessId = BAKERY) {
  const draft = await campaigns.create(businessId, OWNER, write(overrides));
  await campaigns.submit(businessId, draft.id, OWNER);
  await campaigns.review(draft.id, ADMIN, true, null);
  cache.invalidate();
  return draft.id;
}

/** Deliver a signed `payment_intent.*` for a transaction, and hand what was published to the listener. */
async function deliverPayment(transactionId: string, type: string) {
  const row = await ledger.findById(transactionId);
  const created = stripe.calls.find(
    (call) =>
      call.method === 'createPaymentIntent' &&
      (call.args as { metadata?: Record<string, string> }).metadata?.['jeiger_transaction_id'] ===
        transactionId,
  );
  const metadata =
    created === undefined
      ? {}
      : ((created.args as { metadata?: Record<string, string> }).metadata ?? {});
  const { body, signature } = signedStripeDelivery(
    stripeEvent(type, { id: row?.providerRef, metadata }, { id: `evt_${randomUUID()}` }),
  );
  const verified = Stripe.webhooks.constructEvent(body, signature, TEST_WEBHOOK_SECRET);
  const before = published.length;
  await dispatcher.dispatch({
    id: verified.id,
    type: verified.type,
    payload: verified as unknown as Record<string, unknown>,
  });
  for (const envelope of published.slice(before)) {
    if (envelope.name === 'ad.payment.updated') await listener.onPayment(envelope);
  }
}

beforeAll(async () => {
  dataSource = new DataSource(dataSourceOptionsFrom(env));
  await dataSource.initialize();
  await dataSource.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public');
  const runner = dataSource.createQueryRunner();
  for (const Migration of [
    CreateConfigAndAdminAudit1789000000000,
    CreatePlansAndQuotas1789000700000,
    ListingUserSubscriptions1789019300000,
    CreateCommerceTables1789001900000,
    AdsFeeStreams1789006010000,
    CreateAds1789006000000,
    // TASK-092h · an invoice's CPC/CPM and per-market split, written when it is raised.
    AdInvoiceSplit1789008940000,
    OrganizerEventBoost1789007300000,
    // P101c · the third owner and the invoice's organization columns the stores now read.
    EnterpriseAds1789010100000,
    // TASK-101d, TASK-101g · the columns `AdsStore` has written since (`audience_id`…);
    // this list had drifted from them (found at TASK-102b).
    AdsOfflineAttribution1789010200000,
    AdAudiencesAndCreatives1789010300000,
    // P92a · `partner_id`, `billing_subscriptions.region`, attribution frozen.
    TransactionAttribution1789008500000,
    // TASK-107b · `transactions.brand_id`, which `TransactionRow` declares.
    TransactionBrand1789011610000,
    // TASK-092b · `auto_renew`, which the perpetual CHECK names.
    StoreBilling1789005900000,
    // TASK-092b · `perpetual`, `purchase_transaction_id`, the 3- and 6-month intervals.
    LifetimePlans1789008600000,
    // TASK-092c · `plan_prices`, `price_tests`, the sale's price row and test variant.
    PriceBooks1789008700000,
    OrganizerPlanPricing1789008800000,
    OrganizerSubscriptionQuantity1789008810000,
    ListingBillingSubscriptions1789019310000,
    // TASK-106k · the nightly invoice reads email send groups and syndicated days, and
    // claims them by line.
    SyndicatedEmailAds1789011100000,
    AdChannelInvoicing1789011400000,
    // TASK-318 · the credit ledger and the invoice's credit column.
    AdCredits1789018900000,
    // TASK-319 · `ad_campaigns.review_reason`.
    AdReviewReason1789019000000,
  ]) {
    await new Migration().up(runner);
  }
  await runner.release();
  redis = new Redis(process.env['REDIS_URL'] ?? 'redis://localhost:6379');
}, 120_000);

// P92a · TASK-092a's acceptance: every row a test left is attributed.
afterEach(async () => {
  await expectEveryTransactionAttributed(dataSource);
});

afterAll(async () => {
  redis?.disconnect();
  if (dataSource?.isInitialized) await dataSource.destroy();
});

beforeEach(async () => {
  await redis.flushdb();
  for (const table of ['ad_campaign_transitions', 'transactions', 'admin_audit']) {
    await dataSource.query(`ALTER TABLE ${table} DISABLE TRIGGER USER`);
  }
  await dataSource.query(
    `TRUNCATE ad_daily_stats, ad_invoices, ad_campaign_transitions, ad_campaigns, ad_package_prices,
              ad_packages, advertisers, webhook_events, transactions, fee_schedule, admin_audit,
              billing_profiles CASCADE`,
  );
  for (const table of ['ad_campaign_transitions', 'transactions', 'admin_audit']) {
    await dataSource.query(`ALTER TABLE ${table} ENABLE TRIGGER USER`);
  }

  published = [];
  triggers = [];
  savedCards = new Set([OWNER]);
  stripe = new FakeStripeGateway();
  config = fakeConfig({
    'ads.weights': WEIGHTS,
    'ads.inventory': openInventory('home_masonry', 1),
    'ads.budget_limits': { currency: 'GBP', minDailyMinor: 100, maxDailyMinor: 100_000 },
    'locale.default_currency': 'GBP',
  });
  flags = new FakeFlags();
  entitlements = new FakeEntitlements();

  const fees = new FeeResolverService(
    new FeeStore(dataSource.getRepository(FeeScheduleRowEntity)),
    config as never,
  );
  const ledgerStore = new LedgerStore(dataSource.getRepository(TransactionRow), dataSource);
  ledger = attributedLedger(dataSource, ledgerStore, fees);
  const audit = new AuditService(dataSource);
  const refunds = new RefundService(ledger, ledgerStore, config as never, audit, stripe);
  const billingMember = {
    assertNotFrozen: async () => undefined,
    ensureCustomer: async (userId: string) => `cus_${userId.slice(0, 8)}`,
    defaultMethodProviderId: async (userId: string) => (savedCards.has(userId) ? 'pm_saved' : null),
    providerIdFor: async (userId: string, methodId: string) =>
      savedCards.has(userId) ? `pm_${methodId.slice(0, 8)}` : null,
  };
  const adBilling = new AdBillingService(billingMember as never, ledger, refunds, stripe);
  const events = {
    publish: async (event: Omit<DomainEventEnvelope, 'id' | 'occurredAt' | 'version'>) => {
      const envelope = {
        ...event,
        id: randomUUID(),
        version: 1,
        occurredAt: new Date().toISOString(),
      } as DomainEventEnvelope;
      published.push(envelope);
      return { envelope, streamId: '1-0' };
    },
  };
  const notifications = {
    trigger: async (trigger: { templateKey: string; recipients: unknown }) => {
      triggers.push(trigger);
      return { notificationId: randomUUID(), enqueued: 1 };
    },
  };
  const businesses = {
    get: async (id: string) => ({ id, name: id === BAKERY ? 'The Bakery' : 'Florist' }),
  };
  const subjects = {
    assertOwned: async (businessId: string, subject: { id: string }) => {
      if (OWNERS[subject.id] === undefined)
        throw new AdsRejectedError('not_found', 'No such thing.');
      if (OWNERS[subject.id] !== businessId) {
        throw new AdsRejectedError('subject_not_owned', 'Not yours.');
      }
    },
    assertImage: async () => undefined,
    placeOf: async () => ({ region: 'GB', timezone: 'Europe/London' }),
    // P87a: the event's organizer, and nobody else.
    assertOrganizerOwned: async (userId: string, eventId: string) => {
      if (eventId !== ORGANIZED_EVENT) throw new AdsRejectedError('not_found', 'No such event.');
      if (userId !== ORGANIZER) throw new AdsRejectedError('subject_not_owned', 'Not yours.');
      return { eventId, organizerUserId: ORGANIZER, timezone: 'Europe/London' };
    },
    liveSubjects: async (list: readonly { type: string; id: string }[]) =>
      new Set(list.map((subject) => `${subject.type}:${subject.id}`)),
  };
  const rbac = { can: async () => true, grantsOf: async () => [] };

  store = new AdsStore(dataSource);
  const announcer = new AdsAnnouncer(
    events as never,
    notifications as never,
    businesses as never,
    config as never,
  );
  const pricing = new AdPricingService(config as never, fees);
  advertisers = new AdvertiserService(store, rbac as never, adBilling);
  campaigns = new CampaignService(
    store,
    subjects as never,
    pricing,
    advertisers,
    announcer,
    audit,
    config as never,
    adBilling,
  );
  promotions = new PromotionService(
    store,
    subjects as never,
    announcer,
    config as never,
    flags as never,
    adBilling,
  );
  invoices = new AdInvoiceService(
    store,
    announcer,
    adBilling,
    new EnterpriseAdsStore(dataSource),
    // TASK-318 · `ads.card_retry_days`, which ships empty.
    config as never,
  );
  credits = new AdCreditService(store, audit);
  const counters = new AdCountersService(redis);
  const viewers = new ViewerKeysService(counters);
  stats = new AdStatsService(store, counters);
  cache = new AdCandidateCache(store, subjects as never, pricing, config as never);
  server = new AdServer(
    cache,
    counters,
    viewers,
    flags as never,
    entitlements as never,
    config as never,
  );
  clicks = new ClickService(counters, viewers, rbac as never, config as never);
  listener = new AdsEventListener(invoices, promotions, counters, config as never);

  const noop = { handle: async () => undefined };
  dispatcher = new WebhookDispatcherService(
    new WebhookLogStore(dataSource.getRepository(WebhookEventRow)),
    noop as never,
    noop as never,
    new PaymentIntentWebhookHandler(
      ledger,
      { fulfil: async () => false } as never,
      {} as never,
      {} as never,
      new AdPaymentAnnouncer(events as never),
      // P86b: the ticket announcer, which an advertising row never reaches.
      { announce: async () => undefined } as never,
      // P91b: the API invoice announcer — it ignores every row that is not an API invoice.
      { announce: async () => undefined } as never,
      // TASK-092b: the lifetime fulfiller; it ignores every row that is not a lifetime sale.
      { fulfil: async () => null, isLifetimeSale: async () => false } as never,
      {
        fulfil: async () => false,
        reconcile: async () => 0,
        revokeAll: async () => 0,
        packForStoreProduct: async () => null,
      } as never,
      { announce: async () => undefined } as never,
      // P103b: the donation announcer, which ignores every row that is not a donation.
      { announce: async () => undefined } as never,
      // P106b: the partner statement announcer, which ignores every row that is not a statement.
      { announce: async () => undefined } as never,
      { announce: async () => undefined } as never,
      { announce: async () => undefined } as never,
      { announce: async () => undefined } as never,
    ),
    noop as never,
    { handleAccountUpdated: async () => undefined, handlePayout: async () => undefined } as never,
  );
});

describe('a campaign is priced before it may spend', () => {
  it('refuses to submit without a billing member, a card, a budget in bounds and a bid over the floor', async () => {
    await feeRow('ad_cpm', 150, 500);
    const draft = await campaigns.create(BAKERY, OWNER, write({ bidMinor: 100 }));
    expect(draft.status).toBe('draft');
    expect(draft.currency).toBe('GBP');
    expect(draft.timezone).toBe('Europe/London');

    // Below the `ad_cpm` floor for GB.
    await expect(campaigns.submit(BAKERY, draft.id, OWNER)).rejects.toMatchObject({
      reason: 'bid_below_floor',
      details: { floorMinor: 150, ceilingMinor: 500 },
    });

    await campaigns.update(BAKERY, draft.id, OWNER, write({ bidMinor: 200, dailyBudgetMinor: 50 }));
    await expect(campaigns.submit(BAKERY, draft.id, OWNER)).rejects.toMatchObject({
      reason: 'budget_out_of_range',
    });

    await campaigns.update(BAKERY, draft.id, OWNER, write({ bidMinor: 200 }));
    // Priced now, but nobody pays for it yet.
    await expect(campaigns.submit(BAKERY, draft.id, OWNER)).rejects.toMatchObject({
      reason: 'no_billing',
    });
    await advertisers.setBillingMember(BAKERY, OWNER);
    const submitted = await campaigns.submit(BAKERY, draft.id, OWNER);
    expect(submitted.status).toBe('in_review');
  });

  it('refuses where nobody has priced a day of advertising', async () => {
    config.values.delete('ads.budget_limits');
    await advertisers.setBillingMember(BAKERY, OWNER);
    const draft = await campaigns.create(BAKERY, OWNER, write());
    await expect(campaigns.submit(BAKERY, draft.id, OWNER)).rejects.toMatchObject({
      reason: 'unconfigured',
    });
  });

  it('refuses to promote another business’s product', async () => {
    await expect(
      campaigns.create(BAKERY, OWNER, write({ subject: { type: 'product', id: ROSES } })),
    ).rejects.toMatchObject({ reason: 'subject_not_owned' });
  });

  it('records the review in the append-only log and the audit trail', async () => {
    await advertisers.setBillingMember(BAKERY, OWNER);
    const id = await liveCampaign();
    const log = await campaigns.transitions(id);
    expect(log.map((row) => [row.fromStatus, row.toStatus, row.actorType])).toEqual([
      [null, 'draft', 'advertiser'],
      ['draft', 'in_review', 'advertiser'],
      ['in_review', 'active', 'admin'],
    ]);
    const audited = (await dataSource.query(`SELECT action FROM admin_audit WHERE entity_id = $1`, [
      id,
    ])) as { action: string }[];
    expect(audited.map((row) => row.action)).toEqual(['ads.campaign.approve']);
    await expect(
      dataSource.query(`UPDATE ad_campaign_transitions SET note = 'x' WHERE campaign_id = $1`, [
        id,
      ]),
    ).rejects.toThrow(/append-only/u);
  });

  it('keeps a reviewed creative: changing it after submission is a new campaign', async () => {
    await advertisers.setBillingMember(BAKERY, OWNER);
    const id = await liveCampaign();
    await expect(
      campaigns.update(
        BAKERY,
        id,
        OWNER,
        write({ creative: { headline: 'Different', cta: 'shop' } }),
      ),
    ).rejects.toMatchObject({ reason: 'creative_locked' });
    const tuned = await campaigns.update(BAKERY, id, OWNER, write({ bidMinor: 250 }));
    expect(tuned.bidMinor).toBe('250');
    expect(tuned.status).toBe('active');
  });
});

describe('serving through the real auction and Redis budget', () => {
  it('serves a live campaign, labelled and counted, until its daily budget is spent', async () => {
    await advertisers.setBillingMember(BAKERY, OWNER);
    // 200 per thousand impressions against a day of 100 minor units.
    await liveCampaign({ bidMinor: 200, dailyBudgetMinor: 100 });

    let served = 0;
    for (let index = 0; index < 600; index += 1) {
      const { units } = await server.unitsFor(serveRequest());
      served += units.length;
    }
    // 100 minor units = 100 000 millis at 200 millis an impression.
    expect(served).toBe(500);
    await stats.flush();
    const [row] = (await dataSource.query(
      `SELECT impressions::int, spend_millis::int FROM ad_daily_stats`,
    )) as { impressions: number; spend_millis: number }[];
    expect(row).toEqual({ impressions: 500, spend_millis: 100_000 });
  });

  it('serves nothing to a viewer whose plan is ad-free', async () => {
    await advertisers.setBillingMember(BAKERY, OWNER);
    await liveCampaign();
    entitlements.granted.add('ads.free');
    expect(await server.unitsFor(serveRequest())).toEqual({
      units: [],
      adFree: true,
      upgradePrompt: null,
    });
  });

  it('stops serving a paused campaign at the next cache build', async () => {
    await advertisers.setBillingMember(BAKERY, OWNER);
    const id = await liveCampaign();
    expect((await server.unitsFor(serveRequest())).units).toHaveLength(1);
    await campaigns.pause(BAKERY, id, OWNER);
    cache.invalidate();
    expect((await server.unitsFor(serveRequest())).units).toHaveLength(0);
  });
});

describe('clicks, the flush and the report', () => {
  it('bills a valid CPC click, filters a repeat, and reports both', async () => {
    await feeRow('ad_cpc', 20, 60);
    await advertisers.setBillingMember(BAKERY, OWNER);
    // A bid of 90 is charged at the 60 ceiling.
    const id = await liveCampaign({ bidModel: 'cpc', bidMinor: 90 });
    const [unit] = (await server.unitsFor(serveRequest())).units;
    expect(unit).toBeDefined();

    const at = new Date(SERVED_AT.getTime() + 5000);
    const click = {
      impressionId: unit?.impressionId ?? '',
      userId: VIEWER,
      ip: '203.0.113.20',
      userAgent: 'integration',
      now: at,
    };
    expect(await clicks.click(click)).toBe(`/products/${CAKE}`);
    await clicks.click({ ...click, now: new Date(at.getTime() + 1000) });

    await stats.flush();
    const campaign = await campaigns.get(BAKERY, id);
    const report = await stats.report(campaign, '2026-09-18', '2026-09-18');
    expect(report.totals).toMatchObject({
      impressions: 1,
      clicks: 1,
      invalidClicks: 1,
      spendMinor: 60,
    });
  });
});

describe('billing completed days', () => {
  async function spendYesterday(millis: number) {
    await advertisers.setBillingMember(BAKERY, OWNER);
    // The profile `ensureCustomer` writes when the member saves their card. An
    // off-session invoice has no request to place, so its ledger row is
    // attributed to the payer's billing country (P92a).
    await dataSource.query(
      `INSERT INTO billing_profiles (user_id, country, currency) VALUES ($1, 'GB', 'GBP')
       ON CONFLICT (user_id) DO NOTHING`,
      [OWNER],
    );
    const id = await liveCampaign();
    await dataSource.query(
      `INSERT INTO ad_daily_stats (campaign_id, day, placement, impressions, spend_millis)
       VALUES ($1, '2026-09-18', 'home_masonry', 10, $2)`,
      [id, millis],
    );
    return id;
  }

  it('invoices a completed day once, charged to the billing member’s saved card', async () => {
    await spendYesterday(1_234_567);
    const first = await invoices.run(BILLED_AT);
    expect(first).toMatchObject({ advertisers: 1, invoices: 1, failed: 0 });

    const [invoice] = await advertisers.invoices(BAKERY);
    expect(invoice).toMatchObject({ status: 'paid', amountMinor: 1234, currency: 'GBP' });
    const [txn] = (await dataSource.query(
      `SELECT type, stream, amount::int, fee_amount::int, status FROM transactions`,
    )) as Record<string, unknown>[];
    expect(txn).toEqual({
      type: 'ad_spend',
      stream: 'ad_cpc',
      amount: 1234,
      fee_amount: 1234,
      status: 'succeeded',
    });

    // Run again: nothing left to bill — and today is not billed while it runs.
    await dataSource.query(
      `INSERT INTO ad_daily_stats (campaign_id, day, placement, impressions, spend_millis)
       SELECT id, '2026-09-19', 'home_masonry', 3, 9000 FROM ad_campaigns`,
    );
    expect(await invoices.run(BILLED_AT)).toMatchObject({ advertisers: 0, invoices: 0 });
  });

  describe('ad credits (TASK-318)', () => {
    const goodwill = (amountMinor: number, currency = 'GBP') =>
      credits.grant(
        BAKERY,
        {
          amountMinor,
          currency: currency as 'GBP',
          source: 'goodwill',
          reason: 'A week of downtime',
        },
        ADMIN,
      );
    const balanceOf = async (currency = 'GBP') =>
      (await credits.view(BAKERY)).balances.find((entry) => entry.currency === currency)
        ?.balanceMinor ?? 0;
    const storedInvoice = async () =>
      (
        (await dataSource.query(
          `SELECT id, status, amount_minor::int AS amount, credit_minor::int AS credit,
                  transaction_id, split_json FROM ad_invoices`,
        )) as {
          id: string;
          status: string;
          amount: number;
          credit: number;
          transaction_id: string | null;
          split_json: { lines: { amount: number }[]; markets: { amount: number }[] };
        }[]
      )[0];

    it('spends a credit on the next invoice and charges the card only the rest', async () => {
      await goodwill(200);
      await spendYesterday(1_234_567);
      expect(await invoices.run(BILLED_AT)).toMatchObject({ invoices: 1, failed: 0 });

      const invoice = await storedInvoice();
      expect(invoice).toMatchObject({ status: 'paid', amount: 1034, credit: 200 });
      // The revenue split is over what was charged: credited advertising is not revenue.
      expect(invoice?.split_json.lines.reduce((sum, line) => sum + line.amount, 0)).toBe(1034);
      expect(invoice?.split_json.markets.reduce((sum, line) => sum + line.amount, 0)).toBe(1034);
      const [txn] = (await dataSource.query(
        `SELECT amount::int, status FROM transactions`,
      )) as Record<string, unknown>[];
      expect(txn).toEqual({ amount: 1034, status: 'succeeded' });

      const view = await credits.view(BAKERY);
      expect(view.balances).toEqual([{ currency: 'GBP', balanceMinor: 0 }]);
      expect(view.entries.map((entry) => [entry.kind, entry.amountMinor, entry.invoiceId])).toEqual(
        expect.arrayContaining([
          ['grant', 200, null],
          ['apply', 200, invoice?.id],
        ]),
      );
    });

    it('settles an invoice a credit covers in full without touching a card', async () => {
      await goodwill(5_000);
      await spendYesterday(1_234_567);
      // Nothing pending to charge, so the run counts no invoice and no failure.
      expect(await invoices.run(BILLED_AT)).toMatchObject({
        advertisers: 1,
        invoices: 0,
        failed: 0,
      });

      expect(await storedInvoice()).toMatchObject({
        status: 'paid',
        amount: 0,
        credit: 1234,
        transaction_id: null,
      });
      expect(await dataSource.query(`SELECT 1 FROM transactions`)).toEqual([]);
      expect(await balanceOf()).toBe(3_766);
      // The day is claimed: a second run raises nothing and spends nothing more.
      expect(await invoices.run(BILLED_AT)).toMatchObject({ advertisers: 0, invoices: 0 });
      expect(await balanceOf()).toBe(3_766);
    });

    it('never spends a credit held in another currency', async () => {
      await goodwill(500, 'USD');
      await spendYesterday(1_234_567);
      await invoices.run(BILLED_AT);
      expect(await storedInvoice()).toMatchObject({ amount: 1234, credit: 0 });
      expect(await balanceOf('USD')).toBe(500);
    });

    it('voids only what is left of a grant, once, and audits both acts', async () => {
      const granted = await goodwill(300);
      await spendYesterday(100_000);
      await invoices.run(BILLED_AT);
      expect(await balanceOf()).toBe(200);

      const voided = await credits.void(granted.id, 'Granted twice by mistake', ADMIN);
      expect(voided).toMatchObject({ kind: 'void', amountMinor: 200, grantId: granted.id });
      expect(await balanceOf()).toBe(0);

      const again = await credits
        .void(granted.id, 'And again', ADMIN)
        .then(() => null)
        .catch((error: unknown) => error);
      expect(again).toBeInstanceOf(AdsRejectedError);
      expect(again).toMatchObject({
        reason: 'invalid_transition',
        details: { refusal: 'already_voided' },
      });
      // An entry that is not a grant, and an id that is nothing, are refused too.
      const applied = (await credits.view(BAKERY)).entries.find((entry) => entry.kind === 'apply');
      await expect(credits.void(applied?.id ?? '', 'Not a grant', ADMIN)).rejects.toMatchObject({
        details: { refusal: 'not_a_grant' },
      });
      await expect(
        credits.void('79797979-9999-4999-8999-797979797999', 'Nothing', ADMIN),
      ).rejects.toMatchObject({ reason: 'not_found' });

      const audit = (await dataSource.query(
        `SELECT action, actor_id FROM admin_audit WHERE action LIKE 'ads.credit.%' ORDER BY action`,
      )) as { action: string; actor_id: string }[];
      expect(audit).toEqual([
        { action: 'ads.credit.grant', actor_id: ADMIN },
        { action: 'ads.credit.void', actor_id: ADMIN },
      ]);
    });

    it('is append-only, and never lets two voids take the same money', async () => {
      const granted = await goodwill(300);
      await expect(
        dataSource.query(`UPDATE ad_credits SET amount_minor = 1 WHERE id = $1`, [granted.id]),
      ).rejects.toThrow(/append-only/u);
      await expect(
        dataSource.query(`DELETE FROM ad_credits WHERE id = $1`, [granted.id]),
      ).rejects.toThrow(/append-only/u);

      const outcomes = await Promise.allSettled([
        credits.void(granted.id, 'First press', ADMIN),
        credits.void(granted.id, 'Second press', ADMIN),
      ]);
      expect(outcomes.filter((outcome) => outcome.status === 'fulfilled')).toHaveLength(1);
      // Whatever the order, the balance is never driven below zero.
      expect(await balanceOf()).toBe(0);
    });
  });

  it('carries spend worth less than a minor unit over until it is worth a charge', async () => {
    const id = await spendYesterday(600);
    expect(await invoices.run(BILLED_AT)).toMatchObject({ invoices: 0 });
    expect(await advertisers.invoices(BAKERY)).toEqual([]);

    // A second day's 600 millis makes 1 200: one penny, rounded down, never up.
    await dataSource.query(
      `INSERT INTO ad_daily_stats (campaign_id, day, placement, impressions, spend_millis)
       VALUES ($1, '2026-09-19', 'home_masonry', 3, 600)`,
      [id],
    );
    await invoices.run(new Date('2026-09-20T15:00:00Z'));
    const [invoice] = await advertisers.invoices(BAKERY);
    expect(invoice).toMatchObject({
      amountMinor: 1,
      periodStart: '2026-09-18',
      periodEnd: '2026-09-19',
      status: 'paid',
    });
  });

  it('makes a declined advertiser past due and unserved until it pays through the webhook', async () => {
    await spendYesterday(500_000);
    stripe.declineNextWith('card_declined');
    expect(await invoices.run(BILLED_AT)).toMatchObject({ invoices: 1, failed: 1 });

    const [failed] = await advertisers.invoices(BAKERY);
    expect(failed?.status).toBe('failed');
    expect((await advertisers.view(BAKERY)).row.status).toBe('past_due');
    expect(triggers.map((trigger) => trigger.templateKey)).toContain('business.ad_payment_failed');
    cache.invalidate();
    expect((await server.unitsFor(serveRequest())).units).toHaveLength(0);

    // Paid by hand on-session; the webhook settles it.
    const attempt = await invoices.payByHand(BAKERY, failed?.id ?? '', OWNER, 'GB', undefined);
    expect(attempt.clientSecret).toMatch(/_secret_test$/u);
    await deliverPayment(attempt.transactionId, 'payment_intent.succeeded');

    const [paid] = await advertisers.invoices(BAKERY);
    expect(paid?.status).toBe('paid');
    expect((await advertisers.view(BAKERY)).row.status).toBe('active');
    cache.invalidate();
    expect((await server.unitsFor(serveRequest())).units).toHaveLength(1);
  });

  describe('retrying a declined card (TASK-318, q516)', () => {
    const DAY = 86_400_000;
    const retryAt = async () =>
      (
        (await dataSource.query(`SELECT next_retry_at, attempts, status FROM ad_invoices`)) as {
          next_retry_at: Date | null;
          attempts: number;
          status: string;
        }[]
      )[0];

    it('never retries while the schedule is empty, which is how it ships', async () => {
      await spendYesterday(500_000);
      stripe.declineNextWith('card_declined');
      await invoices.run(BILLED_AT);
      expect(await retryAt()).toMatchObject({ next_retry_at: null, attempts: 1, status: 'failed' });
      expect(await invoices.retryDue(new Date(BILLED_AT.getTime() + 90 * DAY))).toEqual({
        retried: 0,
        failed: 0,
      });
    });

    it('charges the card again on the stated day, as a new attempt, and restores the advertiser', async () => {
      config.values.set('ads.card_retry_days', [2, 4]);
      await spendYesterday(500_000);
      stripe.declineNextWith('card_declined');
      await invoices.run(BILLED_AT);
      const first = await retryAt();
      expect(first?.next_retry_at?.getTime()).toBe(BILLED_AT.getTime() + 2 * DAY);

      // Not due yet: nothing is charged.
      expect(await invoices.retryDue(new Date(BILLED_AT.getTime() + DAY))).toMatchObject({
        retried: 0,
      });
      // Due, and declined again: a second attempt, and the next day from the schedule.
      const second = new Date(BILLED_AT.getTime() + 2 * DAY);
      stripe.declineNextWith('card_declined');
      expect(await invoices.retryDue(second)).toEqual({ retried: 1, failed: 1 });
      expect(await retryAt()).toMatchObject({ attempts: 2, status: 'failed' });
      expect((await retryAt())?.next_retry_at?.getTime()).toBe(second.getTime() + 4 * DAY);
      expect((await advertisers.view(BAKERY)).row.status).toBe('past_due');

      // Due again, and the card works: paid, nothing more scheduled, served again.
      const third = new Date(second.getTime() + 4 * DAY);
      expect(await invoices.retryDue(third)).toEqual({ retried: 1, failed: 0 });
      expect(await retryAt()).toMatchObject({ attempts: 3, status: 'paid', next_retry_at: null });
      expect((await advertisers.view(BAKERY)).row.status).toBe('active');
      // Only the last attempt took money.
      const rows = (await dataSource.query(`SELECT status FROM transactions`)) as {
        status: string;
      }[];
      expect(rows.filter((row) => row.status === 'succeeded')).toHaveLength(1);
    });

    it('stops when the schedule is spent', async () => {
      config.values.set('ads.card_retry_days', [1]);
      await spendYesterday(500_000);
      stripe.declineNextWith('card_declined');
      await invoices.run(BILLED_AT);
      const due = new Date(BILLED_AT.getTime() + DAY);
      stripe.declineNextWith('card_declined');
      expect(await invoices.retryDue(due)).toEqual({ retried: 1, failed: 1 });
      // One retry was all the schedule stated.
      expect(await retryAt()).toMatchObject({ attempts: 2, next_retry_at: null, status: 'failed' });
      expect(await invoices.retryDue(new Date(due.getTime() + 30 * DAY))).toMatchObject({
        retried: 0,
      });
    });
  });
});

describe('promotions (ADS-2)', () => {
  async function featuredPackage() {
    return store.transaction((manager) =>
      store.savePackage(
        manager,
        null,
        {
          code: 'featured-7',
          kind: 'featured_masonry',
          name: 'Featured for a week',
          durationDays: 7,
          active: true,
          prices: [{ country: null, currency: 'GBP', amountMinor: 4900 }],
        },
        ADMIN,
      ),
    );
  }

  it('is bought, paid through the webhook, approved and served ahead of any bid', async () => {
    const packageId = await featuredPackage();
    // A rival's auction campaign with an enormous bid.
    await advertisers.setBillingMember(FLORIST, OWNER);
    await liveCampaign(
      { subject: { type: 'product', id: ROSES }, bidMinor: 99_000, dailyBudgetMinor: 100_000 },
      FLORIST,
    );

    const bought = await promotions.purchase({
      businessId: BAKERY,
      buyerId: OWNER,
      request: {
        packageId,
        subject: { type: 'product', id: CAKE },
        creative: { headline: 'Our famous cake', cta: 'shop' },
        paymentMethodId: randomUUID(),
      },
    });
    expect(bought).toMatchObject({ status: 'pending', amountMinor: 4900, currency: 'GBP' });
    expect((await store.findCampaign(bought.campaignId))?.status).toBe('awaiting_payment');

    await deliverPayment(bought.transactionId, 'payment_intent.succeeded');
    expect((await store.findCampaign(bought.campaignId))?.status).toBe('in_review');
    // A redelivery moves nothing.
    await deliverPayment(bought.transactionId, 'payment_intent.succeeded');

    const approved = await campaigns.review(bought.campaignId, ADMIN, true, null, SERVED_AT);
    expect(approved.status).toBe('active');
    expect(approved.endsAt?.getTime()).toBe(SERVED_AT.getTime() + 7 * 86_400_000);
    cache.invalidate();

    const { units } = await server.unitsFor(serveRequest());
    expect(units.map((unit) => unit.campaignId)).toEqual([bought.campaignId]);
    const [txn] = (await dataSource.query(
      `SELECT type, stream, amount::int FROM transactions WHERE id = $1`,
      [bought.transactionId],
    )) as Record<string, unknown>[];
    expect(txn).toEqual({ type: 'boost', stream: 'boost', amount: 4900 });
  });

  it('keeps waiting through a declined card, and refunds money that arrives after its buyer cancelled', async () => {
    const packageId = await featuredPackage();
    const bought = await promotions.purchase({
      businessId: BAKERY,
      buyerId: OWNER,
      request: {
        packageId,
        subject: { type: 'product', id: CAKE },
        creative: { headline: 'Our famous cake', cta: 'shop' },
        paymentMethodId: randomUUID(),
      },
    });
    // The buyer's browser may try another card on the same intent.
    await deliverPayment(bought.transactionId, 'payment_intent.payment_failed');
    expect((await store.findCampaign(bought.campaignId))?.status).toBe('awaiting_payment');

    await campaigns.cancel(BAKERY, bought.campaignId, OWNER);
    await deliverPayment(bought.transactionId, 'payment_intent.succeeded');
    expect((await store.findCampaign(bought.campaignId))?.status).toBe('cancelled');
    expect(stripe.calls.filter((call) => call.method === 'refund')).toHaveLength(1);
  });

  it('is refunded in full when a reviewer rejects it', async () => {
    const packageId = await featuredPackage();
    const bought = await promotions.purchase({
      businessId: BAKERY,
      buyerId: OWNER,
      request: {
        packageId,
        subject: { type: 'product', id: CAKE },
        creative: { headline: 'Our famous cake', cta: 'shop' },
        paymentMethodId: randomUUID(),
      },
    });
    await deliverPayment(bought.transactionId, 'payment_intent.succeeded');
    await campaigns.review(bought.campaignId, ADMIN, false, 'The image shows a competitor’s logo.');

    expect((await store.findCampaign(bought.campaignId))?.status).toBe('cancelled');
    const refunds = stripe.calls.filter((call) => call.method === 'refund');
    expect(refunds).toHaveLength(1);
    const [refund] = (await dataSource.query(
      `SELECT type, amount::int FROM transactions WHERE parent_transaction_id = $1`,
      [bought.transactionId],
    )) as Record<string, unknown>[];
    expect(refund).toEqual({ type: 'refund', amount: 4900 });
    expect(triggers.map((trigger) => trigger.templateKey)).toContain('business.ad_reviewed');
  });
});

/*
 * P87a · `EVT-10`. The other buyer.
 *
 * Against a real database, because three of the four things worth proving are
 * database rules rather than service decisions: the two owner CHECKs, and what
 * `AUTH-6` is allowed to leave behind. The fourth — that the money is a `boost`
 * transaction like any other promotion — is the row.
 */
describe('an organizer’s Event Boost (EVT-10)', () => {
  async function boostPackage() {
    return store.transaction((manager) =>
      store.savePackage(
        manager,
        null,
        {
          code: `boost-7-${randomUUID().slice(0, 8)}`,
          kind: 'event_boost',
          name: 'Boost for a week',
          durationDays: 7,
          active: true,
          prices: [{ country: null, currency: 'GBP', amountMinor: 2500 }],
        },
        ADMIN,
      ),
    );
  }

  function buy(packageId: string, buyerId = ORGANIZER) {
    return promotions.purchaseAsOrganizer({
      buyerId,
      flags: {},
      country: 'GB',
      request: {
        packageId,
        eventId: ORGANIZED_EVENT,
        creative: { headline: 'Come along on Saturday', cta: 'view' },
        // No `paymentMethodId`: an organizer has no saved card to reuse — the
        // buyer confirms the intent with the client secret, the way a ticket
        // buyer does (q649).
      },
    });
  }

  it('is bought by a person, paid, approved and served — with no advertiser row anywhere', async () => {
    const packageId = await boostPackage();
    const bought = await buy(packageId);
    expect(bought).toMatchObject({ status: 'pending', amountMinor: 2500, currency: 'GBP' });

    const [row] = (await dataSource.query(
      `SELECT business_id, organizer_user_id, kind, subject_type FROM ad_campaigns WHERE id = $1`,
      [bought.campaignId],
    )) as Record<string, unknown>[];
    expect(row).toEqual({
      business_id: null,
      organizer_user_id: ORGANIZER,
      kind: 'event_boost',
      subject_type: 'event',
    });
    // The postpaid half is a business's: a person acquires no `advertisers` row.
    const advertiserRows = (await dataSource.query(
      `SELECT count(*)::int AS n FROM advertisers WHERE business_id = $1`,
      [ORGANIZER],
    )) as { n: number }[];
    expect(advertiserRows[0]?.n).toBe(0);

    await deliverPayment(bought.transactionId, 'payment_intent.succeeded');
    expect((await store.findCampaign(bought.campaignId))?.status).toBe('in_review');
    const approved = await campaigns.review(bought.campaignId, ADMIN, true, null, SERVED_AT);
    expect(approved.status).toBe('active');

    const [txn] = (await dataSource.query(
      `SELECT type, stream, amount::int FROM transactions WHERE id = $1`,
      [bought.transactionId],
    )) as Record<string, unknown>[];
    expect(txn).toEqual({ type: 'boost', stream: 'boost', amount: 2500 });

    // And the event is now one `SPONSORED_SUBJECTS` calls promoted, which is
    // what puts `featured` on its search document.
    const promoted = await store.promotedSubjectIds('event', [ORGANIZED_EVENT], SERVED_AT);
    expect(promoted).toEqual([ORGANIZED_EVENT]);
  });

  it('stops being promoted the moment it is cancelled', async () => {
    const packageId = await boostPackage();
    const bought = await buy(packageId);
    await deliverPayment(bought.transactionId, 'payment_intent.succeeded');
    await campaigns.review(bought.campaignId, ADMIN, true, null, SERVED_AT);
    expect(await store.promotedSubjectIds('event', [ORGANIZED_EVENT], SERVED_AT)).toEqual([
      ORGANIZED_EVENT,
    ]);

    await campaigns.cancelOwn(ORGANIZER, bought.campaignId);
    expect((await store.findCampaign(bought.campaignId))?.status).toBe('cancelled');
    expect(await store.promotedSubjectIds('event', [ORGANIZED_EVENT], SERVED_AT)).toEqual([]);
  });

  it('is somebody else’s 404, both to read and to cancel', async () => {
    const packageId = await boostPackage();
    const bought = await buy(packageId);
    await expect(campaigns.cancelOwn(OWNER, bought.campaignId)).rejects.toMatchObject({
      reason: 'not_found',
    });
    expect(await promotions.boostsOf(OWNER)).toEqual([]);
    expect((await promotions.boostsOf(ORGANIZER)).map((row) => row.id)).toContain(
      bought.campaignId,
    );
  });

  it('refuses to buy a boost of an event somebody else organizes', async () => {
    const packageId = await boostPackage();
    await expect(buy(packageId, OWNER)).rejects.toMatchObject({ reason: 'subject_not_owned' });
  });

  /*
   * The two CHECKs, constructed by refusing them rather than by trusting the
   * service (P57's rule: a test about a constraint builds the state it refuses).
   */
  it('refuses a row with two owners, a row with none that is not cancelled, and a person’s auction', async () => {
    const packageId = await boostPackage();
    const bought = await buy(packageId);

    await expect(
      dataSource.query(`UPDATE ad_campaigns SET business_id = $2 WHERE id = $1`, [
        bought.campaignId,
        BAKERY,
      ]),
    ).rejects.toThrow(/ad_campaigns_owner_check/u);

    await expect(
      dataSource.query(`UPDATE ad_campaigns SET organizer_user_id = NULL WHERE id = $1`, [
        bought.campaignId,
      ]),
    ).rejects.toThrow(/ad_campaigns_owner_check/u);

    await expect(
      dataSource.query(`UPDATE ad_campaigns SET subject_type = 'business' WHERE id = $1`, [
        bought.campaignId,
      ]),
    ).rejects.toThrow(/ad_campaigns_organizer_check/u);
  });

  /*
   * `AUTH-6`. The boost names a person and cannot be deleted — the transition
   * log is append-only and references it — so erasure **cancels then detaches**,
   * which is the one state `ad_campaigns_owner_check` lets have no owner. The
   * order matters: detaching first would be refused by the database.
   */
  it('cancels and detaches an erased organizer’s boosts', async () => {
    const packageId = await boostPackage();
    const bought = await buy(packageId);
    await deliverPayment(bought.transactionId, 'payment_intent.succeeded');
    await campaigns.review(bought.campaignId, ADMIN, true, null, SERVED_AT);

    const outcome = await store.cancelAndDetachOrganizer(ORGANIZER);
    expect(outcome).toEqual({ cancelled: 1, detached: 1 });

    const [row] = (await dataSource.query(
      `SELECT status, business_id, organizer_user_id FROM ad_campaigns WHERE id = $1`,
      [bought.campaignId],
    )) as Record<string, unknown>[];
    expect(row).toEqual({ status: 'cancelled', business_id: null, organizer_user_id: null });
    // Nothing keeps advertising for an account that no longer exists.
    expect(await store.promotedSubjectIds('event', [ORGANIZED_EVENT], SERVED_AT)).toEqual([]);
  });
});

/*
 * P87e · PRD §12 q681. Every test above prices a package **once**, and so did
 * every walk — which is why nothing saw this until the Boosts/Spotlights
 * console created a package with a global price and a country price.
 *
 * `ad_package_prices` has no single-column key: the logical key is
 * `(package_id, country)` and `country` is null for the global row, so
 * `AdPackagePriceRow` declares `package_id` alone as its `@PrimaryColumn`.
 * TypeORM's identity map deduplicates a `find` by the declared primary key, so
 * `withPrices` answered exactly **one** price per package, whichever the
 * driver returned first — and `packagePriceFor` then resolved the buyer's
 * country against a list with at most one entry in it. That is money: a market
 * with its own price was charged the global one, or told the package is not
 * sold there.
 */
describe('a package priced in more than one market (q681)', () => {
  async function twoPricePackage() {
    return store.transaction((manager) =>
      store.savePackage(
        manager,
        null,
        {
          code: `boost-multi-${randomUUID().slice(0, 8)}`,
          kind: 'event_boost',
          name: 'Boost, priced in two markets',
          durationDays: 7,
          active: true,
          prices: [
            { country: null, currency: 'USD', amountMinor: 2500 },
            { country: 'GB', currency: 'GBP', amountMinor: 1999 },
          ],
        },
        ADMIN,
      ),
    );
  }

  it('keeps every price the write stored, on the list and on the read', async () => {
    const packageId = await twoPricePackage();

    // The table itself, so the assertion below is about the *read* rather than
    // about whether the write happened.
    const stored = (await dataSource.query(
      `SELECT country, currency, amount_minor FROM ad_package_prices WHERE package_id = $1`,
      [packageId],
    )) as Record<string, unknown>[];
    expect(stored).toHaveLength(2);

    const found = await store.findPackage(packageId);
    expect(found?.prices).toHaveLength(2);

    const listed = (await store.listPackages(true)).find((item) => item.row.id === packageId);
    expect(listed?.prices).toHaveLength(2);
    expect(
      listed?.prices.map((price) => [price.country, price.currency, Number(price.amountMinor)]),
    ).toEqual([
      [null, 'USD', 2500],
      ['GB', 'GBP', 1999],
    ]);
  });

  it('charges the buyer’s own country’s price rather than the global one', async () => {
    const packageId = await twoPricePackage();
    const bought = await promotions.purchaseAsOrganizer({
      buyerId: ORGANIZER,
      flags: {},
      country: 'GB',
      request: {
        packageId,
        eventId: ORGANIZED_EVENT,
        creative: { headline: 'Come along on Saturday', cta: 'view' },
      },
    });
    // 1999 GBP, not 2500 USD. With the deduplicated read this was whichever
    // row came back first — so the test is the fix, and the fix is the test.
    expect(bought).toMatchObject({ amountMinor: 1999, currency: 'GBP' });
  });

  it('falls back to the global price for a market with none of its own', async () => {
    const packageId = await twoPricePackage();
    const bought = await promotions.purchaseAsOrganizer({
      buyerId: ORGANIZER,
      flags: {},
      country: 'FR',
      request: {
        packageId,
        eventId: ORGANIZED_EVENT,
        creative: { headline: 'Come along on Saturday', cta: 'view' },
      },
    });
    expect(bought).toMatchObject({ amountMinor: 2500, currency: 'USD' });
  });
});
