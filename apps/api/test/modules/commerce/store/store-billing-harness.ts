/**
 * A `StoreBillingService` over in-memory ports (P78 · ADR-086).
 *
 * The integration suite runs the decider against PostgreSQL with a signed
 * Apple chain; this harness exists for the branches that are about *what the
 * store said* rather than about SQL — every Apple transaction type, every Play
 * state, the fallbacks when a lookup fails, the refund and supersede paths —
 * so each port is the few lines the service actually calls. Apple's verifier
 * is replaced by a table of decoded payloads keyed by the JWS the phone sent:
 * the real verifier has its own suite (`store-verifiers.test.ts`), and what is
 * under test here is what the service does with a payload once it verified.
 */

import type { BillingStore, ConsumableSku, StoreEnvironment, Transaction } from '@jeiger/contracts';

import type { BillingSubscriptionRow } from '../../../../src/modules/commerce/entities/billing.entity.js';
import { AppleSignatureError } from '../../../../src/modules/commerce/store/apple-signed-data.js';
import type {
  PlayProductPurchase,
  PlaySubscription,
} from '../../../../src/modules/commerce/store/play.gateway.js';
import { StoreBillingService } from '../../../../src/modules/commerce/store/store-billing.service.js';
import { FakeConfigStore, FakePlanPricing, fakeDataSource } from '../support/commerce-fakes.js';

export const USER = 'aaaaaaaa-7878-4878-8878-787878787801';
export const OTHER = 'bbbbbbbb-7878-4878-8878-787878787802';
export const PLAN = 'cccccccc-7878-4878-8878-787878787803';
export const LIFETIME = 'dddddddd-7878-4878-8878-787878787804';
export const PACKAGE = 'app.jeiger.test';
export const NOW = new Date('2026-09-20T12:00:00.000Z');
export const DAY = 86_400_000;

/** A decoded Apple transaction, with only the fields the service reads. */
export type AppleTx = Record<string, unknown>;

export class FakeAppleSigned {
  readonly transactions = new Map<string, { payload: AppleTx; environment: StoreEnvironment }>();
  readonly renewals = new Map<string, Record<string, unknown>>();
  refuse: AppleSignatureError | Error | null = null;

  add(jws: string, payload: AppleTx, environment: StoreEnvironment = 'production'): this {
    this.transactions.set(jws, { payload, environment });
    return this;
  }

  async transaction(jws: string): Promise<{ payload: AppleTx; environment: StoreEnvironment }> {
    if (this.refuse !== null) throw this.refuse;
    const found = this.transactions.get(jws);
    if (found === undefined) throw new AppleSignatureError('invalid_signature', null);
    return found;
  }

  async renewalInfo(jws: string): Promise<Record<string, unknown>> {
    const found = this.renewals.get(jws);
    if (found === undefined) throw new AppleSignatureError('invalid_signature', null);
    return found;
  }
}

export class FakeAppStore {
  answer:
    | { status: number; signedTransactionInfo: string; signedRenewalInfo: string | null }
    | Error
    | null = null;
  readonly asked: string[] = [];

  async subscriptionStatus(originalId: string): Promise<{
    status: number;
    signedTransactionInfo: string;
    signedRenewalInfo: string | null;
  } | null> {
    this.asked.push(originalId);
    if (this.answer instanceof Error) throw this.answer;
    return this.answer;
  }
}

export class FakePlay {
  name: string | null = PACKAGE;
  readonly subscriptions = new Map<string, PlaySubscription>();
  readonly products = new Map<string, PlayProductPurchase>();
  readonly acknowledged: string[] = [];
  readonly consumed: string[] = [];
  failAcks = false;

  packageName(): string | null {
    return this.name;
  }
  async getSubscription(token: string): Promise<PlaySubscription | null> {
    return this.subscriptions.get(token) ?? null;
  }
  async getProduct(_productId: string, token: string): Promise<PlayProductPurchase | null> {
    return this.products.get(token) ?? null;
  }
  async acknowledgeSubscription(productId: string, token: string): Promise<void> {
    if (this.failAcks) throw new Error('play down');
    this.acknowledged.push(`sub:${productId}:${token}`);
  }
  async consumeProduct(productId: string, token: string): Promise<void> {
    if (this.failAcks) throw new Error('play down');
    this.consumed.push(`${productId}:${token}`);
  }
  async acknowledgeProduct(productId: string, token: string): Promise<void> {
    if (this.failAcks) throw new Error('play down');
    this.acknowledged.push(`product:${productId}:${token}`);
  }
}

export function playSubscription(overrides: Partial<PlaySubscription> = {}): PlaySubscription {
  return {
    state: 'SUBSCRIPTION_STATE_ACTIVE',
    startedAt: new Date(NOW.getTime() - DAY),
    linkedPurchaseToken: null,
    acknowledged: true,
    obfuscatedAccountId: null,
    regionCode: 'GB',
    testPurchase: false,
    lineItems: [
      {
        productId: 'premium_monthly',
        expiresAt: new Date(NOW.getTime() + 29 * DAY),
        autoRenew: true,
        freeTrial: false,
        recurringPrice: { units: '9', nanos: 990_000_000, currencyCode: 'GBP' },
        latestOrderId: 'GPA.1',
      },
    ],
    ...overrides,
  };
}

export function playProduct(overrides: Partial<PlayProductPurchase> = {}): PlayProductPurchase {
  return {
    productId: 'coins_100',
    orderId: 'GPA.9',
    purchaseState: 0,
    consumptionState: 0,
    acknowledged: false,
    obfuscatedAccountId: null,
    regionCode: 'GB',
    testPurchase: false,
    purchasedAt: new Date(NOW.getTime() - 60_000),
    ...overrides,
  };
}

class FakeAccounts {
  readonly owners = new Map<string, string>();
  async tokenFor(userId: string): Promise<string> {
    return `token-of-${userId}`;
  }
  async userFor(token: string): Promise<string | null> {
    return this.owners.get(token) ?? null;
  }
}

type Row = BillingSubscriptionRow;

export class FakeSubscriptionRows {
  readonly rows = new Map<string, Row>();
  readonly patches: { id: string; patch: Record<string, unknown> }[] = [];
  private sequence = 0;

  key(store: string, originalId: string): Row | null {
    for (const row of this.rows.values()) {
      if (row.store === store && row.storeOriginalId === originalId) return row;
    }
    return null;
  }

  seed(row: Partial<Row> & { store: BillingStore; storeOriginalId: string }): Row {
    this.sequence += 1;
    const full = {
      id: `row-${this.sequence}`,
      userId: USER,
      planId: PLAN,
      status: 'active',
      autoRenew: true,
      storeProductId: 'premium_monthly',
      storeStateAt: new Date(NOW.getTime() - DAY),
      currentPeriodStart: null,
      currentPeriodEnd: null,
      trialEndsAt: null,
      graceEndsAt: null,
      cancelAtPeriodEnd: false,
      ...row,
    } as unknown as Row;
    this.rows.set(full.id, full);
    return full;
  }

  async lockStore(_manager: unknown, store: string, originalId: string): Promise<Row | null> {
    return this.key(store, originalId);
  }
  async findByStoreId(store: string, originalId: string): Promise<Row | null> {
    return this.key(store, originalId);
  }
  async findById(id: string): Promise<Row | null> {
    return this.rows.get(id) ?? null;
  }
  async createStore(_manager: unknown, input: Record<string, unknown>): Promise<Row> {
    return this.seed({
      ...(input as Partial<Row>),
      store: input['store'] as BillingStore,
      storeOriginalId: input['storeOriginalId'] as string,
    });
  }
  async createPerpetual(
    _manager: unknown,
    input: {
      userId: string;
      planId: string;
      store: { store: BillingStore; originalId: string; productId: string };
      currency: string;
    },
  ): Promise<Row> {
    return this.seed({
      userId: input.userId,
      planId: input.planId,
      status: 'active',
      autoRenew: false,
      currency: input.currency,
      store: input.store.store,
      storeOriginalId: input.store.originalId,
      storeProductId: input.store.productId,
    } as Partial<Row> & { store: BillingStore; storeOriginalId: string });
  }
  async patch(id: string, patch: Record<string, unknown>): Promise<void> {
    this.patches.push({ id, patch });
    const row = this.rows.get(id);
    if (row !== undefined) this.rows.set(id, { ...row, ...patch } as Row);
  }
}

export class FakeStoreLedger {
  readonly rows: Transaction[] = [];
  readonly reversals: Record<string, unknown>[] = [];
  /** The next `recordPriced` fails with this, once. */
  failNext: unknown = null;
  /** The next `recordReversal` fails with this, once. */
  failReversal: unknown = null;
  /** Rows that appear only after a failure, as a racing writer's would. */
  racer: Transaction | null = null;

  async findByProviderRef(provider: string, ref: string): Promise<Transaction | null> {
    return this.rows.find((row) => row.provider === provider && row.providerRef === ref) ?? null;
  }

  async recordPriced(input: Record<string, unknown>): Promise<Transaction> {
    if (this.failNext !== null) {
      const failure = this.failNext;
      this.failNext = null;
      if (this.racer !== null) this.rows.push(this.racer);
      throw failure;
    }
    const row = {
      id: `txn-${this.rows.length + 1}`,
      type: input['type'],
      payerId: input['payerId'],
      amount: input['amount'],
      refundedAmount: 0,
      currency: input['currency'],
      provider: input['provider'],
      providerRef: input['providerRef'],
      metadata: input['metadata'],
      region: input['region'] ?? null,
      planId: input['planId'] ?? null,
    } as unknown as Transaction;
    this.rows.push(row);
    return row;
  }

  async recordReversal(input: Record<string, unknown>): Promise<void> {
    if (this.failReversal !== null) {
      const failure = this.failReversal;
      this.failReversal = null;
      throw failure;
    }
    this.reversals.push(input);
    this.rows.push({
      id: `rev-${this.reversals.length}`,
      type: 'refund',
      provider: input['provider'],
      providerRef: input['providerRef'],
      payerId: null,
      amount: input['amount'],
      refundedAmount: 0,
    } as unknown as Transaction);
  }
}

export function sku(overrides: Partial<ConsumableSku> = {}): ConsumableSku {
  return {
    id: 'sku-1',
    code: 'superswipe_5',
    kind: 'superswipe',
    quantity: 5,
    expiryDays: 30,
    storeProducts: { apple: 'coins_100', google: 'coins_100' },
    prices: [{ country: null, currency: 'GBP', amount: 499 }],
    boost: null,
    active: true,
    ...overrides,
  } as unknown as ConsumableSku;
}

class FakeCatalog {
  readonly packs = new Map<string, ConsumableSku>();
  async storePacks(store: BillingStore): Promise<ConsumableSku[]> {
    return [...this.packs.values()].filter((pack) => pack.storeProducts[store] !== undefined);
  }
  async byStoreProduct(store: BillingStore, productId: string): Promise<ConsumableSku | null> {
    return [...this.packs.values()].find((pack) => pack.storeProducts[store] === productId) ?? null;
  }
}

export function harness(options: { apple?: boolean } = {}) {
  const accounts = new FakeAccounts();
  const subscriptionRows = new FakeSubscriptionRows();
  const projected: string[] = [];
  const ledger = new FakeStoreLedger();
  const catalog = new FakeCatalog();
  const fulfilled: string[] = [];
  let fulfilResult = true;
  const revokedPacks: string[] = [];
  const revokedLifetimes: string[] = [];
  const parity: string[] = [];
  const config = new FakeConfigStore({
    'billing.store_sandbox_accepted': true,
    'billing.store_price_parity_tolerance_bps': 0,
    'billing.default_currency': 'USD',
  });
  const pricing = new FakePlanPricing()
    .set({ planId: PLAN, amount: 999, currency: 'GBP' })
    .set({ planId: LIFETIME, interval: 'lifetime', amount: 9_999, currency: 'GBP' })
    .mapStoreProduct('apple', 'premium_monthly', PLAN)
    .mapStoreProduct('google', 'premium_monthly', PLAN)
    .mapStoreProduct('apple', 'lifetime_1', LIFETIME)
    .mapStoreProduct('google', 'lifetime_1', LIFETIME);
  const apple = new FakeAppleSigned();
  const appStore = new FakeAppStore();
  const play = new FakePlay();

  const service = new StoreBillingService(
    accounts as never,
    subscriptionRows as never,
    {
      project: async (id: string) => {
        projected.push(id);
      },
    } as never,
    ledger as never,
    catalog as never,
    {
      fulfil: async (transactionId: string) => {
        fulfilled.push(transactionId);
        return fulfilResult;
      },
    } as never,
    {
      revokePurchase: async (transactionId: string) => {
        revokedPacks.push(transactionId);
        return 3;
      },
    } as never,
    config as never,
    {
      revoke: async (transactionId: string) => {
        revokedLifetimes.push(transactionId);
      },
    } as never,
    fakeDataSource(),
    pricing as never,
    options.apple === false ? null : (apple as never),
    appStore as never,
    play as never,
    // P102b · no coin packs in this catalogue: every consumable is the wallet's.
    {
      packForStoreProduct: async () => null,
      revokeAll: async () => 0,
    } as never,
    {
      recordStorePriceParity: (_store: string, value: string) => {
        parity.push(value);
      },
    } as never,
  );

  return {
    service,
    accounts,
    subscriptionRows,
    projected,
    ledger,
    catalog,
    fulfilled,
    setFulfilResult: (value: boolean) => {
      fulfilResult = value;
    },
    revokedPacks,
    revokedLifetimes,
    parity,
    config,
    pricing,
    apple,
    appStore,
    play,
  };
}
