/* oxlint-disable no-await-in-loop -- operations here are applied in an order
   the assertions depend on; the concurrent case uses `Promise.all` on purpose. */
/**
 * The consumables wallet against PostgreSQL (P68 · `PAY-2`; PDD §13 "Ledger";
 * ADR-076).
 *
 * The acceptance — "ledger invariants; weekly grant + expiry" — over the real
 * migration, the real store and the real advisory lock:
 *
 *  - the **append-only ledger**: UPDATE, DELETE and TRUNCATE refused by the
 *    trigger, detaching `user_id` (erasure) allowed and nothing else;
 *  - the **CHECKs**: a negative balance, a lot below zero or above its
 *    quantity, a delta whose sign contradicts its reason, a grant with no key;
 *    `NULLS NOT DISTINCT` refusing a second global price;
 *  - **weekly grant + expiry** with a fake clock and no job: a grant lot
 *    appears at the first touch of a week, spends before a pack, and is
 *    expired at the period end by the next touch — and `walletViolations`
 *    over the rows PostgreSQL holds is empty after every step;
 *  - **concurrency**: twelve spends racing for five credits end as exactly
 *    five receipts, seven refusals and a zero balance, the invariant intact —
 *    a claim about the lock, not about the scheduler;
 *  - a **purchase** recorded pending, credited on `payment_intent.succeeded`
 *    exactly once across a redelivery;
 *  - **erasure** detaches and the balance snapshot goes.
 */

import { randomUUID } from 'node:crypto';

import { DataSource } from 'typeorm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  CONSUMABLE_KINDS,
  walletViolations,
  type ConsumableKind,
  type Decision,
  type FeatureKey,
} from '@jeiger/contracts';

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
import { CreateWallet1789004300000 } from '../../src/migrations/1789004300000-CreateWallet.js';
import { ConsumableBoostTerms1789008910000 } from '../../src/migrations/1789008910000-ConsumableBoostTerms.js';
import { WalletRevokeReason1789005910000 } from '../../src/migrations/1789005910000-WalletRevokeReason.js';
import { AuditService } from '../../src/modules/config/audit.service.js';
import { TransactionRow } from '../../src/modules/commerce/entities/transaction.entity.js';
import { LedgerStore } from '../../src/modules/commerce/ledger/ledger.store.js';
import { ConsumableCatalogService } from '../../src/modules/commerce/wallet/consumable-catalog.service.js';
import { ConsumablePurchaseService } from '../../src/modules/commerce/wallet/consumable-purchase.service.js';
import { WalletRefusedError } from '../../src/modules/commerce/wallet/wallet.port.js';
import { WalletService } from '../../src/modules/commerce/wallet/wallet.service.js';
import { WalletStore } from '../../src/modules/commerce/wallet/wallet.store.js';
import { PaymentIntentWebhookHandler } from '../../src/modules/commerce/webhooks/handlers/payment-intent.handler.js';
import { FeeResolverService } from '../../src/modules/monetization/fees/fee-resolver.service.js';
import { FeeScheduleRowEntity } from '../../src/modules/monetization/entities/fee-schedule.entity.js';
import { FeeStore } from '../../src/modules/monetization/fees/fee.store.js';
import { FakeStripeGateway, fakeConfig } from '../modules/commerce/support/commerce-fakes.js';
import {
  attributedLedger,
  expectEveryTransactionAttributed,
} from '../support/ledger-attribution.js';

const env = {
  DATABASE_URL: process.env['DATABASE_URL'] ?? '',
  DATABASE_POOL_MAX: 20,
  OTEL_SERVICE_NAME: 'jeiger-api-integration',
};

const ANNA = '68686868-aaaa-4aaa-8aaa-686868686801';
const ADMIN = '68686868-bbbb-4bbb-8bbb-686868686802';
const MONDAY = new Date('2026-09-14T00:00:00.000Z');
const DAY = 86_400_000;
const ENTITLEMENT = { userId: ANNA, audience: 'consumer' as const, country: 'GB' };

/** Weekly quota cells ending the Monday after `now`; absent keys deny at `plan`. */
class WeeklyResolver {
  now = MONDAY;
  readonly limits = new Map<FeatureKey, number>();
  async can(_context: unknown, key: FeatureKey): Promise<Decision> {
    const limit = this.limits.get(key);
    if (limit === undefined) return { allowed: false, reason: 'plan' };
    const weeks = Math.floor((this.now.getTime() - MONDAY.getTime()) / (7 * DAY));
    const resetsAt = new Date(MONDAY.getTime() + (weeks + 1) * 7 * DAY).toISOString();
    return { allowed: true, entitlement: { limit, remaining: limit, resetsAt } };
  }
}

let dataSource: DataSource;
let store: WalletStore;
let resolver: WeeklyResolver;
let wallet: WalletService;

const spend = (kind: ConsumableKind, key: string, now: Date) =>
  wallet.spend(
    { userId: ANNA, kind, entitlement: ENTITLEMENT, reference: `${kind}:x`, idempotencyKey: key },
    now,
  );

async function assertInvariants(userId = ANNA): Promise<void> {
  const balances = await store.balances(userId);
  for (const kind of CONSUMABLE_KINDS) {
    const violations = walletViolations({
      kind,
      balance: balances.get(kind) ?? 0,
      lots: await store.allLots(userId, kind),
      ledger: await store.ledgerOf(userId, kind),
    });
    expect(violations, kind).toEqual([]);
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
    CreateWallet1789004300000,
    // TASK-092g · the catalogue reads `consumable_skus.boost_json`.
    ConsumableBoostTerms1789008910000,
    // P78: the `revoke` reason, so the invariant runs against today's constraints.
    WalletRevokeReason1789005910000,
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
  store = new WalletStore(dataSource);
}, 120_000);

// P92a · TASK-092a's acceptance: every row a test left is attributed.
afterEach(async () => {
  await expectEveryTransactionAttributed(dataSource);
});

afterAll(async () => {
  if (dataSource.isInitialized) await dataSource.destroy();
});

beforeEach(async () => {
  // TRUNCATE is exactly what the two ledgers refuse, so the suite disables
  // their triggers for its own reset and puts them back — the only place any
  // code may.
  await dataSource.query('ALTER TABLE wallet_ledger DISABLE TRIGGER USER');
  await dataSource.query('ALTER TABLE transactions DISABLE TRIGGER USER');
  await dataSource.query(
    'TRUNCATE wallet_ledger, wallet_lots, wallet_balances, consumable_sku_prices, consumable_skus, transactions CASCADE',
  );
  await dataSource.query('ALTER TABLE transactions ENABLE TRIGGER USER');
  await dataSource.query('ALTER TABLE wallet_ledger ENABLE TRIGGER USER');
  resolver = new WeeklyResolver();
  wallet = new WalletService(store, resolver as never);
});

describe('the tables refuse what the rules forbid', () => {
  it('keeps the ledger append-only, allowing only the erasure detach', async () => {
    resolver.limits.set('dating.superswipe', 2);
    await spend('superswipe', 'a', MONDAY);

    await expect(
      dataSource.query(`UPDATE wallet_ledger SET delta = -2 WHERE reason = 'spend'`),
    ).rejects.toThrow(/append-only/u);
    await expect(dataSource.query(`DELETE FROM wallet_ledger`)).rejects.toThrow(/append-only/u);
    await expect(dataSource.query(`TRUNCATE wallet_ledger`)).rejects.toThrow(/append-only/u);
    await expect(
      dataSource.query(`UPDATE wallet_ledger SET user_id = NULL, reference = 'x'`),
    ).rejects.toThrow(/append-only/u);
    await dataSource.query(`UPDATE wallet_ledger SET user_id = NULL`);
    expect(
      await dataSource.query(`SELECT count(*)::int AS n FROM wallet_ledger WHERE user_id IS NULL`),
    ).toEqual([{ n: 2 }]);
  });

  it('refuses a negative balance, a lot out of range, a contradicting sign and a keyless grant', async () => {
    await expect(
      dataSource.query(
        `INSERT INTO wallet_balances (user_id, kind, balance) VALUES ($1, 'note', -1)`,
        [ANNA],
      ),
    ).rejects.toThrow(/wallet_balances_non_negative/u);
    await expect(
      dataSource.query(
        `INSERT INTO wallet_lots (user_id, kind, source, quantity, remaining, transaction_id)
         VALUES ($1, 'note', 'purchase', 2, 3, gen_random_uuid())`,
        [ANNA],
      ),
    ).rejects.toThrow(/wallet_lots_remaining_check/u);
    await expect(
      dataSource.query(
        `INSERT INTO wallet_lots (user_id, kind, source, quantity, remaining, expires_at)
         VALUES ($1, 'note', 'grant', 2, 2, now())`,
        [ANNA],
      ),
    ).rejects.toThrow(/wallet_lots_grant_keyed_check/u);
    const [lot] = await dataSource.query<{ id: string }[]>(
      `INSERT INTO wallet_lots (user_id, kind, source, quantity, remaining, transaction_id)
       VALUES ($1, 'note', 'purchase', 2, 2, gen_random_uuid()) RETURNING id`,
      [ANNA],
    );
    await expect(
      dataSource.query(
        `INSERT INTO wallet_ledger (user_id, kind, lot_id, reason, delta, balance_after)
         VALUES ($1, 'note', $2, 'spend', 1, 3)`,
        [ANNA, lot?.id],
      ),
    ).rejects.toThrow(/wallet_ledger_delta_sign_check/u);
  });

  it('holds one price per country and one global price per pack', async () => {
    const catalog = new ConsumableCatalogService(dataSource, new AuditService(dataSource));
    const sku = await catalog.create(
      {
        code: 'note-3',
        kind: 'note',
        quantity: 3,
        expiryDays: null,
        storeProducts: {},
        boost: null,
      },
      ADMIN,
    );
    expect(sku.active).toBe(false);
    await expect(
      dataSource.query(
        `INSERT INTO consumable_sku_prices (sku_id, country, currency, amount)
         VALUES ($1, NULL, 'USD', 100), ($1, NULL, 'EUR', 100)`,
        [sku.id],
      ),
    ).rejects.toThrow(/consumable_sku_prices_one_per_country/u);
    const priced = await catalog.setPrices(
      sku.id,
      [
        { country: null, currency: 'USD', amount: 299 },
        { country: 'GB', currency: 'GBP', amount: 249 },
      ],
      ADMIN,
    );
    expect(priced.prices).toEqual([
      { country: null, currency: 'USD', amount: 299 },
      { country: 'GB', currency: 'GBP', amount: 249 },
    ]);
    // Off sale, nothing is offered; on sale, each buyer sees their price.
    expect(await catalog.pricedFor('GB')).toEqual([]);
    await catalog.update(sku.id, { active: true }, ADMIN);
    expect((await catalog.pricedFor('GB'))[0]).toMatchObject({ amount: 249, currency: 'GBP' });
    expect((await catalog.pricedFor('FR'))[0]).toMatchObject({ amount: 299, currency: 'USD' });
    const audited = await dataSource.query<{ action: string }[]>(
      `SELECT action FROM admin_audit WHERE entity_id = $1 ORDER BY at, action`,
      [sku.id],
    );
    expect(audited.map((row) => row.action)).toEqual([
      'consumable_sku.create',
      'consumable_sku.set_prices',
      'consumable_sku.update',
    ]);
  });
});

describe('weekly grant + expiry (the acceptance), with a fake clock and no job', () => {
  it('grants at the first touch of a week, spends it before a pack, and expires the rest at the period end', async () => {
    await wallet.creditPurchase(
      {
        userId: ANNA,
        kind: 'superswipe',
        quantity: 3,
        expiresAt: null,
        transactionId: randomUUID(),
        skuId: randomUUID(),
      },
      MONDAY,
    );
    resolver.limits.set('dating.superswipe', 2);
    resolver.now = new Date(MONDAY.getTime() + 3 * DAY);

    expect((await spend('superswipe', 's1', resolver.now)).from).toBe('grant');
    await assertInvariants();

    resolver.now = new Date('2026-09-21T00:00:00.000Z');
    expect((await spend('superswipe', 's2', resolver.now)).from).toBe('grant');
    const reasons = await dataSource.query<{ reason: string; delta: number }[]>(
      `SELECT reason, delta FROM wallet_ledger WHERE user_id = $1 ORDER BY id`,
      [ANNA],
    );
    expect(reasons).toEqual([
      { reason: 'purchase', delta: 3 },
      { reason: 'grant', delta: 2 },
      { reason: 'spend', delta: -1 },
      { reason: 'expire', delta: -1 },
      { reason: 'grant', delta: 2 },
      { reason: 'spend', delta: -1 },
    ]);
    expect((await store.balances(ANNA)).get('superswipe')).toBe(4);
    await assertInvariants();
  });

  it('settles a wallet nobody touches through the sweep', async () => {
    resolver.limits.set('dating.note', 3);
    await wallet.view(ANNA, ENTITLEMENT, MONDAY);
    expect(await wallet.settleDue(new Date('2026-09-21T00:00:00.000Z'), 100)).toBe(1);
    expect((await store.balances(ANNA)).get('note')).toBe(0);
    expect(await wallet.settleDue(new Date('2026-09-21T01:00:00.000Z'), 100)).toBe(0);
    await assertInvariants();
  });
});

describe('concurrency', () => {
  it('ends twelve racing spends for five credits as five receipts and seven refusals', async () => {
    resolver.limits.set('dating.superswipe', 5);
    const outcomes = await Promise.allSettled(
      Array.from({ length: 12 }, async (_, index) =>
        spend('superswipe', `race-${String(index)}`, MONDAY),
      ),
    );
    const spent = outcomes.filter((outcome) => outcome.status === 'fulfilled');
    const refused = outcomes.filter(
      (outcome) => outcome.status === 'rejected' && outcome.reason instanceof WalletRefusedError,
    );
    expect(spent).toHaveLength(5);
    expect(refused).toHaveLength(7);
    expect((await store.balances(ANNA)).get('superswipe')).toBe(0);
    const grants = await dataSource.query<{ n: number }[]>(
      `SELECT count(*)::int AS n FROM wallet_lots WHERE user_id = $1 AND source = 'grant'`,
      [ANNA],
    );
    expect(grants).toEqual([{ n: 1 }]);
    await assertInvariants();
  });

  it('releases a racing pair of releases once', async () => {
    resolver.limits.set('dating.note', 1);
    const receipt = await spend('note', 'one', MONDAY);
    await Promise.all([wallet.release(receipt, MONDAY), wallet.release(receipt, MONDAY)]);
    expect((await store.balances(ANNA)).get('note')).toBe(1);
    await assertInvariants();
  });
});

describe('a purchase', () => {
  it('is recorded pending before Stripe and credited once on payment_intent.succeeded', async () => {
    const catalog = new ConsumableCatalogService(dataSource, new AuditService(dataSource));
    const sku = await catalog.create(
      {
        code: 'spotlight-2',
        kind: 'spotlight',
        quantity: 2,
        expiryDays: 30,
        storeProducts: {},
        boost: null,
      },
      ADMIN,
    );
    await catalog.setPrices(sku.id, [{ country: null, currency: 'USD', amount: 599 }], ADMIN);
    await catalog.update(sku.id, { active: true }, ADMIN);

    const ledgerStore = new LedgerStore(dataSource.getRepository(TransactionRow), dataSource);
    const config = fakeConfig();
    const ledger = attributedLedger(
      dataSource,
      ledgerStore,
      new FeeResolverService(new FeeStore(dataSource.getRepository(FeeScheduleRowEntity)), config),
    );
    const stripe = new FakeStripeGateway();
    const billing = {
      assertNotFrozen: async () => undefined,
      assertConfigured: () => undefined,
      ensureCustomer: async () => 'cus_anna',
      providerIdFor: async () => null,
    };
    const purchases = new ConsumablePurchaseService(
      catalog,
      billing as never,
      ledger,
      ledgerStore,
      wallet,
      stripe,
    );
    // P76: the gift half is never reached by a consumable row.
    const handler = new PaymentIntentWebhookHandler(
      ledger,
      purchases,
      {} as never,
      {} as never,
      { announce: async () => undefined } as never,
      // P86b: the ticket announcer, never reached by a consumable row.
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
    );

    const result = await purchases.purchase({
      userId: ANNA,
      request: { sku: 'spotlight-2' },
      region: 'GB',
    });
    const pending = await ledger.findById(result.transactionId);
    expect(pending).toMatchObject({
      type: 'consumable',
      status: 'pending',
      amount: 599,
      stream: 'consumables',
      feeAmount: 0,
    });
    expect((await store.balances(ANNA)).get('spotlight')).toBeUndefined();

    const event = { data: { object: { id: pending?.providerRef, metadata: {} } } };
    await handler.handle('payment_intent.succeeded', event);
    await handler.handle('payment_intent.succeeded', event);

    expect((await ledger.findById(result.transactionId))?.status).toBe('succeeded');
    expect((await store.balances(ANNA)).get('spotlight')).toBe(2);
    const lots = await store.allLots(ANNA, 'spotlight');
    expect(lots).toHaveLength(1);
    expect(lots[0]?.expiresAt).not.toBeNull();
    await assertInvariants();
  });
});

describe('erasure', () => {
  it('detaches the ledger and the lots and deletes the snapshot', async () => {
    resolver.limits.set('dating.note', 2);
    await spend('note', 'e', MONDAY);
    expect(await store.detach(ANNA)).toEqual({ ledger: 2, lots: 1, balances: 1 });
    const left = await dataSource.query<{ n: number }[]>(
      `SELECT count(*)::int AS n FROM wallet_ledger WHERE user_id IS NULL`,
    );
    expect(left).toEqual([{ n: 2 }]);
    expect(await store.balances(ANNA)).toEqual(new Map());
  });
});
