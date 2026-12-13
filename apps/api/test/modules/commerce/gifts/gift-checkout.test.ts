/**
 * `GiftCheckoutService` (P76 · `HOME-5`, `COL-2`, `MON-1`; ADR-084): the order
 * of refusals its header lists — frozen, unconfigured, recipient, quote,
 * payable business, payment method, limits — the ledger row recorded before
 * Stripe is asked, and what each PaymentIntent status does to the gift.
 */

import { describe, expect, it } from 'vitest';
import type { GiftCreateRequest } from '@jeiger/contracts';

import { ProductVariantService } from '../../../../src/modules/business/products/product-variant.service.js';
import type { StoredVariant } from '../../../../src/modules/business/products/product-variant.store.js';
import { GiftCheckoutService } from '../../../../src/modules/commerce/gifts/gift-checkout.service.js';
import type { GatewayPaymentIntent } from '../../../../src/modules/commerce/stripe/stripe.gateway.js';
import type { Principal } from '../../../../src/modules/identity/identity.types.js';
import { FeeCurrencyMismatchError } from '../../../../src/modules/monetization/fees/fee.port.js';
import { FakeConfigStore, FakeStripeGateway } from '../support/commerce-fakes.js';
import {
  AT,
  BUSINESS,
  FRIEND,
  FakeConnect,
  FakeGiftLedger,
  FakeGiftStore,
  GIFT,
  PRODUCT,
  SENDER,
} from './gift-fakes.js';

const COLLECTION = '76767676-cccc-4ccc-8ccc-76767676cc01';
const ITEM = '76767676-cccc-4ccc-8ccc-76767676cc02';
const METHOD = '76767676-cccc-4ccc-8ccc-76767676cc03';

const principal = { id: SENDER } as Principal;

interface Product {
  id: string;
  name: string;
  businessId: string;
  priceMinor: string | null;
  currency: string;
  stockStatus: string;
}

function harness() {
  let product: Product | null = {
    id: PRODUCT,
    name: 'Chocolate cake',
    businessId: BUSINESS,
    priceMinor: '2500',
    currency: 'GBP',
    stockStatus: 'in_stock',
  };
  // TASK-294: the real variant rules over an in-memory store; none by default.
  const variants: StoredVariant[] = [];
  const variantService = new ProductVariantService({
    variantsOf: async (_productId: string, options: { activeOnly?: boolean } = {}) =>
      options.activeOnly === true
        ? variants.filter((variant) => variant.status === 'active')
        : variants,
  } as never);
  const products = {
    getPublic: async () => {
      if (product === null) throw new Error('not found');
      return product;
    },
    saleVariant: (productId: string, variantId: string | null | undefined) =>
      variantService.saleVariant(productId, variantId),
  };
  const businesses = { get: async (id: string) => ({ id, name: 'The Bakery' }) };
  const billing = {
    frozen: false,
    configured: true,
    methods: new Map<string, string>([[METHOD, 'pm_card']]),
    assertNotFrozen: async () => {
      if (billing.frozen) throw new Error('frozen');
    },
    assertConfigured: () => {
      if (!billing.configured) throw new Error('unconfigured');
    },
    ensureCustomer: async () => 'cus_sender',
    providerIdFor: async (_userId: string, id: string) => billing.methods.get(id) ?? null,
  };
  const ledger = new FakeGiftLedger();
  const connect = new FakeConnect();
  const config = new FakeConfigStore();
  const store = new FakeGiftStore();
  const gifts = {
    activated: [] as string[],
    failed: [] as string[],
    abandoned: [] as string[],
    activate: async (id: string) => void gifts.activated.push(id),
    paymentFailed: async (id: string) => void gifts.failed.push(id),
    abandon: async (id: string) => void gifts.abandoned.push(id),
  };
  const fees = {
    mismatch: false,
    fail: false,
    queries: [] as Record<string, unknown>[],
    resolveFee: async (query: Record<string, unknown>) => {
      fees.queries.push(query);
      if (fees.fail) throw new Error('fees down');
      if (fees.mismatch) throw new FeeCurrencyMismatchError('gift_fee', 'USD', 'GBP');
      return query.stream === 'gift_fee'
        ? { feeAmount: 150, row: { id: 'fee-gift' }, currency: 'GBP' }
        : { feeAmount: 3000, row: null, currency: 'GBP' };
    },
  };
  const stripe = new FakeStripeGateway();
  const vault = {
    seal: (field: string, value: string) => ({ envelope: Buffer.from(value), index: field }),
  };
  const wishlists = {
    target: { ownerId: FRIEND, productId: PRODUCT, variantId: null } as {
      ownerId: string;
      productId: string;
      variantId: string | null;
    } | null,
    giftTarget: async () => wishlists.target,
  };
  const graph = { blocked: false, isBlockedEitherWay: async () => graph.blocked };
  const names = {
    known: new Set([FRIEND]),
    displayNamesOf: async (ids: string[]) =>
      new Map(ids.filter((id) => names.known.has(id)).map((id) => [id, 'Friend'])),
  };
  const service = new GiftCheckoutService(
    products as never,
    businesses as never,
    billing as never,
    ledger as never,
    connect as never,
    config as never,
    store as never,
    gifts as never,
    fees as never,
    stripe,
    vault as never,
    wishlists as never,
    graph as never,
    names as never,
  );
  return {
    service,
    setProduct: (next: Product | null) => {
      product = next;
    },
    product: () => product,
    variants,
    billing,
    ledger,
    connect,
    config,
    store,
    gifts,
    fees,
    stripe,
    wishlists,
    graph,
    names,
  };
}

const toFriend = (extra: Partial<GiftCreateRequest> = {}): GiftCreateRequest => ({
  productId: PRODUCT,
  recipient: { kind: 'user', userId: FRIEND },
  ...extra,
});

function intentStatus(h: ReturnType<typeof harness>, status: string): void {
  h.stripe.createPaymentIntent = async (args) => {
    const intent: GatewayPaymentIntent = {
      id: 'pi_gift',
      status,
      clientSecret: 'pi_gift_secret',
      amount: args.amount,
    };
    return intent;
  };
}

describe('GiftCheckoutService.quote', () => {
  it('prices the gift fee for the region and caps the commission at the price', async () => {
    const h = harness();

    const quote = await h.service.quote(PRODUCT, 'GB');

    expect(quote).toEqual({
      productId: PRODUCT,
      productName: 'Chocolate cake',
      businessId: BUSINESS,
      businessName: 'The Bakery',
      currency: 'GBP',
      price: 2500,
      giftFee: 150,
      total: 2650,
      expiresInDays: 90,
    });
    expect(h.fees.queries).toEqual([
      { stream: 'gift_fee', region: 'GB' },
      { stream: 'commission_gift', region: 'GB' },
    ]);
  });

  it('quotes with no region scope when none is known', async () => {
    const h = harness();
    await h.service.quote(PRODUCT, undefined);
    expect(h.fees.queries[0]).toEqual({ stream: 'gift_fee' });
  });

  it('refuses a missing, unpriced or unavailable product', async () => {
    const h = harness();
    const base = h.product();
    if (base === null) throw new Error('fixture');

    h.setProduct(null);
    await expect(h.service.quote(PRODUCT, 'GB')).rejects.toMatchObject({ reason: 'not_found' });
    h.setProduct({ ...base, priceMinor: null });
    await expect(h.service.quote(PRODUCT, 'GB')).rejects.toMatchObject({ reason: 'not_priced' });
    for (const stockStatus of ['out_of_stock', 'discontinued']) {
      h.setProduct({ ...base, stockStatus });
      // oxlint-disable-next-line no-await-in-loop -- sequential cases on one harness.
      await expect(h.service.quote(PRODUCT, 'GB')).rejects.toMatchObject({
        reason: 'out_of_stock',
      });
    }
  });

  it('answers a fee priced in another currency as its own refusal and lets other failures through', async () => {
    const h = harness();
    h.fees.mismatch = true;
    await expect(h.service.quote(PRODUCT, 'GB')).rejects.toMatchObject({
      reason: 'fee_currency_mismatch',
    });
    h.fees.mismatch = false;
    h.fees.fail = true;
    await expect(h.service.quote(PRODUCT, 'GB')).rejects.toThrow('fees down');
  });
});

describe('GiftCheckoutService.purchase — refusals', () => {
  it('refuses a frozen account or an unconfigured deployment first', async () => {
    const h = harness();
    h.billing.frozen = true;
    await expect(h.service.purchase({ principal, request: toFriend() })).rejects.toThrow('frozen');
    h.billing.frozen = false;
    h.billing.configured = false;
    await expect(h.service.purchase({ principal, request: toFriend() })).rejects.toThrow(
      'unconfigured',
    );
  });

  it('refuses a gift to yourself, to nobody, or across a block', async () => {
    const h = harness();
    await expect(
      h.service.purchase({
        principal,
        request: toFriend({ recipient: { kind: 'user', userId: SENDER } }),
      }),
    ).rejects.toMatchObject({ reason: 'self_gift' });

    h.names.known.clear();
    await expect(h.service.purchase({ principal, request: toFriend() })).rejects.toMatchObject({
      reason: 'recipient_not_found',
    });

    h.names.known.add(FRIEND);
    h.graph.blocked = true;
    await expect(h.service.purchase({ principal, request: toFriend() })).rejects.toMatchObject({
      reason: 'recipient_not_found',
    });
  });

  it('refuses a wishlist item that is not there or is another product', async () => {
    const h = harness();
    const request = toFriend({
      recipient: { kind: 'wishlist', collectionId: COLLECTION, itemId: ITEM },
    });
    h.wishlists.target = null;
    await expect(h.service.purchase({ principal, request })).rejects.toMatchObject({
      reason: 'not_found',
    });
    h.wishlists.target = { ownerId: FRIEND, productId: 'another', variantId: null };
    await expect(h.service.purchase({ principal, request })).rejects.toMatchObject({
      reason: 'not_found',
    });
  });

  it('refuses when the business cannot be paid', async () => {
    const h = harness();
    h.connect.account = { stripeAccountId: 'acct', payoutsEnabled: false };
    await expect(h.service.purchase({ principal, request: toFriend() })).rejects.toMatchObject({
      reason: 'business_not_payable',
    });
    h.connect.account = null;
    await expect(h.service.purchase({ principal, request: toFriend() })).rejects.toMatchObject({
      reason: 'business_not_payable',
    });
  });

  it('refuses a payment method that is not the sender’s', async () => {
    const h = harness();
    await expect(
      h.service.purchase({ principal, request: toFriend({ paymentMethodId: GIFT }) }),
    ).rejects.toMatchObject({ reason: 'unknown_method' });
  });

  it('refuses past the daily limit and past the open limit, with a sentence for each', async () => {
    const h = harness();
    h.store.sentToday = 10;
    await expect(h.service.purchase({ principal, request: toFriend() })).rejects.toMatchObject({
      reason: 'limit_reached',
      message: 'You can send 10 gifts a day.',
    });
    h.store.sentToday = 0;
    h.store.open = 50;
    await expect(
      h.service.purchase({ principal, request: toFriend(), region: 'GB' }),
    ).rejects.toMatchObject({
      reason: 'limit_reached',
      message: 'You can have 50 unredeemed gifts at once.',
    });
    expect(h.store.locked).toEqual([SENDER, SENDER]);
  });
});

describe('GiftCheckoutService.purchase — the charge', () => {
  it('records the gift and a pending ledger row before asking Stripe, and waits for the webhook', async () => {
    const h = harness();

    const result = await h.service.purchase({
      principal,
      request: toFriend(),
      region: 'GB',
      surface: 'product_page',
      now: AT,
    });

    expect(result).toMatchObject({ giftId: GIFT, transactionId: 'txn-1', status: 'pending' });
    expect(result.clientSecret).toMatch(/_secret_test$/u);
    expect(h.store.inserted[0]).toMatchObject({
      recipientKind: 'user',
      recipientUserId: FRIEND,
      region: 'GB',
      price: 2500,
      giftFee: 150,
      commission: 2500,
      commissionFeeScheduleId: null,
    });
    expect(h.ledger.recorded[0]).toMatchObject({
      type: 'gift',
      amount: 2650,
      feeAmount: 150,
      stream: 'gift_fee',
      surface: 'product_page',
      region: 'GB',
      feeScheduleId: 'fee-gift',
      status: 'pending',
    });
    expect(h.store.attached).toEqual([{ id: GIFT, transactionId: 'txn-1' }]);
    expect(h.ledger.refs).toEqual([{ id: 'txn-1', ref: expect.stringMatching(/^pi_/u) }]);
    expect(
      h.stripe.calls.find((call) => call.method === 'createPaymentIntent')?.args,
    ).toMatchObject({ idempotencyKey: 'gift:txn-1', amount: 2650 });
    expect(h.gifts.activated).toHaveLength(0);
  });

  it('seals an address or a number and defaults the surface to the home feed', async () => {
    const h = harness();

    await h.service.purchase({
      principal,
      request: toFriend({ recipient: { kind: 'email', email: 'a@b.test' } }),
      idempotencyKey: 'client-key',
    });
    await h.service.purchase({
      principal,
      request: toFriend({ recipient: { kind: 'phone', phone: '+447700900123' } }),
    });

    expect(h.store.inserted[0]).toMatchObject({
      recipientKind: 'email',
      recipientUserId: null,
      recipientEmail: { index: 'gifts.recipient_email' },
      region: null,
    });
    expect(h.store.inserted[1]).toMatchObject({
      recipientKind: 'phone',
      recipientPhone: { index: 'gifts.recipient_phone' },
    });
    expect(h.ledger.recorded[0]).toMatchObject({ surface: 'home_masonry' });
    expect(h.ledger.recorded[0]).not.toHaveProperty('region');
    expect(
      h.stripe.calls.find((call) => call.method === 'createPaymentIntent')?.args,
    ).toMatchObject({ idempotencyKey: 'client-key' });
  });

  it('gifts a wishlist item to its owner and cites the item', async () => {
    const h = harness();
    await h.service.purchase({
      principal,
      request: toFriend({
        recipient: { kind: 'wishlist', collectionId: COLLECTION, itemId: ITEM },
      }),
    });
    expect(h.store.inserted[0]).toMatchObject({
      recipientKind: 'wishlist',
      recipientUserId: FRIEND,
      collectionId: COLLECTION,
      collectionItemId: ITEM,
    });
  });

  it('activates at once when a saved card succeeds', async () => {
    const h = harness();
    intentStatus(h, 'succeeded');

    const result = await h.service.purchase({
      principal,
      request: toFriend({ paymentMethodId: METHOD }),
      now: AT,
    });

    expect(result.status).toBe('succeeded');
    expect(h.ledger.advanced).toEqual([{ id: 'txn-1', status: 'succeeded' }]);
    expect(h.gifts.activated).toEqual(['txn-1']);
  });

  it('asks for authentication, or ends the gift when the intent was cancelled', async () => {
    const action = harness();
    intentStatus(action, 'requires_action');
    expect(
      (await action.service.purchase({ principal, request: toFriend({ paymentMethodId: METHOD }) }))
        .status,
    ).toBe('requires_action');
    expect(action.ledger.advanced).toEqual([{ id: 'txn-1', status: 'requires_action' }]);

    const cancelled = harness();
    intentStatus(cancelled, 'canceled');
    expect((await cancelled.service.purchase({ principal, request: toFriend() })).status).toBe(
      'cancelled',
    );
    expect(cancelled.ledger.advanced).toEqual([{ id: 'txn-1', status: 'cancelled' }]);
    expect(cancelled.gifts.failed).toEqual(['txn-1']);
  });

  it('fails the row and the gift when Stripe refuses to create the intent', async () => {
    const h = harness();
    h.stripe.declineNext();

    await expect(
      h.service.purchase({ principal, request: toFriend({ paymentMethodId: METHOD }) }),
    ).rejects.toThrow('declined');

    expect(h.ledger.advanced).toEqual([{ id: 'txn-1', status: 'failed' }]);
    expect(h.gifts.failed).toEqual(['txn-1']);
  });

  it('cites no fee row when the gift fee resolved from none', async () => {
    const h = harness();
    const resolve = h.fees.resolveFee;
    h.fees.resolveFee = async (query) => ({ ...(await resolve(query)), row: null });

    await h.service.purchase({ principal, request: toFriend() });

    expect(h.ledger.recorded[0]).not.toHaveProperty('feeScheduleId');
  });

  it('abandons the gift when the ledger refuses the row', async () => {
    const h = harness();
    h.ledger.failRecord = true;

    await expect(h.service.purchase({ principal, request: toFriend() })).rejects.toThrow(
      'ledger refused',
    );
    expect(h.gifts.abandoned).toEqual([GIFT]);
    expect(h.stripe.countOf('createPaymentIntent')).toBe(0);
  });
});

/** TASK-294 (`BIZ-12` C): a dress in Navy / M at ₱1,250 and Navy / L, sold out. */
const NAVY_M = '29429429-4aaa-4aaa-8aaa-294294294001';
const NAVY_L = '29429429-4aaa-4aaa-8aaa-294294294002';
const RED_M = '29429429-4aaa-4aaa-8aaa-294294294003';

function dressVariants(h: ReturnType<typeof harness>): void {
  const base = { productId: PRODUCT, sku: null, imageId: null };
  h.variants.push(
    {
      ...base,
      id: NAVY_M,
      options: ['Navy', 'M'],
      priceMinor: 125_000,
      stockStatus: 'in_stock',
      position: 0,
      status: 'active',
    },
    {
      ...base,
      id: NAVY_L,
      options: ['Navy', 'L'],
      priceMinor: 99_000,
      stockStatus: 'out_of_stock',
      position: 1,
      status: 'active',
    },
    {
      ...base,
      id: RED_M,
      options: ['Red', 'M'],
      priceMinor: 80_000,
      stockStatus: 'in_stock',
      position: 2,
      status: 'archived',
    },
  );
}

describe('GiftCheckoutService — variants (TASK-294)', () => {
  it('requires a variant for a product sold in variants', async () => {
    const h = harness();
    dressVariants(h);
    await expect(h.service.quote(PRODUCT, 'GB')).rejects.toMatchObject({
      reason: 'variant_required',
    });
    await expect(h.service.purchase({ principal, request: toFriend() })).rejects.toMatchObject({
      reason: 'variant_required',
    });
    expect(h.store.inserted).toEqual([]);
  });

  it('charges the variant’s own price, never the product’s, and stores the variant on the gift', async () => {
    const h = harness();
    dressVariants(h);

    const quote = await h.service.quote(PRODUCT, 'GB', NAVY_M);
    expect(quote).toMatchObject({
      price: 125_000,
      giftFee: 150,
      total: 125_150,
      variantId: NAVY_M,
      variantLabel: 'Navy / M',
    });

    const result = await h.service.purchase({
      principal,
      request: toFriend({ variantId: NAVY_M }),
      region: 'GB',
      now: AT,
    });
    expect(result.quote.price).toBe(125_000);
    expect(h.store.inserted[0]).toMatchObject({
      price: 125_000,
      variantId: NAVY_M,
      variantLabel: 'Navy / M',
    });
    expect(h.ledger.recorded[0]).toMatchObject({ amount: 125_150 });
  });

  it('gifts a wishlist entry as the combination its owner wished for, unless the sender chose one', async () => {
    const h = harness();
    dressVariants(h);
    h.wishlists.target = { ownerId: FRIEND, productId: PRODUCT, variantId: NAVY_M };
    const wishlist = { kind: 'wishlist' as const, collectionId: COLLECTION, itemId: ITEM };

    const result = await h.service.purchase({
      principal,
      request: toFriend({ recipient: wishlist }),
    });
    expect(result.quote).toMatchObject({ variantId: NAVY_M, price: 125_000 });

    // An entry wished before variants existed: the sender's choice, or `variant_required`.
    h.wishlists.target = { ownerId: FRIEND, productId: PRODUCT, variantId: null };
    await expect(
      h.service.purchase({ principal, request: toFriend({ recipient: wishlist }) }),
    ).rejects.toMatchObject({ reason: 'variant_required' });
  });

  it('refuses a sold-out, archived or unknown variant, and a variant of a product without any', async () => {
    const h = harness();
    dressVariants(h);
    for (const variantId of [NAVY_L, RED_M, GIFT]) {
      // oxlint-disable-next-line no-await-in-loop -- sequential cases on one harness.
      await expect(
        h.service.purchase({ principal, request: toFriend({ variantId }) }),
      ).rejects.toMatchObject({ reason: 'variant_unavailable' });
    }

    const plain = harness();
    await expect(plain.service.quote(PRODUCT, 'GB', NAVY_M)).rejects.toMatchObject({
      reason: 'variant_unavailable',
    });
    expect(h.store.inserted).toEqual([]);
  });
});
