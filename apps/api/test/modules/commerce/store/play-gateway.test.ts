/**
 * `PlayClient` (P78 · ADR-086): the Play Developer API as the store service
 * reads it. The library is replaced by a stand-in that answers what Google
 * would, so these prove the mapping — instants as `Date`, the acknowledgement
 * and test-purchase flags, a line item's recurring price — and the two
 * behaviours the service depends on: a token Play does not know (404) or has
 * purged (410) is `null` rather than an error, and an unconfigured deployment
 * refuses to build a client at all.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const google = vi.hoisted(() => ({
  subscriptionsv2Get: vi.fn(),
  productsGet: vi.fn(),
  subscriptionsAcknowledge: vi.fn(),
  productsConsume: vi.fn(),
  productsAcknowledge: vi.fn(),
  built: vi.fn(),
  auth: vi.fn(),
}));

vi.mock('@googleapis/androidpublisher', () => ({
  androidpublisher: (options: unknown) => {
    google.built(options);
    return {
      purchases: {
        subscriptionsv2: { get: google.subscriptionsv2Get },
        subscriptions: { acknowledge: google.subscriptionsAcknowledge },
        products: {
          get: google.productsGet,
          consume: google.productsConsume,
          acknowledge: google.productsAcknowledge,
        },
      },
    };
  },
  auth: {
    // A constructor function: `new auth.GoogleAuth(...)` is all the client does with it.
    GoogleAuth: function GoogleAuth(options: unknown) {
      google.auth(options);
    },
  },
}));

import { PlayClient } from '../../../../src/modules/commerce/store/play.gateway.js';
import type { EnvService } from '../../../../src/env/env.service.js';

const PACKAGE = 'app.jeiger.test';
const KEY = '/var/run/secrets/play.json';

function clientWith(env: Record<string, string | undefined>): PlayClient {
  return new PlayClient({ optional: (key: string) => env[key] } as unknown as EnvService);
}

const configured = () =>
  clientWith({ GOOGLE_PLAY_PACKAGE_NAME: PACKAGE, GOOGLE_PLAY_SERVICE_ACCOUNT_KEY_PATH: KEY });

beforeEach(() => {
  for (const fn of Object.values(google)) fn.mockReset();
});

describe('PlayClient.packageName', () => {
  it('names the package only when both the name and the key are deployed', () => {
    expect(configured().packageName()).toBe(PACKAGE);
    expect(clientWith({ GOOGLE_PLAY_PACKAGE_NAME: PACKAGE }).packageName()).toBeNull();
    expect(clientWith({ GOOGLE_PLAY_SERVICE_ACCOUNT_KEY_PATH: KEY }).packageName()).toBeNull();
  });

  it('refuses every call on an unconfigured deployment rather than asking Google', async () => {
    const client = clientWith({ GOOGLE_PLAY_PACKAGE_NAME: PACKAGE });
    await expect(client.getSubscription('tok')).rejects.toThrow(/not configured/u);
    await expect(client.getProduct('coins', 'tok')).rejects.toThrow(/not configured/u);
    expect(google.built).not.toHaveBeenCalled();
  });
});

describe('PlayClient.getSubscription', () => {
  it('maps a subscription with its line items and builds the client once', async () => {
    google.subscriptionsv2Get.mockResolvedValue({
      data: {
        subscriptionState: 'SUBSCRIPTION_STATE_ACTIVE',
        startTime: '2026-09-01T00:00:00.000Z',
        linkedPurchaseToken: 'old-token',
        acknowledgementState: 'ACKNOWLEDGEMENT_STATE_ACKNOWLEDGED',
        externalAccountIdentifiers: { obfuscatedExternalAccountId: 'acct-token' },
        regionCode: 'GB',
        testPurchase: {},
        lineItems: [
          {
            productId: 'premium_monthly',
            expiryTime: '2026-10-01T00:00:00.000Z',
            autoRenewingPlan: {
              autoRenewEnabled: true,
              recurringPrice: { units: '9', nanos: 990_000_000, currencyCode: 'GBP' },
            },
            offerPhase: { freeTrial: {} },
            latestSuccessfulOrderId: 'GPA.1',
          },
          {
            expiryTime: 'not a date',
            autoRenewingPlan: { recurringPrice: {} },
          },
          { autoRenewingPlan: {} },
        ],
      },
    });
    const client = configured();

    const subscription = await client.getSubscription('tok');
    await client.getSubscription('tok');

    expect(google.built).toHaveBeenCalledTimes(1);
    expect(google.auth).toHaveBeenCalledWith(expect.objectContaining({ keyFile: KEY }));
    expect(google.subscriptionsv2Get).toHaveBeenCalledWith({ packageName: PACKAGE, token: 'tok' });
    expect(subscription).toEqual({
      state: 'SUBSCRIPTION_STATE_ACTIVE',
      startedAt: new Date('2026-09-01T00:00:00.000Z'),
      linkedPurchaseToken: 'old-token',
      acknowledged: true,
      obfuscatedAccountId: 'acct-token',
      regionCode: 'GB',
      testPurchase: true,
      lineItems: [
        {
          productId: 'premium_monthly',
          expiresAt: new Date('2026-10-01T00:00:00.000Z'),
          autoRenew: true,
          freeTrial: true,
          recurringPrice: { units: '9', nanos: 990_000_000, currencyCode: 'GBP' },
          latestOrderId: 'GPA.1',
        },
        {
          productId: '',
          expiresAt: null,
          autoRenew: false,
          freeTrial: false,
          recurringPrice: { units: null, nanos: null, currencyCode: null },
          latestOrderId: null,
        },
        {
          productId: '',
          expiresAt: null,
          autoRenew: false,
          freeTrial: false,
          recurringPrice: null,
          latestOrderId: null,
        },
      ],
    });
  });

  it('reads an answer with nothing in it as nulls and no line items', async () => {
    google.subscriptionsv2Get.mockResolvedValue({ data: {} });

    expect(await configured().getSubscription('tok')).toEqual({
      state: null,
      startedAt: null,
      linkedPurchaseToken: null,
      acknowledged: false,
      obfuscatedAccountId: null,
      regionCode: null,
      testPurchase: false,
      lineItems: [],
    });
  });

  it('answers null for a token Play does not know (404) or has purged (410)', async () => {
    google.subscriptionsv2Get.mockRejectedValueOnce({ status: 404 });
    google.subscriptionsv2Get.mockRejectedValueOnce({ response: { status: 410 } });
    const client = configured();

    expect(await client.getSubscription('unknown')).toBeNull();
    expect(await client.getSubscription('purged')).toBeNull();
  });

  it('lets every other failure through', async () => {
    google.subscriptionsv2Get.mockRejectedValue(Object.assign(new Error('boom'), { status: 500 }));
    await expect(configured().getSubscription('tok')).rejects.toThrow('boom');
  });
});

describe('PlayClient.getProduct', () => {
  it('maps a one-time purchase', async () => {
    google.productsGet.mockResolvedValue({
      data: {
        productId: 'coins_100',
        orderId: 'GPA.2',
        purchaseState: 0,
        consumptionState: 1,
        acknowledgementState: 1,
        obfuscatedExternalAccountId: 'acct-token',
        regionCode: 'US',
        purchaseType: 0,
        purchaseTimeMillis: '1790000000000',
      },
    });

    expect(await configured().getProduct('coins_100', 'tok')).toEqual({
      productId: 'coins_100',
      orderId: 'GPA.2',
      purchaseState: 0,
      consumptionState: 1,
      acknowledged: true,
      obfuscatedAccountId: 'acct-token',
      regionCode: 'US',
      testPurchase: true,
      purchasedAt: new Date(1_790_000_000_000),
    });
    expect(google.productsGet).toHaveBeenCalledWith({
      packageName: PACKAGE,
      productId: 'coins_100',
      token: 'tok',
    });
  });

  it('falls back to the asked product id and reads no purchase time as null', async () => {
    google.productsGet.mockResolvedValue({ data: { purchaseTimeMillis: 'nope' } });

    expect(await configured().getProduct('coins_100', 'tok')).toEqual({
      productId: 'coins_100',
      orderId: null,
      purchaseState: null,
      consumptionState: null,
      acknowledged: false,
      obfuscatedAccountId: null,
      regionCode: null,
      testPurchase: false,
      purchasedAt: null,
    });
  });

  it('answers null for a gone token and rethrows anything else', async () => {
    google.productsGet.mockRejectedValueOnce({ status: 404 });
    google.productsGet.mockRejectedValueOnce(new Error('network'));
    const client = configured();

    expect(await client.getProduct('coins_100', 'gone')).toBeNull();
    await expect(client.getProduct('coins_100', 'tok')).rejects.toThrow('network');
  });
});

describe('PlayClient acknowledgements', () => {
  it('acknowledges a subscription, consumes a pack and acknowledges a lifetime product', async () => {
    const client = configured();

    await client.acknowledgeSubscription('premium_monthly', 't1');
    await client.consumeProduct('coins_100', 't2');
    await client.acknowledgeProduct('lifetime', 't3');

    expect(google.subscriptionsAcknowledge).toHaveBeenCalledWith({
      packageName: PACKAGE,
      subscriptionId: 'premium_monthly',
      token: 't1',
      requestBody: {},
    });
    expect(google.productsConsume).toHaveBeenCalledWith({
      packageName: PACKAGE,
      productId: 'coins_100',
      token: 't2',
    });
    expect(google.productsAcknowledge).toHaveBeenCalledWith({
      packageName: PACKAGE,
      productId: 'lifetime',
      token: 't3',
      requestBody: {},
    });
  });
});
