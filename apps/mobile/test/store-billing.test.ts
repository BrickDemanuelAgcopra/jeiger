/**
 * Store billing on the phone (P78 · TASK-078 · `PAY-1` mobile; ADR-086 §7).
 *
 * No store runs here: the adapter is a fake with the `expo-iap` shapes, so what
 * is under test is the phone's half — what a purchase becomes on the wire, that
 * the server is asked **before** the store is told the purchase is finished,
 * that a pending purchase is never finished, what restore sends, and which
 * products are shown (only those the store priced).
 */

const mockApi = jest.fn();
jest.mock('@/lib/api/client', () => {
  const actual = jest.requireActual<typeof import('@/lib/api/client')>('@/lib/api/client');
  return { ...actual, api: (...args: unknown[]) => mockApi(...args) };
});

import {
  BillingSubscriptionListSchema,
  StoreCatalogSchema,
  StorePurchaseResultSchema,
  StoreRestoreResultSchema,
  type BillingSubscription,
  type StoreCatalog,
  type StorePurchaseResult,
} from '@jeiger/contracts';

import {
  mySubscriptions,
  recordStorePurchase,
  restoreStorePurchases,
  storeCatalog,
} from '@/lib/api/store';
import { subscriptionSentence, manageLabel } from '@/lib/billing/copy';
import { purchaseSentence, restoreSentence, settlePurchase } from '@/lib/billing/purchase-flow';
import type { StoreAdapter } from '@/lib/billing/store-adapter';
import {
  androidOfferToken,
  purchasable,
  purchasableCoins,
  purchaseIdempotencyKey,
  purchaseRequestOf,
  restoreRequestOf,
  storeForPlatform,
  type StorePurchaseLike,
} from '@/lib/billing/store-logic';
import {
  openSession,
  resetStoreSession,
  storeSession,
  type StoreEvent,
  type StoreSession,
} from '@/lib/billing/store-session';

const PLAN = '9a111111-0000-4000-8000-000000000078';
const CATALOG: StoreCatalog = {
  store: 'apple',
  plans: [
    {
      planId: PLAN,
      name: 'Plus',
      audience: 'consumer',
      interval: 'monthly',
      productId: 'jeiger.plus.m',
    },
  ],
  packs: [
    { sku: 'notes-5', kind: 'note', quantity: 5, productId: 'jeiger.notes.5' },
    { sku: 'notes-20', kind: 'note', quantity: 20, productId: 'jeiger.notes.20' },
  ],
};

const JWS = 'eyJhbGciOiJFUzI1NiJ9.eyJ0cmFuc2FjdGlvbklkIjoiMSJ9.c2ln';
const purchase = (overrides: Partial<StorePurchaseLike> = {}): StorePurchaseLike => ({
  id: '2000000000000001',
  productId: 'jeiger.plus.m',
  purchaseToken: JWS,
  purchaseState: 'purchased',
  ...overrides,
});

const result = (overrides: Partial<StorePurchaseResult> = {}): StorePurchaseResult => ({
  store: 'apple',
  productId: 'jeiger.plus.m',
  kind: 'subscription',
  outcome: 'applied',
  environment: 'production',
  subscription: {
    id: '9a111111-0000-4000-8000-000000000001',
    planId: PLAN,
    status: 'active',
    currentPeriodEnd: null,
    autoRenew: true,
  },
  consumable: null,
  coins: null,
  finish: true,
  ...overrides,
});

class FakeAdapter implements StoreAdapter {
  readonly finished: [string, boolean][] = [];
  readonly bought: unknown[] = [];
  purchaseListener: ((purchase: StorePurchaseLike) => void) | undefined;
  errorListener: ((error: { code: string; message: string }) => void) | undefined;
  constructor(
    private readonly priced: { id: string; displayPrice: string }[] = [],
    private readonly ownedPurchases: StorePurchaseLike[] = [],
  ) {}
  readonly asked: [readonly string[], 'subs' | 'in-app'][] = [];
  async products(ids: readonly string[], type: 'subs' | 'in-app') {
    this.asked.push([ids, type]);
    return this.priced.filter((product) => ids.includes(product.id));
  }
  async buy(input: unknown) {
    this.bought.push(input);
  }
  async finish(p: StorePurchaseLike, consumable: boolean) {
    this.finished.push([p.id, consumable]);
  }
  async owned() {
    return this.ownedPurchases;
  }
  onPurchase(listener: (purchase: StorePurchaseLike) => void) {
    this.purchaseListener = listener;
    return () => undefined;
  }
  onError(listener: (error: { code: string; message: string }) => void) {
    this.errorListener = listener;
    return () => undefined;
  }
  async manageSubscriptions() {}
  async close() {}
}

beforeEach(() => mockApi.mockReset());

describe('what a purchase becomes', () => {
  it('bills through the platform’s store, and nowhere else', () => {
    expect(storeForPlatform('ios')).toBe('apple');
    expect(storeForPlatform('android')).toBe('google');
    expect(storeForPlatform('web')).toBeNull();
  });

  it('sends Apple the signed transaction and Play the product and token — nothing else', () => {
    expect(purchaseRequestOf('apple', purchase())).toEqual({
      store: 'apple',
      signedTransaction: JWS,
    });
    expect(purchaseRequestOf('google', purchase({ purchaseToken: 'tok' }))).toEqual({
      store: 'google',
      productId: 'jeiger.plus.m',
      purchaseToken: 'tok',
    });
    expect(purchaseRequestOf('apple', purchase({ purchaseToken: null }))).toBeNull();
  });

  it('keys a purchase by its transaction and state, within the API’s key alphabet', () => {
    const paid = purchaseIdempotencyKey('google', purchase({ id: 'GPA.1234-5678 x/y' }));
    const pending = purchaseIdempotencyKey(
      'google',
      purchase({ id: 'GPA.1234-5678 x/y', purchaseState: 'pending' }),
    );
    expect(paid).toMatch(/^[A-Za-z0-9_.:-]{8,255}$/u);
    expect(paid).not.toBe(pending);
    expect(purchaseIdempotencyKey('apple', purchase())).toBe(
      purchaseIdempotencyKey('apple', purchase()),
    );
  });

  it('restores what has a token', () => {
    expect(
      restoreRequestOf('apple', [purchase(), purchase({ id: '2', purchaseToken: null })]),
    ).toEqual({ store: 'apple', signedTransactions: [JWS] });
    expect(restoreRequestOf('google', [purchase({ purchaseToken: 't' })])).toEqual({
      store: 'google',
      purchases: [{ productId: 'jeiger.plus.m', purchaseToken: 't' }],
    });
  });

  it('shows only what the store priced, at the store’s price', () => {
    const shown = purchasable(CATALOG, [
      { id: 'jeiger.plus.m', displayPrice: '£9.99' },
      { id: 'jeiger.notes.5', displayPrice: '£3.99' },
    ]);
    expect(shown.plans).toEqual([
      {
        planId: PLAN,
        name: 'Plus',
        interval: 'monthly',
        productId: 'jeiger.plus.m',
        displayPrice: '£9.99',
      },
    ]);
    expect(shown.packs.map((pack) => pack.sku)).toEqual(['notes-5']);
  });

  it('buys a Play subscription under the base plan’s offer', () => {
    expect(
      androidOfferToken({
        id: 'p',
        displayPrice: '',
        subscriptionOffers: [
          { id: 'intro', basePlanIdAndroid: 'monthly', offerTokenAndroid: 'intro-token' },
          { id: 'monthly', basePlanIdAndroid: 'monthly', offerTokenAndroid: 'base-token' },
        ],
      }),
    ).toBe('base-token');
    expect(androidOfferToken({ id: 'p', displayPrice: '', subscriptionOffers: [] })).toBeNull();
  });
});

describe('purchasableCoins', () => {
  it('keeps the API’s order and drops a pack the store did not price', () => {
    expect(
      purchasableCoins(
        [
          { pack: 'b', coins: 2, productId: 'p.b' },
          { pack: 'a', coins: 1, productId: 'p.a' },
          { pack: 'c', coins: 3, productId: 'p.c' },
        ],
        [
          { id: 'p.a', displayPrice: '$1' },
          { id: 'p.b', displayPrice: '$2' },
        ],
      ).map((pack) => pack.pack),
    ).toEqual(['b', 'a']);
  });
});

describe('settling a purchase', () => {
  it('asks the server first, then finishes — a pack as a consumable', async () => {
    const adapter = new FakeAdapter();
    const record = jest.fn(async () =>
      result({
        kind: 'consumable',
        subscription: null,
        consumable: { sku: 'notes-5', kind: 'note', quantity: 5 },
      }),
    );

    await settlePurchase({ store: 'apple', adapter, record, restore: jest.fn() }, purchase());

    expect(record).toHaveBeenCalledWith(
      { store: 'apple', signedTransaction: JWS },
      'store-apple-purchased-2000000000000001',
    );
    expect(adapter.finished).toEqual([['2000000000000001', true]]);
  });

  it('finishes a coin pack as a consumable too, so the same pack can be bought again (P102c)', async () => {
    const adapter = new FakeAdapter();
    const record = jest.fn(async () =>
      result({
        productId: 'jeiger.coins.500',
        kind: 'coins',
        subscription: null,
        coins: { pack: 'coins_500', coins: 500 },
      }),
    );
    const settled = await settlePurchase(
      { store: 'google', adapter, record, restore: jest.fn() },
      purchase({ productId: 'jeiger.coins.500', purchaseToken: 'play-token' }),
    );
    expect(adapter.finished).toEqual([['2000000000000001', true]]);
    expect(settled === null ? '' : purchaseSentence(settled)).toBe('Added 500 coins.');
    expect(
      purchaseSentence(
        result({
          kind: 'coins',
          outcome: 'unchanged',
          subscription: null,
          coins: { pack: 'coins_500', coins: 500 },
        }),
      ),
    ).toBe('Those coins are already in your balance.');
  });

  it('never finishes a purchase the store has not been paid for', async () => {
    const adapter = new FakeAdapter();
    const record = jest.fn(async () =>
      result({ outcome: 'pending', finish: false, subscription: null }),
    );

    await settlePurchase(
      { store: 'google', adapter, record, restore: jest.fn() },
      purchase({ purchaseState: 'pending' }),
    );

    expect(adapter.finished).toEqual([]);
  });

  it('leaves a purchase the server refused unfinished, so the store replays it', async () => {
    const adapter = new FakeAdapter();
    const record = jest.fn(async () => {
      throw new Error('owned elsewhere');
    });

    await expect(
      settlePurchase({ store: 'apple', adapter, record, restore: jest.fn() }, purchase()),
    ).rejects.toThrow('owned elsewhere');
    expect(adapter.finished).toEqual([]);
  });
});

describe('the session', () => {
  const deps = (adapter: FakeAdapter | null, overrides: Record<string, unknown> = {}) => ({
    os: 'ios',
    open: async () => adapter,
    catalog: jest.fn(async () => CATALOG),
    accountToken: jest.fn(async () => '6f2c0000-0000-4000-8000-000000000001'),
    record: jest.fn(async () => result()),
    restore: jest.fn(async () => ({ items: [result({ outcome: 'unchanged' })], refused: [] })),
    packageName: 'app.jeiger',
    ...overrides,
  });

  it('is null without a store, without a connection, or when the deployment sells nothing here', async () => {
    expect(await openSession(deps(new FakeAdapter(), { os: 'web' }))).toBeNull();
    expect(await openSession(deps(null))).toBeNull();
    expect(
      await openSession(
        deps(new FakeAdapter(), {
          catalog: jest.fn(async () => {
            throw new Error('503 store_unavailable');
          }),
        }),
      ),
    ).toBeNull();
  });

  it('buys with the account token, settles through the one listener, and tells every screen', async () => {
    const adapter = new FakeAdapter([{ id: 'jeiger.plus.m', displayPrice: '£9.99' }]);
    const dependencies = deps(adapter);
    const session = await openSession(dependencies);
    const events: StoreEvent[] = [];
    const seen: StoreEvent[] = [];
    session?.subscribe((event) => events.push(event));
    session?.subscribe((event) => seen.push(event));

    await session?.buy('jeiger.plus.m');
    expect(adapter.bought).toEqual([
      {
        productId: 'jeiger.plus.m',
        type: 'subs',
        accountToken: '6f2c0000-0000-4000-8000-000000000001',
        offerToken: null,
      },
    ]);

    adapter.purchaseListener?.(purchase());
    await new Promise((resolve) => setImmediate(resolve));
    expect(dependencies.record).toHaveBeenCalledTimes(1);
    expect(events).toEqual([{ type: 'settled', result: result() }]);
    expect(seen).toHaveLength(1);

    adapter.errorListener?.({ code: 'user-cancelled', message: 'Cancelled' });
    expect(events.at(-1)).toEqual({ type: 'cancelled' });
  });

  it('asks the store for coin packs once, offers only the priced ones, and buys them one-time (P102c)', async () => {
    const adapter = new FakeAdapter([
      { id: 'jeiger.plus.m', displayPrice: '£9.99' },
      { id: 'jeiger.coins.500', displayPrice: '£4.99' },
    ]);
    const session = await openSession(deps(adapter));
    const listed = [
      { pack: 'coins_500', coins: 500, productId: 'jeiger.coins.500' },
      { pack: 'coins_unapproved', coins: 9000, productId: 'jeiger.coins.9000' },
    ];
    const offered = await session?.coinPacks(listed);
    expect(offered).toEqual([
      { pack: 'coins_500', coins: 500, productId: 'jeiger.coins.500', displayPrice: '£4.99' },
    ]);
    expect(adapter.asked.at(-1)).toEqual([['jeiger.coins.500', 'jeiger.coins.9000'], 'in-app']);
    await session?.coinPacks(listed);
    // Once the store has answered for a product it is not asked again.
    expect(adapter.asked.at(-1)).toEqual([['jeiger.coins.9000'], 'in-app']);

    await session?.buy('jeiger.coins.500');
    expect(adapter.bought.at(-1)).toMatchObject({ productId: 'jeiger.coins.500', type: 'in-app' });
  });

  it('asks for and buys a lifetime plan as a one-time product, not a subscription (TASK-094i)', async () => {
    const lifetime = {
      planId: '9a111111-0000-4000-8000-000000000079',
      name: 'Forever',
      audience: 'consumer' as const,
      interval: 'lifetime' as const,
      productId: 'jeiger.forever',
    };
    const adapter = new FakeAdapter([
      { id: 'jeiger.plus.m', displayPrice: '£9.99' },
      { id: 'jeiger.forever', displayPrice: '£99.99' },
    ]);
    const session = await openSession(
      deps(adapter, {
        os: 'android',
        catalog: jest.fn(async () => ({ ...CATALOG, plans: [...CATALOG.plans, lifetime] })),
      }),
    );
    expect(adapter.asked).toEqual([
      [['jeiger.plus.m'], 'subs'],
      [['jeiger.forever', 'jeiger.notes.5', 'jeiger.notes.20'], 'in-app'],
    ]);
    expect(session?.plans.map((plan) => plan.productId)).toEqual([
      'jeiger.plus.m',
      'jeiger.forever',
    ]);

    await session?.buy('jeiger.forever');
    await session?.buy('jeiger.notes.5');
    expect(adapter.bought).toEqual([
      expect.objectContaining({ productId: 'jeiger.forever', type: 'in-app', offerToken: null }),
      expect.objectContaining({ productId: 'jeiger.notes.5', type: 'in-app', offerToken: null }),
    ]);
  });

  it('restores what the store says the device owns, in one call with the tap’s key', async () => {
    const adapter = new FakeAdapter([], [purchase()]);
    const dependencies = deps(adapter);
    const session = await openSession(dependencies);

    const restored = await session?.restore('m-restore-key-1');

    expect(dependencies.restore).toHaveBeenCalledWith(
      { store: 'apple', signedTransactions: [JWS] },
      'm-restore-key-1',
    );
    expect(restored?.items).toHaveLength(1);
  });
});

describe('one session per account', () => {
  it('opens once per account, and closes the previous account’s before the next opens', async () => {
    resetStoreSession();
    const log: string[] = [];
    const fakeSession = (name: string) =>
      ({
        close: async () => {
          log.push(`close ${name}`);
        },
      }) as unknown as StoreSession;
    let who: string | null = 'alice';
    const open = jest.fn(async () => {
      log.push(`open ${who}`);
      return fakeSession(who as string);
    });

    const first = await storeSession(async () => who, open);
    expect(await storeSession(async () => who, open)).toBe(first);

    who = 'ben';
    await storeSession(async () => who, open);
    expect(log).toEqual(['open alice', 'close alice', 'open ben']);

    who = null;
    expect(await storeSession(async () => who, open)).toBeNull();
    resetStoreSession();
  });
});

describe('the API layer', () => {
  it('parses every answer with the wire schemas and sends the idempotency key', async () => {
    mockApi.mockResolvedValue({});
    await storeCatalog('google');
    await recordStorePurchase(
      { store: 'apple', signedTransaction: JWS },
      'store-apple-purchased-1',
    );
    await restoreStorePurchases({ store: 'apple', signedTransactions: [] }, 'm-key-12345');
    mockApi.mockResolvedValue({ items: [] });
    await mySubscriptions();

    expect(mockApi).toHaveBeenNthCalledWith(
      1,
      { path: '/me/store/products?store=google' },
      StoreCatalogSchema,
    );
    expect(mockApi).toHaveBeenNthCalledWith(
      2,
      {
        path: '/me/store/purchases',
        method: 'POST',
        body: { store: 'apple', signedTransaction: JWS },
        idempotencyKey: 'store-apple-purchased-1',
      },
      StorePurchaseResultSchema,
    );
    expect(mockApi).toHaveBeenNthCalledWith(
      3,
      expect.objectContaining({ path: '/me/store/restore', idempotencyKey: 'm-key-12345' }),
      StoreRestoreResultSchema,
    );
    expect(mockApi).toHaveBeenNthCalledWith(
      4,
      { path: '/me/subscriptions' },
      BillingSubscriptionListSchema,
    );
  });
});

const subscription = (overrides: Partial<BillingSubscription>): BillingSubscription =>
  ({
    status: 'active',
    currentPeriodEnd: null,
    graceEndsAt: null,
    cancelAtPeriodEnd: false,
    autoRenew: true,
    store: 'apple',
    perpetual: false,
    ...overrides,
  }) as BillingSubscription;

describe('the sentences', () => {
  it('say whether a failed payment still leaves the plan working', () => {
    expect(subscriptionSentence(subscription({ status: 'grace' }))).toMatch(/still works/u);
    expect(subscriptionSentence(subscription({ status: 'past_due' }))).toMatch(/paused/u);
    expect(subscriptionSentence(subscription({ autoRenew: false }))).toMatch(/^Ends/u);
  });

  it('say a lifetime plan is kept for good, never that it ends with a period (TASK-092b)', () => {
    const lifetime = { perpetual: true, autoRenew: false, currentPeriodEnd: null } as const;
    expect(subscriptionSentence(subscription(lifetime))).toBe('Yours to keep. It never renews.');
    expect(subscriptionSentence(subscription({ ...lifetime, status: 'cancelled' }))).toMatch(
      /refunded/u,
    );
  });

  it('send a store subscriber to the store, and name no plan or price themselves', () => {
    expect(manageLabel('apple')).toBe('Manage in the App Store');
    expect(manageLabel('google')).toBe('Manage in Google Play');
    const sentences = [
      purchaseSentence(result()),
      purchaseSentence(result({ outcome: 'pending' })),
      purchaseSentence(
        result({
          kind: 'consumable',
          subscription: null,
          consumable: { sku: 'n', kind: 'note', quantity: 5 },
        }),
      ),
      restoreSentence({ items: [], refused: [] }),
      restoreSentence({ items: [result()], refused: [{ index: 1, code: 'owned_elsewhere' }] }),
    ];
    expect(sentences[2]).toBe('Added 5 Notes.');
    expect(sentences[4]).toBe('Restored 1 purchase. Some belong to another JEIGER account.');
    for (const sentence of sentences) {
      expect(sentence).not.toMatch(/\b(premium|gold|plus|platinum|pro)\b|[£$€]/iu);
    }
  });
});
