/* oxlint-disable no-await-in-loop -- deliveries are applied in the order the
   assertions depend on. */
/**
 * App Store and Google Play billing, end to end against PostgreSQL (P78 ·
 * TASK-078; `PAY-1` mobile; ADR-086).
 *
 * The acceptance is "sandbox purchase → webhook → entitlement live;
 * replay-safe; restore works". This repository has no Apple Developer or Play
 * Console account (IMPLEMENTATION_PLAN §5), so — the P26 precedent for Stripe —
 * everything a forger would have to beat is real and everything that needs a
 * vendor account is a fake:
 *
 * - **real**: Apple's `SignedDataVerifier` over a chain this suite generates
 *   with Apple's certificate-policy OIDs; Google's `OAuth2Client` over a push
 *   token this suite signs; the migrations, the row locks, the unique keys, the
 *   `user_subscriptions` projection (`SubscriptionWriterService`), the ledger,
 *   the fee engine and the wallet.
 * - **fake**: the App Store Server API and the Play Developer API — calls that
 *   need credentials — behind `APP_STORE_GATEWAY` and `PLAY_GATEWAY`.
 */

import { generateKeyPairSync, randomUUID, sign as signWith } from 'node:crypto';

import { BadRequestException } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { coinLedgerViolations, subscriptionEntitles, walletViolations } from '@jeiger/contracts';

import { dataSourceOptionsFrom } from '../../src/infra/database/data-source.options.js';
import { CreateConfigAndAdminAudit1789000000000 } from '../../src/migrations/1789000000000-CreateConfigAndAdminAudit.js';
import { CreatePlansAndQuotas1789000700000 } from '../../src/migrations/1789000700000-CreatePlansAndQuotas.js';
import { ListingUserSubscriptions1789019300000 } from '../../src/migrations/1789019300000-ListingUserSubscriptions.js';
import { CreateCommerceTables1789001900000 } from '../../src/migrations/1789001900000-CreateCommerceTables.js';
import { TransactionAttribution1789008500000 } from '../../src/migrations/1789008500000-TransactionAttribution.js';
import { TransactionBrand1789011610000 } from '../../src/migrations/1789011610000-TransactionBrand.js';
import { LifetimePlans1789008600000 } from '../../src/migrations/1789008600000-LifetimePlans.js';
import { PriceBooks1789008700000 } from '../../src/migrations/1789008700000-PriceBooks.js';
import { OrganizerPlanPricing1789008800000 } from '../../src/migrations/1789008800000-OrganizerPlanPricing.js';
import { OrganizerSubscriptionQuantity1789008810000 } from '../../src/migrations/1789008810000-OrganizerSubscriptionQuantity.js';
import { ListingBillingSubscriptions1789019310000 } from '../../src/migrations/1789019310000-ListingBillingSubscriptions.js';
import { CreateWallet1789004300000 } from '../../src/migrations/1789004300000-CreateWallet.js';
import { ConsumableBoostTerms1789008910000 } from '../../src/migrations/1789008910000-ConsumableBoostTerms.js';
import { StoreBilling1789005900000 } from '../../src/migrations/1789005900000-StoreBilling.js';
import { WalletRevokeReason1789005910000 } from '../../src/migrations/1789005910000-WalletRevokeReason.js';
import { CreateVirtualGoods1789010430000 } from '../../src/migrations/1789010430000-CreateVirtualGoods.js';
import { CreateCoinPacks1789010440000 } from '../../src/migrations/1789010440000-CreateCoinPacks.js';
import { CoinPackCatalogService } from '../../src/modules/commerce/coins/coin-pack-catalog.service.js';
import { CoinPurchaseService } from '../../src/modules/commerce/coins/coin-purchase.service.js';
import { VirtualGoodsService } from '../../src/modules/game/economy/virtual-goods.service.js';
import { VirtualGoodsStore } from '../../src/modules/game/economy/virtual-goods.store.js';
import { BillingSubscriptionRow } from '../../src/modules/commerce/entities/billing.entity.js';
import { WebhookEventRow } from '../../src/modules/commerce/entities/commerce-ops.entity.js';
import { TransactionRow } from '../../src/modules/commerce/entities/transaction.entity.js';
import { LedgerStore, toContract } from '../../src/modules/commerce/ledger/ledger.store.js';
import { AppleSignedData } from '../../src/modules/commerce/store/apple-signed-data.js';
import type {
  AppStoreGatewayPort,
  AppStoreSubscriptionStatus,
} from '../../src/modules/commerce/store/app-store.gateway.js';
import { GooglePushVerifier } from '../../src/modules/commerce/store/google-push-verifier.js';
import type {
  PlayGatewayPort,
  PlayProductPurchase,
  PlaySubscription,
} from '../../src/modules/commerce/store/play.gateway.js';
import { StoreAccountStore } from '../../src/modules/commerce/store/store-account.store.js';
import {
  StoreBillingService,
  StoreRejectedError,
} from '../../src/modules/commerce/store/store-billing.service.js';
import { StoreWebhookController } from '../../src/modules/commerce/store/store-webhook.controller.js';
import { LifetimePurchaseService } from '../../src/modules/commerce/subscriptions/lifetime-purchase.service.js';
import {
  SubscriptionRejectedError,
  SubscriptionService,
} from '../../src/modules/commerce/subscriptions/subscription.service.js';
import { SubscriptionStore } from '../../src/modules/commerce/subscriptions/subscription.store.js';
import { AuditService } from '../../src/modules/config/audit.service.js';
import { ConsumableCatalogService } from '../../src/modules/commerce/wallet/consumable-catalog.service.js';
import { ConsumablePurchaseService } from '../../src/modules/commerce/wallet/consumable-purchase.service.js';
import { WalletService } from '../../src/modules/commerce/wallet/wallet.service.js';
import { WalletStore } from '../../src/modules/commerce/wallet/wallet.store.js';
import { CommerceMetrics } from '../../src/modules/commerce/webhooks/commerce-metrics.js';
import { WebhookLogStore } from '../../src/modules/commerce/webhooks/webhook-log.store.js';
import { Plan } from '../../src/modules/entitlement/entities/plan.entity.js';
import { UserSubscriptionRow } from '../../src/modules/entitlement/entities/user-subscription.entity.js';
import { PlanPricingService } from '../../src/modules/entitlement/subscriptions/plan-pricing.service.js';
import {
  PlanPriceRow,
  PriceTestRow,
} from '../../src/modules/entitlement/entities/price-book.entity.js';
import { SubscriptionWriterService } from '../../src/modules/entitlement/subscriptions/subscription-writer.service.js';
import { FeeScheduleRowEntity } from '../../src/modules/monetization/entities/fee-schedule.entity.js';
import { FeeResolverService } from '../../src/modules/monetization/fees/fee-resolver.service.js';
import { FeeStore } from '../../src/modules/monetization/fees/fee.store.js';
import {
  appleRenewalInfo,
  appleTestChain,
  appleTransaction,
  type AppleTestChain,
} from '../support/apple-signing.js';
import {
  FakeStripeGateway,
  fakeConfig,
  organizerSeatsOver,
} from '../modules/commerce/support/commerce-fakes.js';
import {
  attributedLedger,
  expectEveryTransactionAttributed,
} from '../support/ledger-attribution.js';

const env = {
  DATABASE_URL: process.env['DATABASE_URL'] ?? '',
  DATABASE_POOL_MAX: 10,
  OTEL_SERVICE_NAME: 'jeiger-api-integration',
};

const ALICE = '78787878-aaaa-4aaa-8aaa-787878787801';
const BEN = '78787878-bbbb-4bbb-8bbb-787878787802';
const BUNDLE = 'app.jeiger.test';
const APP_APPLE_ID = 1_234_567_890;
const PACKAGE = 'app.jeiger.test';
const PLUS = 'jeiger.plus.monthly';
const NOTES = 'jeiger.notes.5';
const LIFE = 'jeiger.plus.lifetime';
const COINS = 'jeiger.coins.500';
const PUSH_AUDIENCE = 'https://api.jeiger.test/api/v1/webhooks/google';
const PUSH_ACCOUNT = 'rtdn@jeiger-test.iam.gserviceaccount.com';
const T0 = Date.parse('2026-09-19T10:00:00Z');
const DAY = 86_400_000;
const NOW = new Date(T0 + 60_000);

class FakeAppStore implements AppStoreGatewayPort {
  readonly statuses = new Map<string, AppStoreSubscriptionStatus>();
  async subscriptionStatus(originalTransactionId: string) {
    return this.statuses.get(originalTransactionId) ?? null;
  }
}

class FakePlay implements PlayGatewayPort {
  readonly subscriptions = new Map<string, PlaySubscription>();
  readonly products = new Map<string, PlayProductPurchase>();
  readonly acknowledged: string[] = [];
  readonly consumed: string[] = [];
  packageName() {
    return PACKAGE;
  }
  async getSubscription(token: string) {
    return this.subscriptions.get(token) ?? null;
  }
  async getProduct(_productId: string, token: string) {
    return this.products.get(token) ?? null;
  }
  async acknowledgeSubscription(_productId: string, token: string) {
    this.acknowledged.push(token);
  }
  async consumeProduct(_productId: string, token: string) {
    this.consumed.push(token);
  }
  async acknowledgeProduct(_productId: string, token: string) {
    this.acknowledged.push(token);
  }
}

let dataSource: DataSource;
let chain: AppleTestChain;
let appStore: FakeAppStore;
let play: FakePlay;
let store: StoreBillingService;
let subscriptions: SubscriptionService;
let walletStore: WalletStore;
let ledgerStore: LedgerStore;
let coinStore: VirtualGoodsStore;
let webhooks: StoreWebhookController;
let publishes: { name: string; subject: { id: string } }[];
let plusPlanId: string;
let lifetimePlanId: string;
let config: ReturnType<typeof fakeConfig>;
const pushKey = generateKeyPairSync('rsa', { modulusLength: 2048 });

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
    StoreBilling1789005900000,
    WalletRevokeReason1789005910000,
    // P92a · `partner_id`, `billing_subscriptions.region`, attribution frozen.
    TransactionAttribution1789008500000,
    // TASK-107b · `transactions.brand_id`, which `TransactionRow` declares.
    TransactionBrand1789011610000,
    // TASK-092b · `perpetual`, `purchase_transaction_id`, the 3- and 6-month intervals.
    LifetimePlans1789008600000,
    // TASK-092c · `plan_prices`, `price_tests`, the sale's price row and test variant.
    PriceBooks1789008700000,
    OrganizerPlanPricing1789008800000,
    OrganizerSubscriptionQuantity1789008810000,
    ListingBillingSubscriptions1789019310000,
    // P102b · coin packs, and the coin ledger they credit.
    CreateVirtualGoods1789010430000,
    CreateCoinPacks1789010440000,
  ]) {
    await new Migration().up(runner);
  }
  await runner.release();

  // Plus, mapped to the same product id at both stores, £9.99 list.
  const plan = await dataSource.getRepository(Plan).save(
    dataSource.getRepository(Plan).create({
      slug: 'plus_store_test',
      audience: 'consumer',
      name: 'Plus',
      interval: 'monthly',
      priceJson: { amount: 999, currency: 'GBP' },
      status: 'active',
      storeProductsJson: { apple: PLUS, google: PLUS },
    }),
  );
  plusPlanId = plan.id;

  // TASK-092b · Plus for life: an App Store non-consumable and a Play one-time
  // product, £49.99 list.
  const lifetime = await dataSource.getRepository(Plan).save(
    dataSource.getRepository(Plan).create({
      slug: 'plus_lifetime_store_test',
      audience: 'consumer',
      name: 'Plus for life',
      interval: 'lifetime',
      priceJson: { amount: 4_999, currency: 'GBP' },
      status: 'active',
      storeProductsJson: { apple: LIFE, google: LIFE },
    }),
  );
  lifetimePlanId = lifetime.id;

  chain = await appleTestChain();
}, 300_000);

// P92a · TASK-092a's acceptance: every row a test left is attributed.
afterEach(async () => {
  await expectEveryTransactionAttributed(dataSource);
});

afterAll(async () => {
  if (dataSource.isInitialized) await dataSource.destroy();
});

beforeEach(async () => {
  await dataSource.query('ALTER TABLE coin_ledger DISABLE TRIGGER USER');
  await dataSource.query('TRUNCATE coin_ledger, coin_balances, user_inventory CASCADE');
  await dataSource.query('ALTER TABLE coin_ledger ENABLE TRIGGER USER');
  await dataSource.query('DELETE FROM coin_pack_purchases');
  await dataSource.query('DELETE FROM coin_pack_prices');
  await dataSource.query('DELETE FROM coin_packs');
  await dataSource.query('ALTER TABLE wallet_ledger DISABLE TRIGGER USER');
  await dataSource.query('DELETE FROM wallet_ledger');
  await dataSource.query('ALTER TABLE wallet_ledger ENABLE TRIGGER USER');
  for (const table of [
    'wallet_lots',
    'wallet_balances',
    'consumable_sku_prices',
    'consumable_skus',
  ]) {
    await dataSource.query(`DELETE FROM ${table}`);
  }
  // TASK-092b · a lifetime purchase's row cites its charge, so it goes first.
  await dataSource.query('DELETE FROM billing_subscriptions');
  await dataSource.query('DELETE FROM transactions WHERE parent_transaction_id IS NOT NULL');
  await dataSource.query('DELETE FROM transactions');
  for (const table of ['user_subscriptions', 'webhook_events', 'store_accounts']) {
    await dataSource.query(`DELETE FROM ${table}`);
  }

  // Four packs of five Notes, £3.99 in GB, mapped at both stores.
  const [sku] = await dataSource.query<{ id: string }[]>(
    `INSERT INTO consumable_skus (code, kind, quantity, active, store_products)
     VALUES ('notes-5', 'note', 5, true, $1::jsonb) RETURNING id`,
    [JSON.stringify({ apple: NOTES, google: NOTES })],
  );
  await dataSource.query(
    `INSERT INTO consumable_sku_prices (sku_id, country, currency, amount) VALUES ($1, 'GB', 'GBP', 399)`,
    [sku?.id],
  );

  // P102b · five hundred coins, £4.99 in GB, mapped at both stores.
  const [coinPack] = await dataSource.query<{ id: string }[]>(
    `INSERT INTO coin_packs (code, coins, active, store_products)
     VALUES ('coins-500', 500, true, $1::jsonb) RETURNING id`,
    [JSON.stringify({ apple: COINS, google: COINS })],
  );
  await dataSource.query(
    `INSERT INTO coin_pack_prices (pack_id, country, currency, amount) VALUES ($1, 'GB', 'GBP', 499)`,
    [coinPack?.id],
  );

  config = fakeConfig();
  publishes = [];
  const events = {
    publish: vi.fn(async (input: { name: string; subject: { id: string } }) => {
      publishes.push(input);
      return { envelope: {}, streamId: '1-0' };
    }),
  };
  const writer = new SubscriptionWriterService(dataSource, events as never);
  const pricing = new PlanPricingService(
    dataSource.getRepository(Plan),
    dataSource.getRepository(PlanPriceRow),
    dataSource.getRepository(PriceTestRow),
  );
  const subscriptionStore = new SubscriptionStore(
    dataSource.getRepository(BillingSubscriptionRow),
    dataSource,
  );
  subscriptions = new SubscriptionService(
    subscriptionStore,
    {} as never,
    {} as never,
    config,
    new FakeStripeGateway(),
    pricing,
    writer,
    organizerSeatsOver({
      store: subscriptionStore,
      config,
      stripe: new FakeStripeGateway(),
      pricing,
    }),
  );
  ledgerStore = new LedgerStore(dataSource.getRepository(TransactionRow), dataSource);
  const ledger = attributedLedger(
    dataSource,
    ledgerStore,
    new FeeResolverService(new FeeStore(dataSource.getRepository(FeeScheduleRowEntity)), config),
  );
  walletStore = new WalletStore(dataSource);
  const wallet = new WalletService(walletStore, {} as never);
  const catalog = new ConsumableCatalogService(dataSource, new AuditService(dataSource));
  const purchases = new ConsumablePurchaseService(
    catalog,
    {} as never,
    ledger,
    ledgerStore,
    wallet,
    new FakeStripeGateway(),
  );
  appStore = new FakeAppStore();
  play = new FakePlay();
  // P102b · the real coin purchases over the real `COIN_WALLET`. The store path
  // asks neither billing nor Stripe, nor the flag or the age gate (q1021).
  coinStore = new VirtualGoodsStore(dataSource);
  const coinPurchases = new CoinPurchaseService(
    new CoinPackCatalogService(dataSource, new AuditService(dataSource), pricing),
    {} as never,
    ledger,
    dataSource,
    new VirtualGoodsService(coinStore, config, {} as never, {} as never),
    new FakeStripeGateway(),
  );
  const apple = new AppleSignedData({
    rootCertificates: [chain.rootDer],
    bundleId: BUNDLE,
    appAppleId: APP_APPLE_ID,
    onlineChecks: false,
  });
  store = new StoreBillingService(
    new StoreAccountStore(dataSource),
    subscriptionStore,
    subscriptions,
    ledger,
    catalog,
    purchases,
    wallet,
    config,
    // TASK-092b · the lifetime service; only its store revocation is reached here.
    new LifetimePurchaseService(
      {} as never,
      ledger,
      ledgerStore,
      {} as never,
      subscriptionStore,
      subscriptions,
      config,
      dataSource,
      new FakeStripeGateway(),
      pricing,
    ),
    dataSource,
    pricing,
    apple,
    appStore,
    play,
    coinPurchases,
  );
  webhooks = new StoreWebhookController(
    store,
    new WebhookLogStore(dataSource.getRepository(WebhookEventRow)),
    new CommerceMetrics(),
    apple,
    new GooglePushVerifier({
      audience: PUSH_AUDIENCE,
      serviceAccount: PUSH_ACCOUNT,
      certificates: async () => ({
        k1: pushKey.publicKey.export({ type: 'spki', format: 'pem' }).toString(),
      }),
    }),
  );
});

/* ---------------------------------------------------------------- helpers */

const projection = (userId = ALICE) =>
  dataSource.getRepository(UserSubscriptionRow).find({ where: { userId } });

const entitled = async (userId = ALICE) =>
  (await projection(userId)).some(
    (row) =>
      row.planId === plusPlanId &&
      subscriptionEntitles(row.status) &&
      (row.endsAt === null || row.endsAt.getTime() > Date.now()),
  );

/** The ledger as the contract states it (amounts are numbers), with each row's metadata. */
const ledgerRows = async (provider: 'apple' | 'google') =>
  (
    await dataSource
      .getRepository(TransactionRow)
      .find({ where: { provider }, order: { createdAt: 'ASC' } })
  ).map((row) => Object.assign(toContract(row), { metadata: row.metadata }));

/** A signed notification, as Apple posts it. */
function appleNotification(input: {
  type: string;
  subtype?: string;
  signedDate: number;
  transaction: Record<string, unknown>;
  renewal?: Record<string, unknown>;
  status?: number;
  environment?: 'Sandbox' | 'Production';
}) {
  const environment = input.environment ?? 'Sandbox';
  return {
    signedPayload: chain.sign({
      notificationType: input.type,
      ...(input.subtype === undefined ? {} : { subtype: input.subtype }),
      notificationUUID: randomUUID(),
      version: '2.0',
      signedDate: input.signedDate,
      data: {
        bundleId: BUNDLE,
        appAppleId: APP_APPLE_ID,
        environment,
        signedTransactionInfo: chain.sign({ ...input.transaction, environment }),
        ...(input.renewal === undefined
          ? {}
          : { signedRenewalInfo: chain.sign({ ...input.renewal, environment }) }),
        ...(input.status === undefined ? {} : { status: input.status }),
      },
    }),
  };
}

/** A Pub/Sub push, as Google posts it, with a token this suite signs as Google. */
function googlePush(notification: Record<string, unknown>, messageId = randomUUID()) {
  const now = Math.floor(Date.now() / 1_000);
  const header = Buffer.from(JSON.stringify({ alg: 'RS256', kid: 'k1', typ: 'JWT' })).toString(
    'base64url',
  );
  const claims = Buffer.from(
    JSON.stringify({
      iss: 'https://accounts.google.com',
      aud: PUSH_AUDIENCE,
      email: PUSH_ACCOUNT,
      email_verified: true,
      iat: now,
      exp: now + 600,
    }),
  ).toString('base64url');
  const signature = signWith('sha256', Buffer.from(`${header}.${claims}`), pushKey.privateKey);
  return {
    authorization: `Bearer ${header}.${claims}.${signature.toString('base64url')}`,
    body: {
      message: {
        messageId,
        data: Buffer.from(
          JSON.stringify({
            version: '1.0',
            packageName: PACKAGE,
            eventTimeMillis: String(Date.now()),
            ...notification,
          }),
        ).toString('base64'),
      },
      subscription: 'projects/jeiger-test/subscriptions/rtdn',
    },
  };
}

/* ========================================================================== */

describe('sandbox purchase → webhook → entitlement live', () => {
  it('grants Plus from the phone’s signed transaction, and renews from the notification', async () => {
    const token = await store.accountToken(ALICE);
    const first = chain.sign(
      appleTransaction({ appAccountToken: token, expiresDate: NOW.getTime() + 30 * DAY }),
    );

    const bought = await store.purchase(
      ALICE,
      { store: 'apple', signedTransaction: first },
      'GB',
      NOW,
    );

    expect(bought).toMatchObject({
      outcome: 'applied',
      environment: 'sandbox',
      kind: 'subscription',
      subscription: { planId: plusPlanId, status: 'active', autoRenew: true },
      finish: true,
    });
    expect(await entitled()).toBe(true);
    expect(await projection()).toMatchObject([{ store: 'apple', externalId: '2000000000000001' }]);
    expect(publishes.map((event) => [event.name, event.subject.id])).toEqual([
      ['subscription.changed', ALICE],
    ]);
    // A sandbox purchase moved no money: a zero row, its environment named.
    const [charge] = await ledgerRows('apple');
    expect(charge).toMatchObject({ type: 'subscription', amount: 0, status: 'succeeded' });
    expect(charge?.metadata).toMatchObject({ environment: 'sandbox', charged_amount: '999' });

    // Apple renews it: a new transaction on the same original id.
    const renewal = appleNotification({
      type: 'DID_RENEW',
      signedDate: NOW.getTime() + 31 * DAY,
      status: 1,
      transaction: appleTransaction({
        appAccountToken: token,
        transactionId: '2000000000000009',
        purchaseDate: NOW.getTime() + 30 * DAY,
        expiresDate: NOW.getTime() + 60 * DAY,
        signedDate: NOW.getTime() + 31 * DAY,
      }),
      renewal: appleRenewalInfo(),
    });
    await expect(webhooks.appleNotification(renewal)).resolves.toEqual({
      received: true,
      status: 'processed',
    });

    const [row] = await dataSource
      .getRepository(BillingSubscriptionRow)
      .find({ where: { userId: ALICE } });
    expect(row?.currentPeriodEnd?.getTime()).toBe(NOW.getTime() + 60 * DAY);
    expect(await ledgerRows('apple')).toHaveLength(2);
    expect(publishes).toHaveLength(2);
  });

  it('is replay-safe: the same notification twice is one change and a duplicate', async () => {
    const token = await store.accountToken(ALICE);
    const delivery = appleNotification({
      type: 'SUBSCRIBED',
      signedDate: T0 + 2_000,
      status: 1,
      transaction: appleTransaction({
        appAccountToken: token,
        expiresDate: NOW.getTime() + 30 * DAY,
      }),
    });

    expect(await webhooks.appleNotification(delivery)).toMatchObject({ status: 'processed' });
    expect(await webhooks.appleNotification(delivery)).toMatchObject({ status: 'duplicate' });

    expect(await entitled()).toBe(true);
    expect(await ledgerRows('apple')).toHaveLength(1);
    expect(publishes).toHaveLength(1);
    expect(
      await dataSource.query(
        `SELECT status, attempts FROM webhook_events WHERE provider = 'apple'`,
      ),
    ).toEqual([{ status: 'processed', attempts: 1 }]);
  });

  it('ignores a notification for a purchase no account has presented, then the phone applies it', async () => {
    const tokenless = appleTransaction({ expiresDate: NOW.getTime() + 30 * DAY });
    const delivery = appleNotification({
      type: 'SUBSCRIBED',
      signedDate: T0 + 2_000,
      transaction: tokenless,
    });

    expect(await webhooks.appleNotification(delivery)).toMatchObject({ status: 'ignored' });
    expect(await entitled()).toBe(false);

    await store.purchase(
      ALICE,
      { store: 'apple', signedTransaction: chain.sign({ ...tokenless, environment: 'Sandbox' }) },
      'GB',
      NOW,
    );
    expect(await entitled()).toBe(true);
  });
});

describe('grace and billing retry', () => {
  it('keeps Plus in the billing grace period, drops it in billing retry and on expiry', async () => {
    const token = await store.accountToken(ALICE);
    const txn = appleTransaction({ appAccountToken: token, expiresDate: NOW.getTime() + 30 * DAY });
    await store.purchase(ALICE, { store: 'apple', signedTransaction: chain.sign(txn) }, 'GB', NOW);

    // The renewal failed; Apple's billing grace period runs 16 days.
    await webhooks.appleNotification(
      appleNotification({
        type: 'DID_FAIL_TO_RENEW',
        subtype: 'GRACE_PERIOD',
        signedDate: T0 + 5_000,
        status: 4,
        transaction: { ...txn, expiresDate: Date.now() - DAY },
        renewal: appleRenewalInfo({
          isInBillingRetryPeriod: true,
          gracePeriodExpiresDate: Date.now() + 16 * DAY,
          signedDate: T0 + 5_000,
        }),
      }),
    );
    const [grace] = await projection();
    expect(grace?.status).toBe('grace');
    expect(await entitled()).toBe(true);

    // The grace period ended with the card still failing: billing retry.
    await webhooks.appleNotification(
      appleNotification({
        type: 'GRACE_PERIOD_EXPIRED',
        signedDate: T0 + 6_000,
        status: 3,
        transaction: { ...txn, expiresDate: Date.now() - DAY },
        renewal: appleRenewalInfo({ isInBillingRetryPeriod: true, signedDate: T0 + 6_000 }),
      }),
    );
    expect((await projection())[0]?.status).toBe('past_due');
    expect(await entitled()).toBe(false);

    await webhooks.appleNotification(
      appleNotification({
        type: 'EXPIRED',
        subtype: 'BILLING_RETRY',
        signedDate: T0 + 7_000,
        status: 2,
        transaction: { ...txn, expiresDate: Date.now() - DAY },
      }),
    );
    expect((await projection())[0]?.status).toBe('expired');
  });

  it('refuses to let an older snapshot overwrite a newer one', async () => {
    const token = await store.accountToken(ALICE);
    const txn = appleTransaction({ appAccountToken: token, expiresDate: NOW.getTime() + 30 * DAY });
    await webhooks.appleNotification(
      appleNotification({ type: 'EXPIRED', signedDate: T0 + 9_000, status: 2, transaction: txn }),
    );
    // Delivered late: the SUBSCRIBED Apple sent first.
    await webhooks.appleNotification(
      appleNotification({
        type: 'SUBSCRIBED',
        signedDate: T0 + 1_000,
        status: 1,
        transaction: txn,
      }),
    );

    expect((await projection())[0]?.status).toBe('expired');
  });

  it('leaves cancelling, snoozing and re-pricing a store subscription to the store', async () => {
    const token = await store.accountToken(ALICE);
    const bought = await store.purchase(
      ALICE,
      {
        store: 'apple',
        signedTransaction: chain.sign(
          appleTransaction({ appAccountToken: token, expiresDate: NOW.getTime() + 30 * DAY }),
        ),
      },
      'GB',
      NOW,
    );
    const id = bought.subscription?.id as string;

    await expect(
      subscriptions.cancel({
        userId: ALICE,
        subscriptionId: id,
        input: { reason: 'too_expensive', immediate: true },
      }),
    ).rejects.toMatchObject({
      reason: 'managed_by_store',
      detail: 'apple',
    } satisfies Partial<SubscriptionRejectedError>);
    await expect(
      subscriptions.snooze({ userId: ALICE, subscriptionId: id, days: 7 }),
    ).rejects.toMatchObject({ reason: 'managed_by_store' });
    expect(await entitled()).toBe(true);
  });
});

describe('who a purchase belongs to', () => {
  it("refuses somebody else's signed receipt", async () => {
    const aliceToken = await store.accountToken(ALICE);
    await store.accountToken(BEN);
    const receipt = chain.sign(appleTransaction({ appAccountToken: aliceToken }));

    await expect(
      store.purchase(BEN, { store: 'apple', signedTransaction: receipt }, 'GB', NOW),
    ).rejects.toMatchObject({ code: 'owned_elsewhere' } satisfies Partial<StoreRejectedError>);
    expect(await entitled(BEN)).toBe(false);
  });

  it('binds a tokenless receipt to the first account to present it, and only that one', async () => {
    const receipt = chain.sign(appleTransaction({ expiresDate: NOW.getTime() + 30 * DAY }));

    await store.purchase(BEN, { store: 'apple', signedTransaction: receipt }, 'GB', NOW);
    await expect(
      store.purchase(ALICE, { store: 'apple', signedTransaction: receipt }, 'GB', NOW),
    ).rejects.toMatchObject({ code: 'owned_elsewhere' });

    expect(await entitled(BEN)).toBe(true);
    expect(await entitled(ALICE)).toBe(false);
  });
});

describe('restore', () => {
  it('re-applies what the device owns, reports what it cannot, and changes nothing twice', async () => {
    const token = await store.accountToken(ALICE);
    const receipt = chain.sign(
      appleTransaction({ appAccountToken: token, expiresDate: NOW.getTime() + 30 * DAY }),
    );
    const forged = (await appleTestChain()).sign(appleTransaction({ appAccountToken: token }));

    const restored = await store.restore(
      ALICE,
      { store: 'apple', signedTransactions: [receipt, forged] },
      'GB',
      NOW,
    );
    expect(restored.items).toMatchObject([
      { outcome: 'applied', subscription: { status: 'active' } },
    ]);
    expect(restored.refused).toEqual([{ index: 1, code: 'invalid_signature' }]);
    expect(await entitled()).toBe(true);

    // A new phone restores the same purchases.
    const again = await store.restore(
      ALICE,
      { store: 'apple', signedTransactions: [receipt] },
      'GB',
      NOW,
    );
    expect(again.items).toMatchObject([{ outcome: 'unchanged' }]);
    expect(await ledgerRows('apple')).toHaveLength(1);
    expect(publishes).toHaveLength(1);
  });

  it("uses the App Store's current status when the Server API answers", async () => {
    const token = await store.accountToken(ALICE);
    const txn = appleTransaction({ appAccountToken: token, expiresDate: Date.now() - DAY });
    appStore.statuses.set('2000000000000001', {
      status: 4,
      signedTransactionInfo: chain.sign({ ...txn, signedDate: T0 + 30_000 }),
      signedRenewalInfo: chain.sign(
        appleRenewalInfo({
          gracePeriodExpiresDate: Date.now() + 5 * DAY,
          isInBillingRetryPeriod: true,
        }),
      ),
    });

    const restored = await store.restore(
      ALICE,
      { store: 'apple', signedTransactions: [chain.sign(txn)] },
      'GB',
      NOW,
    );

    expect(restored.items[0]?.subscription?.status).toBe('grace');
    expect(await entitled()).toBe(true);
  });
});

describe('packs', () => {
  it('credits a production pack once, records the money, and takes back what is left on refund', async () => {
    const token = await store.accountToken(ALICE);
    const pack = appleTransaction({
      appAccountToken: token,
      transactionId: '3000000000000001',
      originalTransactionId: '3000000000000001',
      productId: NOTES,
      type: 'Consumable',
      expiresDate: undefined,
      subscriptionGroupIdentifier: undefined,
      environment: 'Production',
      price: 3_990,
      currency: 'GBP',
    });

    const bought = await store.purchase(
      ALICE,
      { store: 'apple', signedTransaction: chain.sign(pack) },
      'GB',
      NOW,
    );
    const replay = await store.purchase(
      ALICE,
      { store: 'apple', signedTransaction: chain.sign(pack) },
      'GB',
      NOW,
    );

    expect(bought).toMatchObject({
      outcome: 'applied',
      environment: 'production',
      consumable: { quantity: 5 },
    });
    expect(replay.outcome).toBe('unchanged');
    expect((await walletStore.balances(ALICE)).get('note')).toBe(5);
    const [charge] = await ledgerRows('apple');
    expect(charge).toMatchObject({
      type: 'consumable',
      amount: 399,
      currency: 'GBP',
      stream: 'consumables',
    });
    expect(charge?.metadata).toMatchObject({ price_parity: 'match' });

    // Apple refunds it: a refund row, and the five credits go.
    const refund = appleNotification({
      type: 'REFUND',
      environment: 'Production',
      signedDate: T0 + 50_000,
      transaction: { ...pack, revocationDate: T0 + 49_000, revocationReason: 0 },
    });
    expect(await webhooks.appleNotification(refund)).toMatchObject({ status: 'processed' });
    expect(await webhooks.appleNotification(refund)).toMatchObject({ status: 'duplicate' });

    expect((await walletStore.balances(ALICE)).get('note')).toBe(0);
    const rows = await ledgerRows('apple');
    expect(rows.map((row) => [row.type, row.amount])).toEqual([
      ['consumable', 399],
      ['refund', 399],
    ]);
    expect(
      walletViolations({
        kind: 'note',
        balance: 0,
        lots: await walletStore.allLots(ALICE, 'note'),
        ledger: await walletStore.ledgerOf(ALICE, 'note'),
      }),
    ).toEqual([]);
  });

  it('records a price the store charged that the catalogue does not say', async () => {
    const token = await store.accountToken(ALICE);
    await store.purchase(
      ALICE,
      {
        store: 'apple',
        signedTransaction: chain.sign(
          appleTransaction({
            appAccountToken: token,
            transactionId: '3000000000000002',
            originalTransactionId: '3000000000000002',
            productId: NOTES,
            type: 'Consumable',
            expiresDate: undefined,
            environment: 'Production',
            price: 4_990,
            currency: 'GBP',
          }),
        ),
      },
      'GB',
      NOW,
    );

    const mismatches = await ledgerStore.storeParityMismatches(10);
    expect(mismatches).toHaveLength(1);
    expect(mismatches[0]?.transaction.amount).toBe(499);
    expect(mismatches[0]?.metadata).toMatchObject({
      catalogue_amount: '399',
      charged_amount: '499',
    });
  });
});

describe('Google Play', () => {
  const subscription = (
    token: string,
    state: string,
    overrides: Partial<PlaySubscription> = {},
  ): PlaySubscription => ({
    state,
    startedAt: new Date(T0),
    linkedPurchaseToken: null,
    acknowledged: false,
    obfuscatedAccountId: token,
    regionCode: 'GB',
    testPurchase: false,
    lineItems: [
      {
        productId: PLUS,
        expiresAt: new Date(Date.now() + 30 * DAY),
        autoRenew: true,
        freeTrial: false,
        recurringPrice: { units: '9', nanos: 990_000_000, currencyCode: 'GBP' },
        latestOrderId: 'GPA.1111-2222-3333-44444',
      },
    ],
    ...overrides,
  });

  it('grants from an authenticated RTDN push, acknowledges, and follows account hold', async () => {
    const token = await store.accountToken(ALICE);
    play.subscriptions.set('play-token-1', subscription(token, 'SUBSCRIPTION_STATE_ACTIVE'));
    const push = googlePush({
      subscriptionNotification: {
        version: '1.0',
        notificationType: 4,
        purchaseToken: 'play-token-1',
        subscriptionId: PLUS,
      },
    });

    expect(await webhooks.googleNotification(push.authorization, push.body)).toMatchObject({
      status: 'processed',
    });
    expect(await webhooks.googleNotification(push.authorization, push.body)).toMatchObject({
      status: 'duplicate',
    });

    expect(await entitled()).toBe(true);
    expect(play.acknowledged).toEqual(['play-token-1']);
    expect(await ledgerRows('google')).toMatchObject([
      { amount: 999, currency: 'GBP', type: 'subscription' },
    ]);
    expect((await ledgerRows('google'))[0]?.metadata).toMatchObject({ price_parity: 'match' });

    play.subscriptions.set(
      'play-token-1',
      subscription(token, 'SUBSCRIPTION_STATE_ON_HOLD', { acknowledged: true }),
    );
    const hold = googlePush({
      subscriptionNotification: {
        version: '1.0',
        notificationType: 5,
        purchaseToken: 'play-token-1',
        subscriptionId: PLUS,
      },
    });
    await webhooks.googleNotification(hold.authorization, hold.body);

    expect((await projection())[0]?.status).toBe('past_due');
    expect(await entitled()).toBe(false);
  });

  it('refuses a push without Google’s token for this subscription', async () => {
    const push = googlePush({ testNotification: { version: '1.0' } });
    await expect(webhooks.googleNotification('Bearer not.a.token', push.body)).rejects.toThrow(
      /Push authentication failed/u,
    );
    expect(await dataSource.query(`SELECT count(*)::int AS n FROM webhook_events`)).toEqual([
      { n: 0 },
    ]);
  });

  it('credits a Play pack from the phone, consumes it, and a pending one waits', async () => {
    const token = await store.accountToken(ALICE);
    play.products.set('pack-token', {
      productId: NOTES,
      orderId: 'GPA.9999-0000-1111-22222',
      purchaseState: 0,
      consumptionState: 0,
      acknowledged: false,
      obfuscatedAccountId: token,
      regionCode: 'GB',
      testPurchase: false,
      purchasedAt: new Date(T0),
    });
    play.products.set('pending-token', {
      productId: NOTES,
      orderId: null,
      purchaseState: 2,
      consumptionState: 0,
      acknowledged: false,
      obfuscatedAccountId: token,
      regionCode: 'GB',
      testPurchase: false,
      purchasedAt: null,
    });

    const pending = await store.purchase(
      ALICE,
      { store: 'google', productId: NOTES, purchaseToken: 'pending-token' },
      'GB',
      NOW,
    );
    expect(pending).toMatchObject({ outcome: 'pending', finish: false });

    const bought = await store.purchase(
      ALICE,
      { store: 'google', productId: NOTES, purchaseToken: 'pack-token' },
      'GB',
      NOW,
    );
    expect(bought).toMatchObject({ outcome: 'applied', consumable: { sku: 'notes-5' } });
    expect(play.consumed).toEqual(['pack-token']);
    expect((await walletStore.balances(ALICE)).get('note')).toBe(5);
    // Play states no price for a one-time purchase: recorded at the catalogue's, parity unknown.
    expect(await ledgerRows('google')).toMatchObject([{ amount: 399 }]);
    expect((await ledgerRows('google'))[0]?.metadata).toMatchObject({ price_parity: 'unknown' });

    // Voided by Play: refunded, credits revoked.
    const voided = googlePush({
      voidedPurchaseNotification: {
        purchaseToken: 'pack-token',
        orderId: 'GPA.9999-0000-1111-22222',
        productType: 2,
        refundType: 1,
      },
    });
    expect(await webhooks.googleNotification(voided.authorization, voided.body)).toMatchObject({
      status: 'processed',
    });
    expect((await walletStore.balances(ALICE)).get('note')).toBe(0);
  });
});

/* ========================================================================== */

describe('coin packs (P102b)', () => {
  const coinInvariants = async (userId = ALICE) =>
    expect(
      coinLedgerViolations({
        balance: await coinStore.balanceOf(userId),
        ledger: await coinStore.ledgerOf(userId),
      }),
    ).toEqual([]);

  const coinPack = (transactionId: string, token: string, extra: Record<string, unknown> = {}) =>
    appleTransaction({
      appAccountToken: token,
      transactionId,
      originalTransactionId: transactionId,
      productId: COINS,
      type: 'Consumable',
      expiresDate: undefined,
      subscriptionGroupIdentifier: undefined,
      environment: 'Production',
      price: 4_990,
      currency: 'GBP',
      ...extra,
    });

  it('credits an App Store coin pack once, and Apple’s refund takes the pack back once', async () => {
    const pack = coinPack('5000000000000001', await store.accountToken(ALICE));
    const signed = () => ({ store: 'apple' as const, signedTransaction: chain.sign(pack) });

    const bought = await store.purchase(ALICE, signed(), 'GB', NOW);
    const replay = await store.purchase(ALICE, signed(), 'GB', NOW);
    expect(bought).toMatchObject({
      kind: 'coins',
      outcome: 'applied',
      consumable: null,
      coins: { pack: 'coins-500', coins: 500 },
    });
    expect(replay.outcome).toBe('unchanged');
    expect(await coinStore.balanceOf(ALICE)).toBe(500);
    const [charge] = await ledgerRows('apple');
    expect(charge).toMatchObject({
      type: 'virtual_goods',
      stream: 'virtual_goods',
      amount: 499,
      currency: 'GBP',
    });
    expect(charge?.metadata).toMatchObject({ coin_pack: 'coins-500', price_parity: 'match' });
    // The consumables wallet is not involved.
    expect((await walletStore.balances(ALICE)).get('note') ?? 0).toBe(0);
    await coinInvariants();

    // Apple refunds it: a refund row, and the 500 coins go — once, however delivered.
    const revoked = { ...pack, revocationDate: T0 + 49_000, revocationReason: 0 };
    const refund = appleNotification({
      type: 'REFUND',
      environment: 'Production',
      signedDate: T0 + 50_000,
      transaction: revoked,
    });
    expect(await webhooks.appleNotification(refund)).toMatchObject({ status: 'processed' });
    expect(await webhooks.appleNotification(refund)).toMatchObject({ status: 'duplicate' });
    expect(
      await store.purchase(
        ALICE,
        { store: 'apple', signedTransaction: chain.sign(revoked) },
        'GB',
        NOW,
      ),
    ).toMatchObject({ kind: 'coins', outcome: 'revoked' });

    expect(await coinStore.balanceOf(ALICE)).toBe(0);
    expect((await ledgerRows('apple')).map((row) => [row.type, row.amount])).toEqual([
      ['virtual_goods', 499],
      ['refund', 499],
    ]);
    expect((await coinStore.ledgerOf(ALICE)).map((row) => [row.reason, row.delta])).toEqual([
      ['purchase', 500],
      ['revoke', -500],
    ]);
    await coinInvariants();
  });

  it('credits a Play coin pack, consumes it, calls a pending one coins, and a void takes it back', async () => {
    const token = await store.accountToken(ALICE);
    play.products.set('coins-token', {
      productId: COINS,
      orderId: 'GPA.5000-0000-1111-22222',
      purchaseState: 0,
      consumptionState: 0,
      acknowledged: false,
      obfuscatedAccountId: token,
      regionCode: 'GB',
      testPurchase: false,
      purchasedAt: new Date(T0),
    });
    play.products.set('coins-pending', {
      productId: COINS,
      orderId: null,
      purchaseState: 2,
      consumptionState: 0,
      acknowledged: false,
      obfuscatedAccountId: token,
      regionCode: 'GB',
      testPurchase: false,
      purchasedAt: null,
    });

    expect(
      await store.purchase(
        ALICE,
        { store: 'google', productId: COINS, purchaseToken: 'coins-pending' },
        'GB',
        NOW,
      ),
    ).toMatchObject({ kind: 'coins', outcome: 'pending', finish: false });
    expect(await coinStore.balanceOf(ALICE)).toBe(0);

    const bought = await store.purchase(
      ALICE,
      { store: 'google', productId: COINS, purchaseToken: 'coins-token' },
      'GB',
      NOW,
    );
    expect(bought).toMatchObject({ kind: 'coins', outcome: 'applied', coins: { coins: 500 } });
    expect(play.consumed).toEqual(['coins-token']);
    expect(await coinStore.balanceOf(ALICE)).toBe(500);
    await coinInvariants();

    const voided = googlePush({
      voidedPurchaseNotification: {
        purchaseToken: 'coins-token',
        orderId: 'GPA.5000-0000-1111-22222',
        productType: 2,
        refundType: 1,
      },
    });
    expect(await webhooks.googleNotification(voided.authorization, voided.body)).toMatchObject({
      status: 'processed',
    });
    expect(await coinStore.balanceOf(ALICE)).toBe(0);
    await coinInvariants();
  });

  it('takes back only what is left when the coins were spent, and records the rest', async () => {
    const pack = coinPack('5000000000000003', await store.accountToken(ALICE));
    await store.purchase(ALICE, { store: 'apple', signedTransaction: chain.sign(pack) }, 'GB', NOW);
    // 450 of the 500 spent (as a purchase in the shop would).
    await dataSource.query(
      `INSERT INTO coin_ledger (user_id, reason, delta, balance_after, reference, idempotency_key)
       VALUES ($1, 'spend', -450, 50, 'shop', 'spent-450')`,
      [ALICE],
    );
    await dataSource.query('UPDATE coin_balances SET balance = 50 WHERE user_id = $1', [ALICE]);

    const refund = appleNotification({
      type: 'REFUND',
      environment: 'Production',
      signedDate: T0 + 50_000,
      transaction: { ...pack, revocationDate: T0 + 49_000, revocationReason: 0 },
    });
    await webhooks.appleNotification(refund);
    expect(await coinStore.balanceOf(ALICE)).toBe(0);
    const [charge] = await ledgerRows('apple');
    expect(
      await dataSource.query(
        'SELECT revoked_coins, unrecovered_coins FROM coin_pack_purchases WHERE transaction_id = $1',
        [charge?.id],
      ),
    ).toEqual([{ revoked_coins: 50, unrecovered_coins: 450 }]);
    await coinInvariants();
  });

  it("refuses somebody else's coin receipt", async () => {
    const pack = coinPack('5000000000000002', await store.accountToken(ALICE));
    await expect(
      store.purchase(BEN, { store: 'apple', signedTransaction: chain.sign(pack) }, 'GB', NOW),
    ).rejects.toMatchObject({ code: 'owned_elsewhere' });
    expect(await coinStore.balanceOf(BEN)).toBe(0);
  });
});

/* ========================================================================== */

describe('lifetime plans (TASK-092b)', () => {
  const lifetimeRows = () =>
    dataSource.getRepository(BillingSubscriptionRow).find({ where: { planId: lifetimePlanId } });
  const lifetimeProjection = async () =>
    (await projection()).filter((row) => row.planId === lifetimePlanId);

  const nonConsumable = (token: string, overrides: Record<string, unknown> = {}) =>
    appleTransaction({
      appAccountToken: token,
      transactionId: '4000000000000001',
      originalTransactionId: '4000000000000001',
      productId: LIFE,
      type: 'Non-Consumable',
      expiresDate: undefined,
      subscriptionGroupIdentifier: undefined,
      webOrderLineItemId: undefined,
      environment: 'Production',
      price: 49_990,
      currency: 'GBP',
      ...overrides,
    });

  it('grants an App Store non-consumable for good: no period end, no renewal, once', async () => {
    const token = await store.accountToken(ALICE);
    const bought = await store.purchase(
      ALICE,
      { store: 'apple', signedTransaction: chain.sign(nonConsumable(token)) },
      'GB',
      NOW,
    );
    const replay = await store.purchase(
      ALICE,
      { store: 'apple', signedTransaction: chain.sign(nonConsumable(token)) },
      'GB',
      NOW,
    );

    expect(bought).toMatchObject({
      kind: 'subscription',
      outcome: 'applied',
      subscription: { planId: lifetimePlanId, status: 'active', currentPeriodEnd: null },
    });
    expect(replay.outcome).toBe('unchanged');

    const [row] = await lifetimeRows();
    expect(row).toMatchObject({
      perpetual: true,
      store: 'apple',
      storeOriginalId: '4000000000000001',
      currentPeriodEnd: null,
      autoRenew: false,
      cancelAtPeriodEnd: false,
      status: 'active',
    });
    expect(await lifetimeRows()).toHaveLength(1);
    expect(await lifetimeProjection()).toMatchObject([
      { status: 'active', renewsAt: null, endsAt: null, store: 'apple' },
    ]);

    // One `subscription` charge, attributed like any other, marked a lifetime sale.
    const charges = await ledgerRows('apple');
    expect(charges).toMatchObject([
      {
        type: 'subscription',
        amount: 4_999,
        stream: 'subscription_consumer',
        region: 'GB',
        planId: lifetimePlanId,
      },
    ]);
    expect(charges[0]?.metadata).toMatchObject({ lifetime_plan_id: lifetimePlanId });
    expect(row?.purchaseTransactionId).toBe(charges[0]?.id);
  });

  it('ends it when Apple refunds it, and only then', async () => {
    const token = await store.accountToken(ALICE);
    const sold = nonConsumable(token, {
      transactionId: '4000000000000011',
      originalTransactionId: '4000000000000011',
    });
    await store.purchase(ALICE, { store: 'apple', signedTransaction: chain.sign(sold) }, 'GB', NOW);

    const refund = appleNotification({
      type: 'REFUND',
      environment: 'Production',
      signedDate: T0 + 50_000,
      transaction: { ...sold, revocationDate: T0 + 49_000, revocationReason: 0 },
    });
    expect(await webhooks.appleNotification(refund)).toMatchObject({ status: 'processed' });

    expect((await lifetimeRows())[0]?.status).toBe('cancelled');
    expect(await lifetimeProjection()).toMatchObject([{ status: 'cancelled', renewsAt: null }]);
    expect((await ledgerRows('apple')).map((row) => [row.type, row.amount])).toEqual([
      ['subscription', 4_999],
      ['refund', 4_999],
    ]);
  });

  it('refuses a subscription product mapped to a lifetime plan rather than renewing it', async () => {
    const token = await store.accountToken(ALICE);
    const misfiled = appleTransaction({
      appAccountToken: token,
      transactionId: '4000000000000021',
      originalTransactionId: '4000000000000021',
      productId: LIFE,
    });
    await expect(
      store.purchase(ALICE, { store: 'apple', signedTransaction: chain.sign(misfiled) }, 'GB', NOW),
    ).rejects.toMatchObject({ code: 'unknown_product' });
    expect(await lifetimeRows()).toEqual([]);
  });

  it('grants a Play one-time product, acknowledges rather than consumes it, and ends it when voided', async () => {
    const token = await store.accountToken(ALICE);
    play.products.set('life-token', {
      productId: LIFE,
      orderId: 'GPA.5555-6666-7777-88888',
      purchaseState: 0,
      consumptionState: 0,
      acknowledged: false,
      obfuscatedAccountId: token,
      regionCode: 'GB',
      testPurchase: false,
      purchasedAt: new Date(T0),
    });

    const bought = await store.purchase(
      ALICE,
      { store: 'google', productId: LIFE, purchaseToken: 'life-token' },
      'GB',
      NOW,
    );
    expect(bought).toMatchObject({ outcome: 'applied', subscription: { currentPeriodEnd: null } });
    expect(play.acknowledged).toEqual(['life-token']);
    expect(play.consumed).toEqual([]);
    expect(await lifetimeProjection()).toMatchObject([
      { status: 'active', renewsAt: null, endsAt: null, store: 'google' },
    ]);

    // Play's own notification for the same purchase finds the same row.
    const oneTime = googlePush({
      oneTimeProductNotification: {
        version: '1.0',
        notificationType: 1,
        purchaseToken: 'life-token',
        sku: LIFE,
      },
    });
    expect(await webhooks.googleNotification(oneTime.authorization, oneTime.body)).toMatchObject({
      status: 'processed',
    });
    expect(await lifetimeRows()).toHaveLength(1);
    expect(await ledgerRows('google')).toMatchObject([{ type: 'subscription', amount: 4_999 }]);

    const voided = googlePush({
      voidedPurchaseNotification: {
        purchaseToken: 'life-token',
        orderId: 'GPA.5555-6666-7777-88888',
        productType: 2,
        refundType: 1,
      },
    });
    expect(await webhooks.googleNotification(voided.authorization, voided.body)).toMatchObject({
      status: 'processed',
    });
    expect((await lifetimeRows())[0]?.status).toBe('cancelled');
    expect(await lifetimeProjection()).toMatchObject([{ status: 'cancelled' }]);
  });
});

describe('a notification that is not from Apple', () => {
  it('is a 400 and is not recorded', async () => {
    const forger = await appleTestChain();
    const signedPayload = forger.sign({
      notificationType: 'SUBSCRIBED',
      notificationUUID: randomUUID(),
      data: { bundleId: BUNDLE, environment: 'Sandbox' },
    });

    await expect(webhooks.appleNotification({ signedPayload })).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(await dataSource.query(`SELECT count(*)::int AS n FROM webhook_events`)).toEqual([
      { n: 0 },
    ]);
  });
});
