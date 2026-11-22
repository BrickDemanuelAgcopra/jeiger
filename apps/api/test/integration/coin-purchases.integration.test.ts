/* oxlint-disable no-await-in-loop -- migrations and deliveries run in the order the
   assertions depend on; the racing cases use `Promise.all` on purpose. */
/**
 * Buying RPS coins with money, against PostgreSQL (P102b · `RPS-8`, `MON-1`,
 * `PAY-2`; PDD §9.4, §13; ADR-147).
 *
 * TASK-102b's acceptance — **"webhook idempotency; refund/revoke tests; ledger
 * invariants after each"** — over every migration, the real ledger and fee
 * engine, the real payment-intent and dispute handlers, the real refund
 * service and the real `COIN_WALLET` (`VirtualGoodsService` over the P102a
 * tables):
 *
 * - a pack is sold as one Stripe payment, **age-gated before the card**, the
 *   ledger row `pending` before Stripe (type and stream `virtual_goods`, its
 *   fee resolved), coins credited **once** however often or concurrently the
 *   success arrives;
 * - a refund through the finance console takes back the share the money paid
 *   for (rounded up), a second refund the rest, a replay nothing; coins already
 *   spent are recorded **unrecovered** and the balance never goes negative;
 * - an open dispute changes nothing, a lost one takes the pack back, a won one
 *   leaves it; a reversal that lands before the credit is applied at once;
 * - the catalogue's guard and its one-product-one-thing rule.
 *
 * After every movement `coinLedgerViolations` runs over the rows PostgreSQL
 * holds, and `afterEach` asserts every `transactions` row is attributed.
 * Stripe is `FakeStripeGateway` (no Stripe test key in this repo, q476).
 */

import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { DataSource, type MigrationInterface } from 'typeorm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  AdminCoinPackSalesListSchema,
  coinLedgerViolations,
  configKey,
  type ConfigKey,
} from '@jeiger/contracts';

import { dataSourceOptionsFrom } from '../../src/infra/database/data-source.options.js';
import {
  CoinPackCatalogError,
  CoinPackCatalogService,
} from '../../src/modules/commerce/coins/coin-pack-catalog.service.js';
import {
  CoinPurchaseRejectedError,
  CoinPurchaseService,
} from '../../src/modules/commerce/coins/coin-purchase.service.js';
import { DisputeRow } from '../../src/modules/commerce/entities/commerce-ops.entity.js';
import { TransactionRow } from '../../src/modules/commerce/entities/transaction.entity.js';
import type { LedgerService } from '../../src/modules/commerce/ledger/ledger.service.js';
import { LedgerStore } from '../../src/modules/commerce/ledger/ledger.store.js';
import { RefundService } from '../../src/modules/commerce/refunds/refund.service.js';
import {
  ConsumableCatalogError,
  ConsumableCatalogService,
} from '../../src/modules/commerce/wallet/consumable-catalog.service.js';
import { DisputeWebhookHandler } from '../../src/modules/commerce/webhooks/handlers/dispute.handler.js';
import { PaymentIntentWebhookHandler } from '../../src/modules/commerce/webhooks/handlers/payment-intent.handler.js';
import { AuditService } from '../../src/modules/config/audit.service.js';
import { ConfigValueUnavailableError } from '../../src/modules/config/config-store.types.js';
import { VirtualGoodsService } from '../../src/modules/game/economy/virtual-goods.service.js';
import { VirtualGoodsStore } from '../../src/modules/game/economy/virtual-goods.store.js';
import { FeeScheduleRowEntity } from '../../src/modules/monetization/entities/fee-schedule.entity.js';
import { FeeResolverService } from '../../src/modules/monetization/fees/fee-resolver.service.js';
import { FeeStore } from '../../src/modules/monetization/fees/fee.store.js';
import { FakeStripeGateway } from '../modules/commerce/support/commerce-fakes.js';
import {
  attributedLedger,
  expectEveryTransactionAttributed,
} from '../support/ledger-attribution.js';

const env = {
  DATABASE_URL: process.env['DATABASE_URL'] ?? '',
  DATABASE_POOL_MAX: 20,
  OTEL_SERVICE_NAME: 'jeiger-api-integration',
};

const MIGRATIONS_DIR = join(import.meta.dirname, '../../src/migrations');
const ANNA = '102b102b-aaaa-4aaa-8aaa-102b102b0001';
const KID = '102b102b-bbbb-4bbb-8bbb-102b102b0002';
const NOBODY = '102b102b-cccc-4ccc-8ccc-102b102b0003';
const ADMIN = '102b102b-dddd-4ddd-8ddd-102b102b0004';
const APPLE_500 = 'jeiger.coins.500';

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

/** `ConfigStore` as the services read it: the catalogued defaults the economy and billing need. */
class TestConfig {
  readonly values = new Map<string, unknown>([
    ['virtual_goods.min_age_years', 18],
    ['billing.refund_window_days', 14],
  ]);
  async get(key: ConfigKey): Promise<unknown> {
    if (this.values.has(key)) return this.values.get(key);
    // Everything else at its catalogued default (the fee resolver's
    // `commerce.fee_schedule_ref` among them — without it, it charges no fee).
    const fallback = configKey(key)?.default;
    if (fallback !== undefined) return fallback;
    throw new ConfigValueUnavailableError(key);
  }
}

const ages = new Map<string, number | undefined>();

let dataSource: DataSource;
let config: TestConfig;
let stripe: FakeStripeGateway;
let ledger: LedgerService;
let goods: VirtualGoodsService;
let goodsStore: VirtualGoodsStore;
let catalog: CoinPackCatalogService;
let coins: CoinPurchaseService;
let refunds: RefundService;
let intents: PaymentIntentWebhookHandler;
let disputes: DisputeWebhookHandler;
let consumables: ConsumableCatalogService;
let packId: string;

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
}, 300_000);

// P92a · every row a test left is attributed, a coin purchase like any other.
afterEach(async () => {
  await expectEveryTransactionAttributed(dataSource);
});

afterAll(async () => {
  if (dataSource.isInitialized) await dataSource.destroy();
});

beforeEach(async () => {
  await dataSource.query('ALTER TABLE coin_ledger DISABLE TRIGGER USER');
  await dataSource.query(
    'TRUNCATE user_cosmetic_equips, user_inventory, coin_ledger, coin_balances CASCADE',
  );
  await dataSource.query('ALTER TABLE coin_ledger ENABLE TRIGGER USER');
  await dataSource.query('DELETE FROM coin_pack_purchases');
  await dataSource.query('DELETE FROM coin_pack_prices');
  await dataSource.query('DELETE FROM coin_packs');
  await dataSource.query('DELETE FROM consumable_sku_prices');
  await dataSource.query('DELETE FROM consumable_skus');
  await dataSource.query('DELETE FROM disputes');
  await dataSource.query('DELETE FROM transactions WHERE parent_transaction_id IS NOT NULL');
  await dataSource.query('DELETE FROM transactions');
  await dataSource.query('DELETE FROM fee_schedule');
  await dataSource.query(
    `DELETE FROM virtual_goods WHERE NOT default_owned AND sku NOT IN ('phobos', 'tycho')`,
  );
  // MON-1 · the "virtual-goods price" stream: 30% to the platform, in pounds.
  await dataSource.query(
    `INSERT INTO fee_schedule (stream, region, effective_date, fee_type, value, currency)
     VALUES ('virtual_goods', NULL, '2026-01-01', 'pct', 3000, 'GBP')`,
  );

  ages.clear();
  ages.set(ANNA, 30);
  ages.set(KID, 17);
  config = new TestConfig();
  stripe = new FakeStripeGateway();
  const ledgerStore = new LedgerStore(dataSource.getRepository(TransactionRow), dataSource);
  ledger = attributedLedger(
    dataSource,
    ledgerStore,
    new FeeResolverService(
      new FeeStore(dataSource.getRepository(FeeScheduleRowEntity)),
      config as never,
    ),
  );
  goodsStore = new VirtualGoodsStore(dataSource);
  goods = new VirtualGoodsService(
    goodsStore,
    config as never,
    { isOn: async () => true } as never,
    { ageYearsOf: async (userId: string) => ages.get(userId) } as never,
  );
  const audit = new AuditService(dataSource);
  const plans = { planForStoreProduct: async () => null };
  catalog = new CoinPackCatalogService(dataSource, audit, plans as never);
  const billing = {
    assertNotFrozen: async () => undefined,
    assertConfigured: () => undefined,
    ensureCustomer: async (userId: string) =>
      stripe.ensureCustomer({ userId, existingCustomerId: null }),
    providerIdFor: async () => 'pm_saved',
  };
  coins = new CoinPurchaseService(catalog, billing as never, ledger, dataSource, goods, stripe);
  refunds = new RefundService(ledger, ledgerStore, config as never, audit, stripe);
  const announcer = { announce: async () => undefined };
  const lifetime = {
    fulfil: async () => false,
    reconcile: async () => undefined,
    isLifetimeSale: async () => false,
  };
  intents = new PaymentIntentWebhookHandler(
    ledger,
    { fulfil: async () => false } as never,
    {} as never,
    {} as never,
    announcer as never,
    announcer as never,
    announcer as never,
    lifetime as never,
    coins,
    { announce: async () => undefined } as never,
    // P103b: the donation announcer, which ignores every row that is not a donation.
    { announce: async () => undefined } as never,
    // P106b: the partner statement announcer, which ignores every row that is not a statement.
    { announce: async () => undefined } as never,
    { announce: async () => undefined } as never,
    { announce: async () => undefined } as never,
    { announce: async () => undefined } as never,
  );
  disputes = new DisputeWebhookHandler(
    dataSource.getRepository(DisputeRow),
    ledger,
    {} as never,
    {} as never,
    announcer as never,
    lifetime as never,
    coins,
    { announce: async () => undefined } as never,
    // P103b: the donation announcer, which ignores every row that is not a donation.
    { announce: async () => undefined } as never,
  );
  consumables = new ConsumableCatalogService(dataSource, audit);

  // Five hundred coins for £4.99 in GB, on sale, mapped at the App Store.
  const pack = await catalog.create(
    { code: 'coins-500', coins: 500, storeProducts: { apple: APPLE_500 } },
    ADMIN,
  );
  await catalog.setPrices(pack.id, [{ country: 'GB', currency: 'GBP', amount: 499 }], ADMIN);
  await catalog.update(pack.id, { active: true }, ADMIN);
  packId = pack.id;
});

/* ---------------------------------------------------------------- helpers */

async function assertInvariants(userId = ANNA): Promise<void> {
  const rows = await goodsStore.ledgerOf(userId);
  expect(
    coinLedgerViolations({ balance: await goodsStore.balanceOf(userId), ledger: rows }),
  ).toEqual([]);
}

const balance = (userId = ANNA) => goodsStore.balanceOf(userId);

const succeeded = (intentId: string) => ({
  data: { object: { id: intentId, metadata: {} } },
});

/** Buy for Anna and deliver the success twice, as Stripe may. */
async function buy(key = 'k-1') {
  const result = await coins.purchase({
    userId: ANNA,
    request: { pack: 'coins-500', paymentMethodId: null },
    region: 'GB',
    idempotencyKey: `coins:${key}`,
  });
  const charge = await ledger.findById(result.transactionId);
  const intentId = charge?.providerRef as string;
  stripe.settleIntent(intentId, 'succeeded');
  await intents.handle('payment_intent.succeeded', succeeded(intentId));
  await intents.handle('payment_intent.succeeded', succeeded(intentId));
  return { chargeId: result.transactionId, intentId };
}

const dispute = (id: string, intentId: string, status: string) => ({
  data: {
    object: {
      id,
      payment_intent: intentId,
      amount: 499,
      currency: 'gbp',
      reason: 'fraudulent',
      status,
    },
  },
});

const refusalOf = async (work: Promise<unknown>): Promise<string> => {
  try {
    await work;
  } catch (error) {
    if (error instanceof CoinPurchaseRejectedError) return error.reason;
    if (error instanceof CoinPackCatalogError) return error.reason;
    if (error instanceof ConsumableCatalogError) return error.reason;
    throw error;
  }
  return 'allowed';
};

/* ================================================================= sale */

describe('a pack is one Stripe payment, and its coins arrive once', () => {
  it('records the charge pending with its fee, and credits nothing until the money arrives', async () => {
    const result = await coins.purchase({
      userId: ANNA,
      request: { pack: 'coins-500', paymentMethodId: null },
      region: 'GB',
      idempotencyKey: 'coins:first',
    });
    expect(result).toMatchObject({
      status: 'pending',
      pack: { code: 'coins-500', coins: 500, currency: 'GBP', amount: 499 },
    });
    expect(result.clientSecret).toMatch(/_secret_test$/u);

    const charge = await ledger.findById(result.transactionId);
    expect(charge).toMatchObject({
      type: 'virtual_goods',
      stream: 'virtual_goods',
      status: 'pending',
      amount: 499,
      // 30% of 499, half-up.
      feeAmount: 150,
      currency: 'GBP',
      payerId: ANNA,
    });
    expect(await coins.stateOf(result.transactionId)).toMatchObject({
      coins: 500,
      creditedAt: null,
    });
    // P102d · a pending charge is a purchase the console counts, not coins credited.
    expect(await catalog.sales()).toEqual([
      {
        packId,
        purchases: 1,
        credited: 0,
        coinsCredited: 0,
        coinsRevoked: 0,
        coinsUnrecovered: 0,
      },
    ]);
    expect(await balance()).toBe(0);
    expect(stripe.calls.find((call) => call.method === 'createPaymentIntent')?.args).toMatchObject({
      amount: 499,
      idempotencyKey: 'coins:first',
    });
  });

  it('credits once however often Stripe says so, and a declined card credits nothing', async () => {
    const { chargeId } = await buy();
    expect(await balance()).toBe(500);
    expect(await coins.stateOf(chargeId)).toMatchObject({ creditedAt: expect.any(Date) });
    const rows = await goodsStore.ledgerOf(ANNA);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ reason: 'purchase', delta: 500, reference: chargeId });
    await assertInvariants();

    // A second purchase whose card fails.
    const declined = await coins.purchase({
      userId: ANNA,
      request: { pack: 'coins-500', paymentMethodId: null },
      region: 'GB',
      idempotencyKey: 'coins:declined',
    });
    const intentId = (await ledger.findById(declined.transactionId))?.providerRef as string;
    await intents.handle('payment_intent.payment_failed', {
      data: { object: { id: intentId, last_payment_error: { code: 'card_declined' } } },
    });
    expect((await ledger.findById(declined.transactionId))?.status).toBe('failed');
    expect(await coins.fulfil(declined.transactionId)).toBe(false);
    expect(await balance()).toBe(500);
    await assertInvariants();
  });

  it('credits once when eight deliveries race', async () => {
    const result = await coins.purchase({
      userId: ANNA,
      request: { pack: 'coins-500', paymentMethodId: null },
      region: 'GB',
      idempotencyKey: 'coins:race',
    });
    const intentId = (await ledger.findById(result.transactionId))?.providerRef as string;
    stripe.settleIntent(intentId, 'succeeded');
    await Promise.all(
      Array.from({ length: 8 }, () =>
        intents.handle('payment_intent.succeeded', succeeded(intentId)),
      ),
    );
    expect(await balance()).toBe(500);
    expect(await goodsStore.ledgerOf(ANNA)).toHaveLength(1);
    await assertInvariants();
  });

  it('claims an uncited row by the metadata JEIGER set, when the webhook beats the checkout', async () => {
    const result = await coins.purchase({
      userId: ANNA,
      request: { pack: 'coins-500', paymentMethodId: null },
      region: 'GB',
      idempotencyKey: 'coins:early',
    });
    const intentId = (await ledger.findById(result.transactionId))?.providerRef as string;
    // As if the checkout had not cited the intent yet.
    await dataSource.query('UPDATE transactions SET provider_ref = NULL WHERE id = $1', [
      result.transactionId,
    ]);
    await intents.handle('payment_intent.succeeded', {
      data: {
        object: { id: intentId, metadata: { jeiger_transaction_id: result.transactionId } },
      },
    });
    expect(await balance()).toBe(500);
    await assertInvariants();
  });

  it('asks the age gate before the card: 17 and an unknown age buy nothing, and nothing is recorded', async () => {
    for (const [userId, reason] of [
      [KID, 'age'],
      [NOBODY, 'age_unknown'],
    ] as const) {
      expect(
        await refusalOf(
          coins.purchase({
            userId,
            request: { pack: 'coins-500', paymentMethodId: null },
            region: 'GB',
          }),
        ),
      ).toBe(reason);
    }
    // A region that raises the floor refuses an adult under it.
    config.values.set('virtual_goods.min_age_years', 31);
    expect(
      await refusalOf(
        coins.purchase({
          userId: ANNA,
          request: { pack: 'coins-500', paymentMethodId: null },
          region: 'GB',
        }),
      ),
    ).toBe('age');
    expect(await dataSource.query('SELECT 1 FROM transactions')).toHaveLength(0);
    expect(stripe.calls.filter((call) => call.method === 'createPaymentIntent')).toHaveLength(0);
  });

  it('sells only a pack on sale and priced where the payer is', async () => {
    const purchase = (pack: string, region: string) =>
      refusalOf(coins.purchase({ userId: ANNA, request: { pack, paymentMethodId: null }, region }));
    expect(await purchase('coins-500', 'FR')).toBe('not_sold_here');
    expect(await purchase('coins-9999', 'GB')).toBe('not_found');
    await catalog.update(packId, { active: false }, ADMIN);
    expect(await purchase('coins-500', 'GB')).toBe('not_found');
    expect(await catalog.pricedFor('GB')).toEqual([]);
  });
});

/* ============================================================= reversals */

describe('a refund takes back what the money paid for', () => {
  it('takes the refunded share (rounded up), then the rest, and a replay takes nothing', async () => {
    const { chargeId } = await buy();
    // £1.50 of £4.99: ⌈500 × 150 / 499⌉ = 151 coins.
    await refunds.refund({
      transactionId: chargeId,
      actorId: ADMIN,
      amount: 150,
      surface: 'admin',
      enforceWindow: false,
    });
    expect(await coins.reconcile(chargeId)).toBe(151);
    expect(await balance()).toBe(349);
    await assertInvariants();

    expect(await coins.reconcile(chargeId)).toBe(0);
    expect(await balance()).toBe(349);

    await refunds.refund({
      transactionId: chargeId,
      actorId: ADMIN,
      surface: 'admin',
      enforceWindow: false,
    });
    expect(await coins.reconcile(chargeId)).toBe(349);
    expect(await balance()).toBe(0);
    expect(await coins.stateOf(chargeId)).toMatchObject({
      revokedCoins: 500,
      unrecoveredCoins: 0,
    });
    const reasons = (await goodsStore.ledgerOf(ANNA)).map((row) => [row.reason, row.delta]);
    expect(reasons).toEqual([
      ['purchase', 500],
      ['revoke', -151],
      ['revoke', -349],
    ]);
    await assertInvariants();
  });

  it('records coins already spent as unrecovered, never overdraws, and leaves the item bought', async () => {
    const { chargeId } = await buy();
    const item = await goods.createItem(
      {
        sku: 'nebula',
        kind: 'arena_theme',
        name: 'Nebula',
        description: '',
        rarity: 'rare',
        dropRate: null,
        priceCoins: 400,
        defaultOwned: false,
        active: true,
        assets: { floor: '#111111', grid: '#222222', accent: '#333333' },
      },
      async () => undefined,
    );
    await goods.purchase({ userId: ANNA, itemId: item.id, idempotencyKey: 'nebula' });
    expect(await balance()).toBe(100);

    await refunds.refund({
      transactionId: chargeId,
      actorId: ADMIN,
      surface: 'admin',
      enforceWindow: false,
    });
    expect(await coins.reconcile(chargeId)).toBe(100);
    expect(await balance()).toBe(0);
    expect(await coins.stateOf(chargeId)).toMatchObject({
      revokedCoins: 100,
      unrecoveredCoins: 400,
    });
    // P102d · the console's figure: totals per pack in the wire shape, and a
    // pack nobody bought is absent rather than a row of zeros.
    const unsold = await catalog.create(
      { code: 'coins-unsold', coins: 5, storeProducts: {} },
      ADMIN,
    );
    const sales = AdminCoinPackSalesListSchema.parse({ items: await catalog.sales() });
    expect(sales.items).toEqual([
      {
        packId,
        purchases: 1,
        credited: 1,
        coinsCredited: 500,
        coinsRevoked: 100,
        coinsUnrecovered: 400,
      },
    ]);
    expect(sales.items.map((row) => row.packId)).not.toContain(unsold.id);
    // Coins earned later are not clawed back by a replay: the purchase is settled.
    await goods.credit({
      userId: ANNA,
      reason: 'adjustment',
      amount: 50,
      reference: 'later',
      idempotencyKey: 'later',
    });
    expect(await coins.reconcile(chargeId)).toBe(0);
    expect(await balance()).toBe(50);
    expect((await goodsStore.inventoryOf(ANNA)).map((row) => row.itemId)).toContain(item.id);
    await assertInvariants();
  });

  it('holds the coins through an open dispute, takes them on a lost one, and leaves them on a won one', async () => {
    const lost = await buy('lost');
    const won = await buy('won');

    await disputes.handle(
      'charge.dispute.created',
      dispute('dp_lost', lost.intentId, 'needs_response'),
    );
    await disputes.handle(
      'charge.dispute.created',
      dispute('dp_won', won.intentId, 'needs_response'),
    );
    // `disputed` is undecided; a console reconcile in the meantime changes nothing either.
    expect(await coins.reconcile(lost.chargeId)).toBe(0);
    expect(await balance()).toBe(1_000);

    await disputes.handle('charge.dispute.closed', dispute('dp_lost', lost.intentId, 'lost'));
    expect((await ledger.findById(lost.chargeId))?.status).toBe('reversed');
    expect(await balance()).toBe(500);
    await assertInvariants();

    await disputes.handle('charge.dispute.closed', dispute('dp_won', won.intentId, 'won'));
    expect((await ledger.findById(won.chargeId))?.status).toBe('succeeded');
    expect(await balance()).toBe(500);
    // A redelivered close changes nothing.
    await disputes.handle('charge.dispute.closed', dispute('dp_lost', lost.intentId, 'lost'));
    expect(await balance()).toBe(500);
    await assertInvariants();
  });

  it('applies a reversal that landed before the credit as soon as the credit is made', async () => {
    const result = await coins.purchase({
      userId: ANNA,
      request: { pack: 'coins-500', paymentMethodId: null },
      region: 'GB',
      idempotencyKey: 'coins:late',
    });
    // The money arrived and was refunded before any success reached JEIGER.
    await ledger.advance(result.transactionId, 'succeeded');
    await refunds.refund({
      transactionId: result.transactionId,
      actorId: ADMIN,
      surface: 'admin',
      enforceWindow: false,
    });
    expect(await coins.reconcile(result.transactionId)).toBe(0);

    expect(await coins.fulfil(result.transactionId)).toBe(true);
    expect(await balance()).toBe(0);
    expect((await goodsStore.ledgerOf(ANNA)).map((row) => row.reason)).toEqual([
      'purchase',
      'revoke',
    ]);
    await assertInvariants();
  });

  it('refuses a purchase row that takes back more than it bought, and one taken from coins never given', async () => {
    const { chargeId } = await buy();
    await expect(
      dataSource.query(
        'UPDATE coin_pack_purchases SET revoked_coins = 400, unrecovered_coins = 101 WHERE transaction_id = $1',
        [chargeId],
      ),
    ).rejects.toThrow(/coin_pack_purchases_reversal_check/u);
    await expect(
      dataSource.query(
        'UPDATE coin_pack_purchases SET credited_at = NULL, revoked_coins = 1 WHERE transaction_id = $1',
        [chargeId],
      ),
    ).rejects.toThrow(/coin_pack_purchases_credited_check/u);
  });
});

/* ============================================================= catalogue */

describe('the catalogue', () => {
  it('refuses a code that names money or chance, and audits what it writes', async () => {
    expect(
      await refusalOf(
        catalog.create({ code: 'cash-1000', coins: 1_000, storeProducts: {} }, ADMIN),
      ),
    ).toBe('compliance');
    expect(
      await refusalOf(
        catalog.create({ code: 'mystery-coins', coins: 10, storeProducts: {} }, ADMIN),
      ),
    ).toBe('compliance');
    expect(
      await refusalOf(catalog.create({ code: 'coins-500', coins: 5, storeProducts: {} }, ADMIN)),
    ).toBe('code_taken');
    const audits = await dataSource.query<{ action: string }[]>(
      `SELECT action FROM admin_audit WHERE entity_type = 'coin_pack' AND entity_id = $1 ORDER BY id`,
      [packId],
    );
    expect(audits.map((row) => row.action).toSorted()).toEqual([
      'coin_pack.create',
      'coin_pack.set_prices',
      'coin_pack.update',
    ]);
  });

  it('maps one store product to one thing, in both catalogues', async () => {
    expect(
      await refusalOf(
        catalog.create({ code: 'coins-50', coins: 50, storeProducts: { apple: APPLE_500 } }, ADMIN),
      ),
    ).toBe('product_taken');
    expect(
      await refusalOf(
        consumables.create(
          {
            code: 'notes-5',
            kind: 'note',
            quantity: 5,
            expiryDays: null,
            storeProducts: { apple: APPLE_500 },
            boost: null,
          },
          ADMIN,
        ),
      ),
    ).toBe('product_taken');
    await consumables.create(
      {
        code: 'notes-5',
        kind: 'note',
        quantity: 5,
        expiryDays: null,
        storeProducts: { google: 'jeiger.notes.5' },
        boost: null,
      },
      ADMIN,
    );
    expect(
      await refusalOf(
        catalog.update(packId, { storeProducts: { google: 'jeiger.notes.5' } }, ADMIN),
      ),
    ).toBe('product_taken');
    expect((await catalog.byStoreProduct('apple', APPLE_500))?.code).toBe('coins-500');
    expect(await catalog.storePacks('apple')).toEqual([
      { pack: 'coins-500', coins: 500, productId: APPLE_500 },
    ]);
  });
});
