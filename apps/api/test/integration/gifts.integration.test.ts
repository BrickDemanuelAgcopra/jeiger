/* oxlint-disable no-await-in-loop -- steps here run in the order the assertions depend on. */
/**
 * "Gift this" against PostgreSQL (P76 · TASK-076a · `HOME-5`, `COL-2`, `PAY-3`;
 * PDD §13 "Gifts"; ADR-084).
 *
 * The acceptance — **Stripe test purchase → redeem → transfer recorded;
 * breakage test; regional fee resolution** — over the real migration, the
 * real stores, the real ledger and the real fee resolver:
 *
 *  - **purchase → webhook → active**: the gift and its ledger row recorded
 *    `pending` before Stripe; `payment_intent.succeeded` delivered with a
 *    **real signature** (Stripe's own signer, verified by `constructEvent`),
 *    dispatched twice, activating once; the recipient told once, with a code;
 *  - **redeem → transfer recorded**: the code redeemed at the business, a
 *    `payout` row of the gross price with the commission as its fee, a Connect
 *    transfer of price − commission at Stripe, `payout_status = paid`; a
 *    forged, foreign or spent code refused;
 *  - **breakage**: with a fake clock past `gift.expiry_days`, the sweep
 *    refunds the sender (`refund_sender`) or books breakage with no money
 *    moved (`retain`); a redeem after expiry answers `expired` *and* leaves
 *    the settlement committed;
 *  - **regional fee resolution**: a GB `gift_fee` row and a global row price
 *    the same product differently by the sender's region;
 *  - cancel → refund, limits, disputes → hold + Trust & Safety, the
 *    append-only log, and erasure.
 *
 * `FakeStripeGateway` stands in for Stripe's API (this repository has no test
 * keys; `commerce-stripe-live.integration.test.ts` covers the adapter once one
 * exists), while the webhook's signature verification is the real one.
 */

import { createHash, randomUUID } from 'node:crypto';

import { Stripe } from 'stripe';
import { DataSource } from 'typeorm';
import type { HttpException } from '@nestjs/common';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DomainEventEnvelope } from '@jeiger/contracts';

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
import { CreateGifts1789005700000 } from '../../src/migrations/1789005700000-CreateGifts.js';
import { GiftVariant1789018220000 } from '../../src/migrations/1789018220000-GiftVariant.js';
import { AuditService } from '../../src/modules/config/audit.service.js';
import { BillingService } from '../../src/modules/commerce/billing/billing.service.js';
import { BillingStore } from '../../src/modules/commerce/billing/billing.store.js';
import {
  BillingProfileRow,
  PaymentMethodRow,
} from '../../src/modules/commerce/entities/billing.entity.js';
import {
  DisputeRow,
  WebhookEventRow,
} from '../../src/modules/commerce/entities/commerce-ops.entity.js';
import { TransactionRow } from '../../src/modules/commerce/entities/transaction.entity.js';
import { GiftAnnouncer } from '../../src/modules/commerce/gifts/gift-announcer.js';
import { GiftCheckoutService } from '../../src/modules/commerce/gifts/gift-checkout.service.js';
import { GiftDataRightsContributor } from '../../src/modules/commerce/gifts/gift-data-rights.contributor.js';
import { GiftRejectedError, GiftService } from '../../src/modules/commerce/gifts/gift.service.js';
import { GiftStore } from '../../src/modules/commerce/gifts/gift.store.js';
import { GiftViewsService } from '../../src/modules/commerce/gifts/gift-views.service.js';
import { mapGiftSendError } from '../../src/modules/commerce/gifts/gifts.controller.js';
import { LedgerService } from '../../src/modules/commerce/ledger/ledger.service.js';
import { LedgerStore } from '../../src/modules/commerce/ledger/ledger.store.js';
import { RefundService } from '../../src/modules/commerce/refunds/refund.service.js';
import { StripeClient } from '../../src/modules/commerce/stripe/stripe.client.js';
import { DisputeWebhookHandler } from '../../src/modules/commerce/webhooks/handlers/dispute.handler.js';
import { PaymentIntentWebhookHandler } from '../../src/modules/commerce/webhooks/handlers/payment-intent.handler.js';
import { WebhookDispatcherService } from '../../src/modules/commerce/webhooks/webhook-dispatcher.service.js';
import { WebhookLogStore } from '../../src/modules/commerce/webhooks/webhook-log.store.js';
import type {
  ContactField,
  ContactVault,
} from '../../src/modules/identity/crypto/contact-vault.port.js';
import type { Principal } from '../../src/modules/identity/identity.types.js';
import { FeeScheduleRowEntity } from '../../src/modules/monetization/entities/fee-schedule.entity.js';
import { FeeResolverService } from '../../src/modules/monetization/fees/fee-resolver.service.js';
import { FeeStore } from '../../src/modules/monetization/fees/fee.store.js';
import type { NotificationTrigger } from '../../src/modules/notification/notification.types.js';
import {
  FakeConfigStore,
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

const SENDER = '76767676-aaaa-4aaa-8aaa-767676767601';
const FRIEND = '76767676-bbbb-4bbb-8bbb-767676767602';
const CLERK = '76767676-cccc-4ccc-8ccc-767676767603';
const ADMIN = '76767676-dddd-4ddd-8ddd-767676767604';
const BAKERY = '76767676-eeee-4eee-8eee-767676767605';
const OTHER_SHOP = '76767676-ffff-4fff-8fff-767676767606';
const CAKE = '76767676-1111-4111-8111-767676767607';
const WISHLIST = '76767676-2222-4222-8222-767676767608';
const ITEM = '76767676-3333-4333-8333-767676767609';
/**
 * The real clock at load, not a fixed date: the webhook path activates a gift
 * at the time it runs, so expiry arithmetic must start from the same clock.
 */
const NOW = new Date();
const DAY = 86_400_000;

const principal = (id: string): Principal => ({ id }) as Principal;

/** Seal and open by concatenation — the vault's contract, without key material. */
const vault: ContactVault = {
  seal: (field: ContactField, value: string) => ({
    envelope: Buffer.from(`${field}|${value}`, 'utf8'),
    index: createHash('sha256').update(value.toLowerCase()).digest('hex'),
  }),
  open: (field: ContactField, envelope: Buffer) => {
    const [sealedFor, value] = envelope.toString('utf8').split('|');
    if (sealedFor !== field) throw new Error('wrong column');
    return value ?? '';
  },
};

let dataSource: DataSource;
let store: GiftStore;
let ledger: LedgerService;
let stripe: FakeStripeGateway;
let config: FakeConfigStore;
let gifts: GiftService;
let checkout: GiftCheckoutService;
/** TASK-146: the real billing and Stripe client over a key that is not one. */
let unconfigured: GiftCheckoutService;
let views: GiftViewsService;
let dispatcher: WebhookDispatcherService;
let triggers: NotificationTrigger[];
let published: { name: string; payload: unknown; actor: unknown }[];
let filed: { entityType: string; entityId: string; reason: string }[];
let payable: Set<string>;
let blocked: Set<string>;

async function feeRow(
  stream: string,
  region: string | null,
  feeType: 'pct' | 'fixed',
  value: number,
) {
  await dataSource.query(
    `INSERT INTO fee_schedule (stream, region, effective_date, fee_type, value, currency)
     VALUES ($1, $2, '2026-01-01', $3, $4, 'GBP')`,
    [stream, region, feeType, value],
  );
}

/** Deliver a signed `payment_intent.*` and dispatch it, as the webhook controller does. */
async function deliver(
  type: string,
  object: Record<string, unknown>,
  eventId = `evt_${randomUUID()}`,
) {
  const { body, signature } = signedStripeDelivery(stripeEvent(type, object, { id: eventId }));
  const verified = Stripe.webhooks.constructEvent(body, signature, TEST_WEBHOOK_SECRET);
  return dispatcher.dispatch({
    id: verified.id,
    type: verified.type,
    payload: verified as unknown as Record<string, unknown>,
  });
}

/** Buy a cake for FRIEND and have the payment succeed; returns the gift and the code sent. */
async function paidGift(region: string | undefined = 'GB') {
  const bought = await checkout.purchase({
    principal: principal(SENDER),
    request: { productId: CAKE, recipient: { kind: 'user', userId: FRIEND } },
    region,
    now: NOW,
  });
  const row = await ledger.findById(bought.transactionId);
  await deliver('payment_intent.succeeded', { id: row?.providerRef, metadata: {} });
  return bought;
}

/** The code the recipient was sent — or, for an account, a fresh one issued in the app. */
async function codeFor(giftId: string, at = NOW): Promise<string> {
  return (await gifts.revealCode(giftId, FRIEND, at)).code;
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
    CreateGifts1789005700000,
    // TASK-294 · `gifts.variant_id`/`variant_label`, which the views read by name.
    GiftVariant1789018220000,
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
  ]) {
    await new Migration().up(runner);
  }
  await runner.release();
}, 120_000);

// P92a · TASK-092a's acceptance: every row a test left is attributed.
afterEach(async () => {
  await expectEveryTransactionAttributed(dataSource);
});

afterAll(async () => {
  if (dataSource.isInitialized) await dataSource.destroy();
});

beforeEach(async () => {
  // TRUNCATE is exactly what the ledger, the audit trail and the gift log refuse, so the suite
  // disables their triggers for its own reset and puts them back.
  await dataSource.query('ALTER TABLE gift_transitions DISABLE TRIGGER USER');
  await dataSource.query('ALTER TABLE transactions DISABLE TRIGGER USER');
  await dataSource.query('ALTER TABLE admin_audit DISABLE TRIGGER USER');
  await dataSource.query(
    'TRUNCATE gift_transitions, gifts, disputes, webhook_events, transactions, fee_schedule, admin_audit CASCADE',
  );
  await dataSource.query('ALTER TABLE admin_audit ENABLE TRIGGER USER');
  await dataSource.query('ALTER TABLE transactions ENABLE TRIGGER USER');
  await dataSource.query('ALTER TABLE gift_transitions ENABLE TRIGGER USER');

  triggers = [];
  published = [];
  filed = [];
  payable = new Set([BAKERY]);
  blocked = new Set();
  config = new FakeConfigStore();
  stripe = new FakeStripeGateway();

  const ledgerStore = new LedgerStore(dataSource.getRepository(TransactionRow), dataSource);
  const fees = new FeeResolverService(
    new FeeStore(dataSource.getRepository(FeeScheduleRowEntity)),
    config as never,
  );
  ledger = attributedLedger(dataSource, ledgerStore, fees);
  const audit = new AuditService(dataSource);
  const refunds = new RefundService(ledger, ledgerStore, config as never, audit, stripe);
  const connect = {
    accountFor: async (_type: string, ownerId: string) =>
      payable.has(ownerId)
        ? { stripeAccountId: `acct_${ownerId.slice(0, 4)}`, payoutsEnabled: true }
        : null,
  };
  const names = {
    displayNamesOf: async (ids: readonly string[]) =>
      new Map(
        ids
          .filter((id) => id === SENDER || id === FRIEND)
          .map((id) => [id, id === SENDER ? 'Sam' : 'Fran'] as const),
      ),
  };
  const notifications = {
    trigger: async (trigger: NotificationTrigger) => {
      triggers.push(trigger);
      return { notificationId: randomUUID(), enqueued: trigger.recipients.length };
    },
  };
  const events = {
    publish: async (event: { name: string; payload: unknown; actor: unknown }) => {
      published.push(event);
      return { id: randomUUID(), streamId: '1-0' };
    },
  };
  const trust = {
    open: async (input: { entityType: string; entityId: string; reason: string }) => {
      filed.push(input);
      return { caseId: randomUUID(), opened: true };
    },
  };

  store = new GiftStore(dataSource);
  const announcer = new GiftAnnouncer(notifications as never, events as never, store, vault, names);
  gifts = new GiftService(
    store,
    config as never,
    ledger,
    refunds,
    connect as never,
    announcer,
    audit,
    stripe,
    trust as never,
  );
  const products = {
    getPublic: async (id: string) => {
      if (id !== CAKE) throw new Error('not found');
      return {
        id,
        businessId: BAKERY,
        name: 'Chocolate cake',
        priceMinor: '2500',
        currency: 'GBP',
        stockStatus: 'in_stock',
      };
    },
    // TASK-294: the cake is sold in no variants.
    saleVariant: async () => ({ kind: 'none' as const }),
  };
  const businesses = { get: async (id: string) => ({ id, name: 'The Bakery' }) };
  const billing = {
    assertNotFrozen: async () => undefined,
    assertConfigured: () => undefined,
    ensureCustomer: async () => 'cus_sender',
    providerIdFor: async () => null,
  };
  const wishlists = {
    giftTarget: async (viewer: Principal, collectionId: string, itemId: string) =>
      collectionId === WISHLIST && itemId === ITEM && viewer.id !== FRIEND
        ? { ownerId: FRIEND, productId: CAKE, variantId: null }
        : null,
  };
  const graph = {
    isBlockedEitherWay: async (a: string, b: string) =>
      blocked.has(`${a}:${b}`) || blocked.has(`${b}:${a}`),
  };
  checkout = new GiftCheckoutService(
    products as never,
    businesses as never,
    billing as never,
    ledger,
    connect as never,
    config as never,
    store,
    gifts,
    fees,
    stripe,
    vault,
    wishlists as never,
    graph as never,
    names,
  );
  // TASK-146 · the real `BillingService` over a real `StripeClient` given a value that is
  // not a Stripe key — the shape prod's stand-in has. It is refused at construction, so
  // nothing here can reach api.stripe.com.
  const bogusStripe = new StripeClient({ get: () => 'sk_test_not-a-real-key' } as never);
  unconfigured = new GiftCheckoutService(
    products as never,
    businesses as never,
    new BillingService(
      new BillingStore(
        dataSource.getRepository(BillingProfileRow),
        dataSource.getRepository(PaymentMethodRow),
        dataSource,
      ),
      config as never,
      bogusStripe,
      { isRestricted: async () => false } as never,
    ),
    ledger,
    connect as never,
    config as never,
    store,
    gifts,
    fees,
    bogusStripe,
    vault,
    wishlists as never,
    graph as never,
    names,
  );
  views = new GiftViewsService(store, config as never, announcer, vault);

  const noop = { handle: async () => undefined };
  dispatcher = new WebhookDispatcherService(
    new WebhookLogStore(dataSource.getRepository(WebhookEventRow)),
    noop as never,
    noop as never,
    new PaymentIntentWebhookHandler(
      ledger,
      { fulfil: async () => false } as never,
      gifts,
      {} as never,
      // P79: the advertising announcer, never reached by a gift row.
      { announce: async () => undefined } as never,
      // P86b: the ticket announcer, never reached by a gift row either.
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
    new DisputeWebhookHandler(
      dataSource.getRepository(DisputeRow),
      ledger,
      gifts,
      {} as never,
      { announce: async () => undefined } as never,
      // TASK-092b: the lifetime reconciler; a no-op for every other charge.
      { reconcile: async () => undefined } as never,
      {
        fulfil: async () => false,
        reconcile: async () => 0,
        revokeAll: async () => 0,
        packForStoreProduct: async () => null,
      } as never,
      { announce: async () => undefined } as never,
      // P103b: the donation announcer, which ignores every row that is not a donation.
      { announce: async () => undefined } as never,
    ),
    { handleAccountUpdated: async () => undefined, handlePayout: async () => undefined } as never,
  );
});

describe('the tables refuse what the rules forbid', () => {
  it('keeps gift_transitions append-only, allowing only the erasure detach', async () => {
    const bought = await paidGift();
    await expect(
      dataSource.query(`UPDATE gift_transitions SET reason = 'x' WHERE gift_id = $1`, [
        bought.giftId,
      ]),
    ).rejects.toThrow(/append-only/u);
    await expect(dataSource.query(`DELETE FROM gift_transitions`)).rejects.toThrow(/append-only/u);
    await expect(dataSource.query(`TRUNCATE gift_transitions`)).rejects.toThrow(/append-only/u);
    await dataSource.query(`UPDATE gift_transitions SET actor_id = NULL`);
  });

  it('refuses an active gift with no code, a gift to oneself and a kind with another kind’s columns', async () => {
    const insert = (extra: string, values: string) =>
      dataSource.query(
        `INSERT INTO gifts (product_id, business_id, product_name, business_name, sender_id,
            recipient_kind, currency, price_amount${extra})
         VALUES ($1, $2, 'Cake', 'Bakery', $3, ${values})`,
        [CAKE, BAKERY, SENDER],
      );
    await expect(insert(', status', `'user', 'GBP', 100, 'active'`)).rejects.toThrow(
      /gifts_active_check/u,
    );
    await expect(insert(', recipient_user_id', `'user', 'GBP', 100, '${SENDER}'`)).rejects.toThrow(
      /gifts_not_to_self_check/u,
    );
    await expect(insert(', recipient_user_id', `'email', 'GBP', 100, '${FRIEND}'`)).rejects.toThrow(
      /gifts_recipient_columns_check/u,
    );
    await expect(insert(', commission_amount', `'user', 'GBP', 100, 101`)).rejects.toThrow(
      /gifts_amounts_check/u,
    );
  });
});

describe('Stripe test purchase → redeem → transfer recorded (the acceptance)', () => {
  it('records the gift and its charge pending, activates once on a signed webhook, redeems and pays the business', async () => {
    await feeRow('gift_fee', null, 'fixed', 150);
    await feeRow('commission_gift', null, 'pct', 1_000); // 10%

    const bought = await checkout.purchase({
      principal: principal(SENDER),
      request: { productId: CAKE, recipient: { kind: 'email', email: 'fran@example.com' } },
      region: 'GB',
      now: NOW,
    });
    expect(bought.quote).toMatchObject({
      price: 2_500,
      giftFee: 150,
      total: 2_650,
      currency: 'GBP',
    });
    expect(bought.status).toBe('pending');
    expect(bought.clientSecret).toMatch(/_secret_test$/u);

    const charge = await ledger.findById(bought.transactionId);
    expect(charge).toMatchObject({
      type: 'gift',
      giftId: bought.giftId,
      status: 'pending',
      amount: 2_650,
      feeAmount: 150,
      stream: 'gift_fee',
      payerId: SENDER,
      payeeId: BAKERY,
    });
    expect(charge?.feeScheduleId).not.toBeNull();
    expect((await store.findById(bought.giftId))?.status).toBe('pending');
    expect(triggers).toEqual([]);

    // The real signature, delivered twice: one activation, one message.
    const object = { id: charge?.providerRef, metadata: {} };
    const first = await deliver('payment_intent.succeeded', object, 'evt_gift_paid');
    const again = await deliver('payment_intent.succeeded', object, 'evt_gift_paid');
    expect(first.status).toBe('processed');
    expect(again.status).toBe('duplicate');
    await deliver('payment_intent.succeeded', object); // a fresh event id for the same intent
    expect((await ledger.findById(bought.transactionId))?.status).toBe('succeeded');

    const active = await store.findById(bought.giftId);
    expect(active).toMatchObject({ status: 'active', payoutStatus: 'none' });
    // `gift.expiry_days` (90) from the moment the webhook activated it.
    expect((active?.expiresAt?.getTime() ?? 0) - (active?.activatedAt?.getTime() ?? 0)).toBe(
      90 * DAY,
    );
    expect(triggers).toHaveLength(1);
    const sent = triggers[0];
    expect(sent?.templateKey).toBe('new.gift_received');
    expect(sent?.recipients).toEqual([{ email: 'fran@example.com' }]);
    const code = String(sent?.variables?.['redeemCode']);
    expect(code).toMatch(/^[0-9A-Z]{4}-[0-9A-Z]{4}-[0-9A-Z]{4}$/u);
    // Only a hash is stored.
    const [stored] = await dataSource.query<{ redeem_code_hash: string }[]>(
      `SELECT redeem_code_hash FROM gifts WHERE id = $1`,
      [bought.giftId],
    );
    expect(stored?.redeem_code_hash).toBe(
      createHash('sha256').update(code.replaceAll('-', '')).digest('hex'),
    );
    expect(published.map((event) => event.name)).toEqual(['gift.updated']);
    expect(published[0]?.payload).toMatchObject({
      change: 'sent',
      productId: CAKE,
      fromWishlist: false,
    });

    // A code at another business is the same 404 as no code at all.
    await expect(
      gifts.redeem({ businessId: OTHER_SHOP, code, actorId: CLERK, now: NOW }),
    ).rejects.toMatchObject({ reason: 'not_found' });
    await expect(
      gifts.redeem({ businessId: BAKERY, code: 'ZZZZ-ZZZZ-ZZZZ', actorId: CLERK, now: NOW }),
    ).rejects.toMatchObject({ reason: 'not_found' });

    // Redeemed as a person reads it off a phone: lower case, spaces.
    const redeemed = await gifts.redeem({
      businessId: BAKERY,
      code: code.toLowerCase().replaceAll('-', ' '),
      actorId: CLERK,
      now: new Date(NOW.getTime() + DAY),
    });
    expect(redeemed).toMatchObject({ status: 'redeemed', payoutStatus: 'paid', redeemedBy: CLERK });

    // The transfer: price − commission at Stripe; the payout row gross with the commission as its fee.
    const transfers = [...stripe.transfers.values()];
    expect(transfers).toEqual([
      {
        id: expect.stringMatching(/^tr_/u),
        amount: 2_250,
        currency: 'GBP',
        destination: 'acct_7676',
      },
    ]);
    const payout = await ledger.findById(redeemed.payoutTransactionId ?? '');
    expect(payout).toMatchObject({
      type: 'payout',
      status: 'succeeded',
      giftId: bought.giftId,
      payeeId: BAKERY,
      amount: 2_500,
      feeAmount: 250,
      stream: 'commission_gift',
      providerRef: transfers[0]?.id,
    });
    expect(payout?.feeScheduleId).not.toBeNull();

    // Spent: a second redemption is refused and nothing is paid twice.
    await expect(
      gifts.redeem({ businessId: BAKERY, code, actorId: CLERK, now: NOW }),
    ).rejects.toMatchObject({ reason: 'already_redeemed' });
    await gifts.payout(bought.giftId);
    expect(stripe.transfers.size).toBe(1);

    const log = await store.transitionsOf(bought.giftId);
    expect(log.map((row) => `${String(row.fromStatus)}>${row.toStatus}:${row.actorType}`)).toEqual([
      'null>pending:user',
      'pending>active:provider',
      'active>redeemed:business',
    ]);
    expect(published.map((event) => event.name)).toEqual(['gift.updated', 'gift.redeemed']);
  });

  it('keeps a redeemed gift redeemed when the transfer fails, and pays once on retry', async () => {
    const bought = await paidGift();
    const code = await codeFor(bought.giftId);
    stripe.failNextTransfer();
    const redeemed = await gifts.redeem({ businessId: BAKERY, code, actorId: CLERK, now: NOW });
    expect(redeemed).toMatchObject({ status: 'redeemed', payoutStatus: 'failed' });
    expect((await ledger.findById(redeemed.payoutTransactionId ?? ''))?.status).toBe('pending');

    const retried = await gifts.retryPayout(bought.giftId, ADMIN);
    expect(retried.payoutStatus).toBe('paid');
    expect(retried.payoutTransactionId).toBe(redeemed.payoutTransactionId);
    expect(stripe.transfers.size).toBe(1);
    const audited = await dataSource.query<{ action: string }[]>(
      `SELECT action FROM admin_audit WHERE entity_id = $1`,
      [bought.giftId],
    );
    expect(audited).toEqual([{ action: 'gift.payout_retry' }]);
    await expect(gifts.retryPayout(bought.giftId, ADMIN)).rejects.toMatchObject({
      reason: 'not_refundable',
    });
  });

  it('retires the emailed code when the recipient issues a fresh one in the app', async () => {
    const bought = await paidGift();
    const first = await codeFor(bought.giftId);
    const second = await codeFor(bought.giftId);
    expect(second).not.toBe(first);
    await expect(
      gifts.redeem({ businessId: BAKERY, code: first, actorId: CLERK, now: NOW }),
    ).rejects.toMatchObject({ reason: 'not_found' });
    await expect(gifts.revealCode(bought.giftId, SENDER, NOW)).rejects.toMatchObject({
      reason: 'not_found',
    });
    expect(
      (await gifts.redeem({ businessId: BAKERY, code: second, actorId: CLERK, now: NOW })).status,
    ).toBe('redeemed');
    // An account is reached by push and inbox: its trigger carries no code.
    expect(triggers[0]?.recipients).toEqual([{ userId: FRIEND }]);
    expect(triggers[0]?.variables?.['redeemCode']).toBe('');
  });

  it('keeps the gift payable through a declined card and cancels it when the intent is cancelled (q489)', async () => {
    const bought = await checkout.purchase({
      principal: principal(SENDER),
      request: { productId: CAKE, recipient: { kind: 'phone', phone: '+447700900123' } },
      region: 'GB',
      now: NOW,
    });
    const row = await ledger.findById(bought.transactionId);
    await deliver('payment_intent.payment_failed', { id: row?.providerRef, metadata: {} });
    expect((await store.findById(bought.giftId))?.status).toBe('pending');
    expect((await ledger.findById(bought.transactionId))?.status).toBe('pending');

    await deliver('payment_intent.canceled', { id: row?.providerRef, metadata: {} });
    expect((await store.findById(bought.giftId))?.status).toBe('cancelled');
    expect((await ledger.findById(bought.transactionId))?.status).toBe('cancelled');
    expect(triggers).toEqual([]);
  });
});

describe('regional fee resolution', () => {
  it('prices the gift fee and the commission by the sender’s region', async () => {
    await feeRow('gift_fee', null, 'fixed', 150);
    await feeRow('gift_fee', 'GB', 'pct', 800); // 8% in GB
    await feeRow('commission_gift', null, 'pct', 1_000);
    await feeRow('commission_gift', 'GB', 'pct', 500);

    const gb = await checkout.quote(CAKE, 'GB');
    const fr = await checkout.quote(CAKE, 'FR');
    const nowhere = await checkout.quote(CAKE, undefined);
    expect(gb).toMatchObject({ giftFee: 200, total: 2_700 });
    expect(fr).toMatchObject({ giftFee: 150, total: 2_650 });
    expect(nowhere).toMatchObject({ giftFee: 150, total: 2_650 });

    const bought = await paidGift('GB');
    const gift = await store.findById(bought.giftId);
    expect(gift).toMatchObject({ region: 'GB', giftFeeAmount: '200', commissionAmount: '125' });
    // The terms are fixed at purchase: a later fee edit does not move them.
    await dataSource.query(`UPDATE fee_schedule SET value = 5000 WHERE region = 'GB'`);
    const code = await codeFor(bought.giftId);
    await gifts.redeem({ businessId: BAKERY, code, actorId: CLERK, now: NOW });
    expect([...stripe.transfers.values()][0]?.amount).toBe(2_375);
  });

  it('with no fee_schedule row, charges no fee and records a zero', async () => {
    const quote = await checkout.quote(CAKE, 'GB');
    expect(quote).toMatchObject({ price: 2_500, giftFee: 0, total: 2_500 });
  });
});

describe('breakage after gift.expiry_days', () => {
  it('refunds the sender through the sweep under refund_sender', async () => {
    await feeRow('gift_fee', null, 'fixed', 150);
    const bought = await paidGift();
    const later = new Date(NOW.getTime() + 91 * DAY);

    expect(await gifts.settleDue(new Date(NOW.getTime() + 89 * DAY), 100)).toBe(0);
    expect(await gifts.settleDue(later, 100)).toBe(1);
    expect(await gifts.settleDue(later, 100)).toBe(0);

    const gift = await store.findById(bought.giftId);
    expect(gift).toMatchObject({ status: 'expired', breakageAmount: '0' });
    const refund = await ledger.findById(gift?.refundTransactionId ?? '');
    expect(refund).toMatchObject({
      type: 'refund',
      parentTransactionId: bought.transactionId,
      amount: 2_650,
    });
    expect((await ledger.findById(bought.transactionId))?.status).toBe('refunded');
    expect(published.map((event) => (event.payload as { change?: string }).change)).toContain(
      'expired',
    );
  });

  it('books breakage and moves no money under retain', async () => {
    config.set('gift.breakage_policy', 'retain');
    const bought = await paidGift();
    expect(await gifts.settleDue(new Date(NOW.getTime() + 91 * DAY), 100)).toBe(1);
    const gift = await store.findById(bought.giftId);
    expect(gift).toMatchObject({
      status: 'expired',
      breakageAmount: '2500',
      refundTransactionId: null,
    });
    expect((await ledger.findById(bought.transactionId))?.status).toBe('succeeded');
    const list = await views.forAdmin({ limit: 10, offset: 0 });
    expect(list.totals).toEqual([{ currency: 'GBP', gmv: 2_500, breakage: 2_500, count: 1 }]);
  });

  it('refuses a redemption after expiry and keeps the settlement it made', async () => {
    const bought = await paidGift();
    const code = await codeFor(bought.giftId);
    await expect(
      gifts.redeem({
        businessId: BAKERY,
        code,
        actorId: CLERK,
        now: new Date(NOW.getTime() + 91 * DAY),
      }),
    ).rejects.toMatchObject({ reason: 'expired' });
    // The refusal was raised outside the transaction: the expiry stuck.
    const gift = await store.findById(bought.giftId);
    expect(gift?.status).toBe('expired');
    expect(gift?.refundTransactionId).not.toBeNull();
    expect(stripe.transfers.size).toBe(0);
  });
});

describe('the refund policy', () => {
  it('lets the sender cancel an unredeemed gift for a refund, and not a redeemed one', async () => {
    await feeRow('gift_fee', null, 'fixed', 150);
    config.set('gift.refund_rules', { senderMayCancel: true, refundGiftFee: false });
    const bought = await paidGift();
    const sentList = await views.sent(SENDER);
    expect(sentList[0]).toMatchObject({ cancellable: true, recipientLabel: 'Fran', total: 2_650 });

    const cancelled = await gifts.cancelBySender(bought.giftId, SENDER, NOW);
    expect(cancelled.status).toBe('refunded');
    const refund = await ledger.findById(cancelled.refundTransactionId ?? '');
    expect(refund).toMatchObject({ type: 'refund', amount: 2_500 });
    await expect(gifts.cancelBySender(bought.giftId, SENDER, NOW)).rejects.toMatchObject({
      reason: 'not_cancellable',
    });
    await expect(gifts.revealCode(bought.giftId, FRIEND, NOW)).rejects.toMatchObject({
      reason: 'not_redeemable',
    });

    const second = await paidGift();
    await gifts.redeem({
      businessId: BAKERY,
      code: await codeFor(second.giftId),
      actorId: CLERK,
      now: NOW,
    });
    await expect(gifts.cancelBySender(second.giftId, SENDER, NOW)).rejects.toMatchObject({
      reason: 'not_cancellable',
    });
    await expect(gifts.cancelBySender(second.giftId, FRIEND, NOW)).rejects.toMatchObject({
      reason: 'not_found',
    });
  });

  it('refuses a sender cancellation when the rules forbid it, and audits an admin refund', async () => {
    config.set('gift.refund_rules', { senderMayCancel: false, refundGiftFee: true });
    const bought = await paidGift();
    await expect(gifts.cancelBySender(bought.giftId, SENDER, NOW)).rejects.toMatchObject({
      reason: 'cancel_not_allowed',
    });
    const refunded = await gifts.refundByAdmin(bought.giftId, ADMIN, NOW);
    expect(refunded.status).toBe('refunded');
    expect(refunded.refundTransactionId).not.toBeNull();
    const audited = await dataSource.query<{ action: string }[]>(
      `SELECT action FROM admin_audit ORDER BY at, action`,
    );
    expect(audited.map((row) => row.action)).toEqual(['gift.refund', 'transaction.refund']);
    await expect(gifts.refundByAdmin(bought.giftId, ADMIN, NOW)).rejects.toMatchObject({
      reason: 'not_refundable',
    });
  });
});

describe('recipients and limits', () => {
  it('gifts from a shared wishlist to its owner, telling them it was from their wishlist', async () => {
    const bought = await checkout.purchase({
      principal: principal(SENDER),
      request: {
        productId: CAKE,
        recipient: { kind: 'wishlist', collectionId: WISHLIST, itemId: ITEM },
      },
      region: 'GB',
      now: NOW,
    });
    const row = await ledger.findById(bought.transactionId);
    await deliver('payment_intent.succeeded', { id: row?.providerRef, metadata: {} });
    expect(await store.findById(bought.giftId)).toMatchObject({
      recipientKind: 'wishlist',
      recipientUserId: FRIEND,
      collectionId: WISHLIST,
      collectionItemId: ITEM,
    });
    expect(triggers[0]?.templateKey).toBe('new.wishlist_item_gifted');
    expect(published[0]?.payload).toMatchObject({ fromWishlist: true });
    expect((await views.received(FRIEND))[0]).toMatchObject({
      fromWishlist: true,
      senderName: 'Sam',
    });

    // An item that is not that product, or a list the sender cannot gift from, is a 404.
    await expect(
      checkout.purchase({
        principal: principal(FRIEND),
        request: {
          productId: CAKE,
          recipient: { kind: 'wishlist', collectionId: WISHLIST, itemId: ITEM },
        },
        region: 'GB',
      }),
    ).rejects.toMatchObject({ reason: 'not_found' });
  });

  it('refuses yourself, an unknown account and a blocked pair alike', async () => {
    const send = (userId: string) =>
      checkout.purchase({
        principal: principal(SENDER),
        request: { productId: CAKE, recipient: { kind: 'user', userId } },
        region: 'GB',
      });
    await expect(send(SENDER)).rejects.toMatchObject({ reason: 'self_gift' });
    await expect(send(CLERK)).rejects.toMatchObject({ reason: 'recipient_not_found' });
    blocked.add(`${FRIEND}:${SENDER}`);
    await expect(send(FRIEND)).rejects.toMatchObject({ reason: 'recipient_not_found' });
    expect(await dataSource.query(`SELECT count(*)::int AS n FROM gifts`)).toEqual([{ n: 0 }]);
  });

  it('abandons a gift whose charge the ledger refused, instead of leaving it pending', async () => {
    vi.spyOn(ledger, 'record').mockRejectedValueOnce(new Error('the ledger refused the row'));
    await expect(
      checkout.purchase({
        principal: principal(SENDER),
        request: { productId: CAKE, recipient: { kind: 'user', userId: FRIEND } },
        region: 'GB',
        now: NOW,
      }),
    ).rejects.toThrow(/refused the row/u);
    const rows = await dataSource.query<{ status: string }[]>(`SELECT status FROM gifts`);
    expect(rows).toEqual([{ status: 'cancelled' }]);
    expect(stripe.paymentIntents.size).toBe(0);
  });

  it('does not count an abandoned checkout as an open gift', async () => {
    config.set('gift.limits', { perSenderPerDay: 10, openPerSender: 1 });
    const send = () =>
      checkout.purchase({
        principal: principal(SENDER),
        request: { productId: CAKE, recipient: { kind: 'user', userId: FRIEND } },
        region: 'GB',
        now: NOW,
      });
    await send(); // never confirmed: stays pending
    await send(); // still allowed
    const paid = await send();
    const row = await ledger.findById(paid.transactionId);
    await deliver('payment_intent.succeeded', { id: row?.providerRef, metadata: {} });
    await expect(send()).rejects.toMatchObject({ reason: 'limit_reached' });
  });

  it('answers a bogus Stripe key with a 503 payments_unavailable and writes nothing (TASK-146)', async () => {
    const refusal = await unconfigured
      .purchase({
        principal: principal(SENDER),
        request: { productId: CAKE, recipient: { kind: 'user', userId: FRIEND } },
        region: 'GB',
        now: NOW,
      })
      .then(
        () => null,
        (error: unknown) => mapGiftSendError(error) as HttpException,
      );
    expect(refusal?.getStatus()).toBe(503);
    expect(refusal?.getResponse()).toMatchObject({ reason: 'payments_unavailable' });
    expect(
      await dataSource.query(
        `SELECT (SELECT count(*)::int FROM transactions) AS charges, (SELECT count(*)::int FROM gifts) AS gifts`,
      ),
    ).toEqual([{ charges: 0, gifts: 0 }]);
  });

  it('refuses a business that cannot be paid out', async () => {
    payable.clear();
    await expect(paidGift()).rejects.toMatchObject({ reason: 'business_not_payable' });
    expect(await dataSource.query(`SELECT count(*)::int AS n FROM transactions`)).toEqual([
      { n: 0 },
    ]);
  });

  it('holds a sender to gift.limits, counted under their lock', async () => {
    config.set('gift.limits', { perSenderPerDay: 3, openPerSender: 50 });
    const outcomes = await Promise.allSettled(
      Array.from({ length: 6 }, async () =>
        checkout.purchase({
          principal: principal(SENDER),
          request: { productId: CAKE, recipient: { kind: 'user', userId: FRIEND } },
          region: 'GB',
          now: NOW,
        }),
      ),
    );
    const refused = outcomes.filter(
      (outcome) =>
        outcome.status === 'rejected' &&
        outcome.reason instanceof GiftRejectedError &&
        outcome.reason.reason === 'limit_reached',
    );
    expect(outcomes.filter((outcome) => outcome.status === 'fulfilled')).toHaveLength(3);
    expect(refused).toHaveLength(3);
  });
});

describe('disputes → Trust & Safety', () => {
  it('holds a disputed gift, files it, and reinstates it when the dispute is won', async () => {
    const bought = await paidGift();
    const charge = await ledger.findById(bought.transactionId);
    const dispute = {
      id: 'dp_gift_1',
      payment_intent: charge?.providerRef,
      amount: 2_500,
      currency: 'gbp',
      reason: 'fraudulent',
      status: 'needs_response',
    };
    await deliver('charge.dispute.created', dispute);
    expect((await store.findById(bought.giftId))?.status).toBe('disputed');
    expect(filed).toEqual([
      expect.objectContaining({
        entityType: 'gift',
        entityId: bought.giftId,
        reason: 'payment_dispute',
      }),
    ]);
    const code = await codeFor(bought.giftId).catch((error: unknown) => error);
    expect(code).toMatchObject({ reason: 'on_hold' });

    await deliver('charge.dispute.closed', { ...dispute, status: 'won' });
    expect((await store.findById(bought.giftId))?.status).toBe('active');
  });

  it('ends a gift whose dispute is lost', async () => {
    const bought = await paidGift();
    const charge = await ledger.findById(bought.transactionId);
    const dispute = {
      id: 'dp_gift_2',
      payment_intent: charge?.providerRef,
      amount: 2_500,
      currency: 'gbp',
      reason: 'fraudulent',
      status: 'needs_response',
    };
    await deliver('charge.dispute.created', dispute);
    await deliver('charge.dispute.closed', { ...dispute, status: 'lost' });
    expect((await store.findById(bought.giftId))?.status).toBe('charged_back');
  });
});

describe('erasure', () => {
  it('detaches the person from both ends and from the log, keeping the gift', async () => {
    const bought = await paidGift();
    const registered: {
      erase: (userId: string) => Promise<unknown>;
      exportFor: (userId: string) => Promise<unknown>;
    }[] = [];
    const contributor = new GiftDataRightsContributor(
      { register: (entry: (typeof registered)[number]) => void registered.push(entry) } as never,
      store,
    );
    contributor.onModuleInit();
    const [entry] = registered;

    expect(await entry?.exportFor(SENDER)).toMatchObject({
      gifts: [expect.objectContaining({ id: bought.giftId, role: 'sender', price: 2_500 })],
    });
    expect(await entry?.erase(SENDER)).toEqual({
      removed: {},
      retained: { gifts_sent: 1, gifts_received: 0 },
    });
    expect(await entry?.erase(FRIEND)).toEqual({
      removed: {},
      retained: { gifts_sent: 0, gifts_received: 1 },
    });
    const gift = await store.findById(bought.giftId);
    expect(gift).toMatchObject({ senderId: null, recipientUserId: null, status: 'active' });
    const actors = await dataSource.query<{ n: number }[]>(
      `SELECT count(*)::int AS n FROM gift_transitions WHERE actor_id IS NOT NULL`,
    );
    expect(actors).toEqual([{ n: 0 }]);
  });
});

// Keep the type import honest for readers who look for the envelope shape.
export type { DomainEventEnvelope };
