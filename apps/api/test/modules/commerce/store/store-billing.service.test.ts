/**
 * `StoreBillingService` — the one decider behind four doors (P78 · `PAY-1`
 * mobile, `PLAN-1`; ADR-086; TASK-092b lifetime plans).
 *
 * Over the in-memory harness: every Apple transaction type and Play purchase
 * state, the status lookup and its fallbacks, the two-row rule's `applied` /
 * `unchanged` / stale outcomes, the refund and supersede paths, and the money
 * rules of `recordCharge` (parity, sandbox at zero, a raced unique index). The
 * SQL and a genuinely signed chain run in
 * `test/integration/store-billing.integration.test.ts`.
 */

import { describe, expect, it } from 'vitest';

import { AppleSignatureError } from '../../../../src/modules/commerce/store/apple-signed-data.js';
import {
  StoreRejectedError,
  storefrontRegion,
} from '../../../../src/modules/commerce/store/store-billing.service.js';
import {
  DAY,
  LIFETIME,
  NOW,
  OTHER,
  PACKAGE,
  PLAN,
  USER,
  harness,
  playProduct,
  playSubscription,
  sku,
  type AppleTx,
} from './store-billing-harness.js';

const later = (days: number) => NOW.getTime() + days * DAY;

function appleSub(overrides: AppleTx = {}): AppleTx {
  return {
    type: 'Auto-Renewable Subscription',
    productId: 'premium_monthly',
    transactionId: '2000000000000009',
    originalTransactionId: '2000000000000001',
    price: 9_990,
    currency: 'GBP',
    storefront: 'GBR',
    purchaseDate: NOW.getTime() - DAY,
    expiresDate: later(29),
    signedDate: NOW.getTime() - 1_000,
    ...overrides,
  };
}

const appleBuy = (jws: string) => ({ store: 'apple' as const, signedTransaction: jws });
const googleBuy = (productId: string, purchaseToken: string) => ({
  store: 'google' as const,
  productId,
  purchaseToken,
});

async function refusal(work: Promise<unknown>): Promise<string> {
  try {
    await work;
  } catch (error) {
    if (error instanceof StoreRejectedError) return error.code;
    throw error;
  }
  throw new Error('expected a refusal');
}

describe('availability and the catalogue', () => {
  it('answers each store by its own configuration', () => {
    const configured = harness();
    expect(configured.service.available('apple')).toBe(true);
    expect(configured.service.available('google')).toBe(true);

    const bare = harness({ apple: false });
    bare.play.name = null;
    expect(bare.service.available('apple')).toBe(false);
    expect(bare.service.available('google')).toBe(false);
  });

  it('refuses the catalogue and a purchase at a store the deployment has not configured', async () => {
    const bare = harness({ apple: false });
    bare.play.name = null;

    expect(await refusal(bare.service.catalogue('apple'))).toBe('store_unavailable');
    expect(await refusal(bare.service.catalogue('google'))).toBe('store_unavailable');
    expect(await refusal(bare.service.purchase(USER, appleBuy('a.b.c')))).toBe('store_unavailable');
  });

  it('lists the store’s plans and packs with the product id for that store', async () => {
    const h = harness();
    h.catalog.packs.set('p', sku());

    const catalogue = await h.service.catalogue('google');

    expect(catalogue.store).toBe('google');
    expect(catalogue.plans.map((plan) => plan.productId)).toEqual([
      'premium_monthly',
      'lifetime_1',
    ]);
    expect(catalogue.packs).toEqual([
      { sku: 'superswipe_5', kind: 'superswipe', quantity: 5, productId: 'coins_100' },
    ]);
  });

  it('hands out the account token the store signs back', async () => {
    expect(await harness().service.accountToken(USER)).toBe(`token-of-${USER}`);
  });
});

describe('Apple: a consumable pack', () => {
  it('records the charge once, credits it, and a replay changes nothing', async () => {
    const h = harness();
    h.catalog.packs.set('p', sku());
    h.apple.add('pack', {
      type: 'Consumable',
      productId: 'coins_100',
      transactionId: 't-pack',
      price: 4_990,
      currency: 'GBP',
      storefront: 'GBR',
    });

    const first = await h.service.purchase(USER, appleBuy('pack'), 'US', NOW);
    h.setFulfilResult(false);
    const second = await h.service.purchase(USER, appleBuy('pack'), 'US', NOW);

    expect(first).toMatchObject({
      kind: 'consumable',
      outcome: 'applied',
      consumable: { sku: 'superswipe_5', kind: 'superswipe', quantity: 5 },
      finish: true,
    });
    expect(second.outcome).toBe('unchanged');
    expect(h.ledger.rows).toHaveLength(1);
    expect(h.ledger.rows[0]).toMatchObject({
      type: 'consumable',
      payerId: USER,
      amount: 499,
      currency: 'GBP',
      region: 'GB',
      metadata: expect.objectContaining({
        sku_id: 'sku-1',
        quantity: '5',
        expiry_days: '30',
        price_parity: 'match',
        charged_amount: '499',
        catalogue_amount: '499',
      }),
    });
  });

  it('records a never-expiring pack with an empty expiry and falls back to the request country', async () => {
    const h = harness();
    h.catalog.packs.set('p', sku({ expiryDays: null }));
    h.apple.add('pack', { type: 'Consumable', productId: 'coins_100', transactionId: 't-2' });

    await h.service.purchase(USER, appleBuy('pack'), 'US', NOW);

    expect(h.ledger.rows[0]).toMatchObject({
      region: 'US',
      amount: 499,
      currency: 'GBP',
      metadata: expect.objectContaining({ expiry_days: '', price_parity: 'unknown' }),
    });
    expect(h.parity).toEqual(['unknown']);
  });

  it('refuses a product JEIGER does not sell', async () => {
    const h = harness();
    h.apple.add('pack', { type: 'Consumable', productId: 'nope', transactionId: 't-3' });

    expect(await refusal(h.service.purchase(USER, appleBuy('pack')))).toBe('unknown_product');
  });

  it('refunds a revoked pack without asking who owns it, and takes back its credits', async () => {
    const h = harness();
    h.catalog.packs.set('p', sku());
    h.apple.add('pack', {
      type: 'Consumable',
      productId: 'coins_100',
      transactionId: 't-4',
      price: 4_990,
      currency: 'GBP',
    });
    await h.service.purchase(USER, appleBuy('pack'), undefined, NOW);
    h.apple.add('revoked', {
      type: 'Consumable',
      productId: 'coins_100',
      transactionId: 't-4',
      revocationDate: NOW.getTime(),
    });

    const result = await h.service.purchase(OTHER, appleBuy('revoked'), undefined, NOW);

    expect(result.outcome).toBe('revoked');
    expect(h.ledger.reversals).toEqual([
      expect.objectContaining({
        parentTransactionId: 'txn-1',
        type: 'refund',
        amount: 499,
        providerRef: 't-4:refund',
      }),
    ]);
    expect(h.revokedPacks).toEqual(['txn-1']);
  });

  it('refuses somebody else’s receipt', async () => {
    const h = harness();
    h.catalog.packs.set('p', sku());
    h.accounts.owners.set('tok-alice', USER);
    h.apple.add('pack', {
      type: 'Consumable',
      productId: 'coins_100',
      transactionId: 't-5',
      appAccountToken: 'tok-alice',
    });

    expect(await refusal(h.service.purchase(OTHER, appleBuy('pack')))).toBe('owned_elsewhere');
  });
});

describe('Apple: verification and environment', () => {
  it('maps the verifier’s refusals to catalogued codes and lets other errors through', async () => {
    const h = harness();

    h.apple.refuse = new AppleSignatureError('wrong_app', null);
    expect(await refusal(h.service.purchase(USER, appleBuy('x')))).toBe('wrong_app');
    h.apple.refuse = new AppleSignatureError('invalid_signature', null);
    expect(await refusal(h.service.purchase(USER, appleBuy('x')))).toBe('invalid_signature');
    h.apple.refuse = new Error('apple down');
    await expect(h.service.purchase(USER, appleBuy('x'))).rejects.toThrow('apple down');
  });

  it('refuses a sandbox purchase where sandbox is not accepted', async () => {
    const h = harness();
    h.config.set('billing.store_sandbox_accepted', false);
    h.apple.add('sb', appleSub(), 'sandbox');

    expect(await refusal(h.service.purchase(USER, appleBuy('sb')))).toBe('sandbox_refused');
  });

  it('refuses a transaction missing a field it needs', async () => {
    const h = harness();
    h.apple.add('bad', { type: 'Consumable', productId: 'coins_100', transactionId: '' });

    expect(await refusal(h.service.purchase(USER, appleBuy('bad')))).toBe('invalid_signature');
  });

  it('refuses a product type JEIGER does not sell', async () => {
    const h = harness();
    h.apple.add('nr', { type: 'Non-Renewing Subscription', productId: 'x', transactionId: '1' });

    expect(await refusal(h.service.purchase(USER, appleBuy('nr')))).toBe('unknown_product');
  });
});

describe('Apple: an auto-renewable subscription', () => {
  it('creates the row, projects it and records the charge, when the status lookup fails', async () => {
    const h = harness();
    h.apple.add('sub', appleSub());
    h.appStore.answer = new Error('App Store Server API down');

    const result = await h.service.purchase(USER, appleBuy('sub'), 'US', NOW);

    expect(result).toMatchObject({
      kind: 'subscription',
      outcome: 'applied',
      environment: 'production',
      subscription: { planId: PLAN, status: 'active', autoRenew: true },
    });
    const row = h.subscriptionRows.key('apple', '2000000000000001');
    expect(row).toMatchObject({ userId: USER, region: 'GB', currency: 'GBP' });
    expect(h.projected).toEqual([row?.id]);
    expect(h.ledger.rows[0]).toMatchObject({
      type: 'subscription',
      amount: 999,
      planId: PLAN,
      metadata: expect.objectContaining({
        billing_subscription_id: row?.id,
        price_parity: 'match',
      }),
    });
  });

  it('prefers the latest transaction and renewal info Apple reports for the same subscription', async () => {
    const h = harness();
    h.apple.add('sub', appleSub());
    h.apple.add(
      'latest',
      appleSub({
        transactionId: '2000000000000010',
        expiresDate: later(59),
        signedDate: NOW.getTime() - 10,
      }),
    );
    h.apple.renewals.set('renewal', { autoRenewStatus: 0, appAccountToken: undefined });
    h.appStore.answer = {
      status: 1,
      signedTransactionInfo: 'latest',
      signedRenewalInfo: 'renewal',
    };

    const result = await h.service.purchase(USER, appleBuy('sub'), undefined, NOW);

    expect(result.subscription).toMatchObject({
      autoRenew: false,
      currentPeriodEnd: new Date(later(59)).toISOString(),
    });
    expect(h.ledger.rows[0]?.providerRef).toBe('2000000000000010');
  });

  it('keeps the phone’s transaction when the lookup answers for another subscription', async () => {
    const h = harness();
    h.apple.add('sub', appleSub());
    h.apple.add('other', appleSub({ originalTransactionId: '999', transactionId: '1000' }));
    h.appStore.answer = { status: 1, signedTransactionInfo: 'other', signedRenewalInfo: null };

    await h.service.purchase(USER, appleBuy('sub'), undefined, NOW);

    expect(h.ledger.rows[0]?.providerRef).toBe('2000000000000009');
  });

  it('starts a free trial with a trial end, and binds a token-named owner', async () => {
    const h = harness();
    h.accounts.owners.set('tok', USER);
    h.apple.add(
      'trial',
      appleSub({ offerDiscountType: 'FREE_TRIAL', appAccountToken: 'tok', storefront: 'XXX' }),
    );

    const result = await h.service.purchase(USER, appleBuy('trial'), 'FR', NOW);

    expect(result.subscription?.status).toBe('trialing');
    const row = h.subscriptionRows.key('apple', '2000000000000001');
    expect(row?.trialEndsAt).toEqual(new Date(later(29)));
    expect(row?.region).toBe('FR');
  });

  it('drops a period start it cannot vouch for, and records no charge without a transaction id', async () => {
    const h = harness();
    h.apple.add(
      'odd',
      appleSub({
        transactionId: undefined,
        purchaseDate: later(40),
        expiresDate: later(29),
        signedDate: undefined,
      }),
    );

    await h.service.purchase(USER, appleBuy('odd'), undefined, NOW);

    const row = h.subscriptionRows.key('apple', '2000000000000001');
    expect(row?.currentPeriodStart).toBeNull();
    expect(row?.storeStateAt).toEqual(NOW);
    expect(h.ledger.rows).toHaveLength(0);
  });

  it('answers a subscription product mapped to a lifetime plan, or to nothing, as unknown', async () => {
    const h = harness();
    h.apple.add('life', appleSub({ productId: 'lifetime_1' }));
    h.apple.add('none', appleSub({ productId: 'nothing' }));

    expect(await refusal(h.service.purchase(USER, appleBuy('life')))).toBe('unknown_product');
    expect(await refusal(h.service.purchase(USER, appleBuy('none')))).toBe('unknown_product');
  });

  it('refuses a snapshot older than the one already applied, and still projects', async () => {
    const h = harness();
    const row = h.subscriptionRows.seed({
      store: 'apple',
      storeOriginalId: '2000000000000001',
      storeStateAt: NOW,
    });
    h.apple.add('old', appleSub({ signedDate: NOW.getTime() - DAY }));

    const result = await h.service.purchase(USER, appleBuy('old'), undefined, NOW);

    expect(result.outcome).toBe('unchanged');
    expect(h.subscriptionRows.patches).toHaveLength(0);
    expect(h.projected).toEqual([row.id]);
  });

  it('patches an existing row: unchanged when nothing moved, applied when something did', async () => {
    const h = harness();
    const expires = new Date(later(29));
    h.subscriptionRows.seed({
      store: 'apple',
      storeOriginalId: '2000000000000001',
      storeStateAt: new Date(NOW.getTime() - 2 * DAY),
      currentPeriodEnd: expires,
      graceEndsAt: null,
      region: 'GB',
    } as never);
    h.apple.add('same', appleSub({ transactionId: undefined }));
    h.apple.add('renewed', appleSub({ transactionId: undefined, expiresDate: later(59) }));

    const same = await h.service.purchase(USER, appleBuy('same'), undefined, NOW);
    const renewed = await h.service.purchase(USER, appleBuy('renewed'), undefined, NOW);

    expect(same.outcome).toBe('unchanged');
    expect(renewed.outcome).toBe('applied');
    expect(h.subscriptionRows.patches[0]?.patch).toMatchObject({
      cancelAtPeriodEnd: false,
      region: 'GB',
    });
  });

  it('keeps the stored region when the store names none', async () => {
    const h = harness();
    h.subscriptionRows.seed({
      store: 'apple',
      storeOriginalId: '2000000000000001',
      storeStateAt: new Date(NOW.getTime() - 2 * DAY),
    });
    h.apple.add('noregion', appleSub({ storefront: undefined, transactionId: undefined }));

    await h.service.purchase(USER, appleBuy('noregion'), undefined, NOW);

    expect(h.subscriptionRows.patches[0]?.patch).not.toHaveProperty('region');
  });

  it('refunds a revoked renewal instead of recording it', async () => {
    const h = harness();
    h.apple.add('sub', appleSub());
    await h.service.purchase(USER, appleBuy('sub'), undefined, NOW);
    h.apple.add('revoked', appleSub({ revocationDate: NOW.getTime(), signedDate: NOW.getTime() }));

    const result = await h.service.purchase(USER, appleBuy('revoked'), undefined, NOW);

    expect(result.outcome).toBe('revoked');
    expect(result.subscription?.status).toBe('cancelled');
    expect(h.ledger.reversals).toHaveLength(1);
    expect(h.revokedLifetimes).toEqual(['txn-1']);
  });
});

const lifetime = (overrides: AppleTx = {}): AppleTx => ({
  type: 'Non-Consumable',
  productId: 'lifetime_1',
  transactionId: 'life-1',
  price: 99_990,
  currency: 'GBP',
  purchaseDate: NOW.getTime() - 1_000,
  ...overrides,
});

describe('Apple: a lifetime plan (non-consumable)', () => {
  it('records the charge, creates the perpetual row once and says unchanged on a replay', async () => {
    const h = harness();
    h.apple.add('life', lifetime());

    const first = await h.service.purchase(USER, appleBuy('life'), undefined, NOW);
    const second = await h.service.purchase(USER, appleBuy('life'), undefined, NOW);

    expect(first).toMatchObject({
      kind: 'subscription',
      outcome: 'applied',
      subscription: { planId: LIFETIME, currentPeriodEnd: null, autoRenew: false },
    });
    expect(second.outcome).toBe('unchanged');
    expect(h.ledger.rows).toHaveLength(1);
    expect(h.ledger.rows[0]).toMatchObject({ metadata: { lifetime_plan_id: LIFETIME } });
    expect(h.subscriptionRows.key('apple', 'life-1')?.currency).toBe('GBP');
  });

  it('refuses a non-consumable that is not a lifetime plan', async () => {
    const h = harness();
    h.apple.add('x', lifetime({ productId: 'premium_monthly' }));

    expect(await refusal(h.service.purchase(USER, appleBuy('x')))).toBe('unknown_product');
  });

  it('revokes a refunded lifetime plan and describes the row, or no row', async () => {
    const h = harness();
    h.apple.add('revoked', lifetime({ revocationDate: NOW.getTime() }));

    const nothing = await h.service.purchase(USER, appleBuy('revoked'), undefined, NOW);
    expect(nothing).toMatchObject({ outcome: 'revoked', subscription: null });

    h.apple.add('life', lifetime({ transactionId: 'life-2' }));
    await h.service.purchase(USER, appleBuy('life'), undefined, NOW);
    h.apple.add('revoked2', lifetime({ transactionId: 'life-2', revocationDate: NOW.getTime() }));
    const revoked = await h.service.purchase(USER, appleBuy('revoked2'), undefined, NOW);

    expect(revoked.outcome).toBe('revoked');
    expect(revoked.subscription?.planId).toBe(LIFETIME);
    expect(h.revokedLifetimes).toEqual(['txn-1']);
  });
});

describe('restore', () => {
  it('applies what it can and reports each refusal by index', async () => {
    const h = harness();
    h.catalog.packs.set('p', sku());
    h.apple.add('pack', { type: 'Consumable', productId: 'coins_100', transactionId: 'r-1' });
    h.apple.add('unknown', { type: 'Consumable', productId: 'nope', transactionId: 'r-2' });

    const result = await h.service.restore(
      USER,
      { store: 'apple', signedTransactions: ['unknown', 'pack'] },
      undefined,
      NOW,
    );

    expect(result.items.map((item) => item.outcome)).toEqual(['applied']);
    expect(result.refused).toEqual([{ index: 0, code: 'unknown_product' }]);
  });

  it('restores Play purchases by product', async () => {
    const h = harness();
    h.play.subscriptions.set('tok', playSubscription());

    const result = await h.service.restore(
      USER,
      { store: 'google', purchases: [{ productId: 'premium_monthly', purchaseToken: 'tok' }] },
      undefined,
      NOW,
    );

    expect(result.items).toHaveLength(1);
  });

  it('stops on an error that is not a refusal about one purchase', async () => {
    const h = harness();
    h.apple.refuse = new Error('boom');

    await expect(
      h.service.restore(USER, { store: 'apple', signedTransactions: ['a'] }),
    ).rejects.toThrow('boom');
  });
});

describe('Apple Server Notifications', () => {
  it('ignores a TEST notification and one that carries no transaction', async () => {
    const h = harness();

    expect(await h.service.appleNotification({ notificationType: 'TEST' })).toBe('ignored');
    expect(await h.service.appleNotification({ notificationType: 'DID_RENEW', data: {} })).toBe(
      'ignored',
    );
  });

  it('ignores a purchase nobody has presented yet', async () => {
    const h = harness();
    h.apple.add('sub', appleSub());

    expect(
      await h.service.appleNotification(
        { notificationType: 'DID_RENEW', data: { signedTransactionInfo: 'sub' } },
        NOW,
      ),
    ).toBe('ignored');
  });

  it('applies a renewal with its status and renewal info at the notification’s instant', async () => {
    const h = harness();
    h.subscriptionRows.seed({
      store: 'apple',
      storeOriginalId: '2000000000000001',
      storeStateAt: new Date(NOW.getTime() - DAY),
    });
    h.apple.add('sub', appleSub());
    h.apple.renewals.set('renewal', {
      autoRenewStatus: 1,
      gracePeriodExpiresDate: later(3),
      isInBillingRetryPeriod: true,
    });

    const outcome = await h.service.appleNotification(
      {
        notificationType: 'DID_FAIL_TO_RENEW',
        signedDate: NOW.getTime(),
        data: { signedTransactionInfo: 'sub', signedRenewalInfo: 'renewal', status: 4 },
      },
      NOW,
    );

    expect(outcome).toBe('processed');
    const row = h.subscriptionRows.key('apple', '2000000000000001');
    expect(row).toMatchObject({ status: 'grace', graceEndsAt: new Date(later(3)) });
    expect(row?.storeStateAt).toEqual(NOW);
    expect(h.appStore.asked).toEqual([]);
  });

  it('rethrows a failure that is not about ownership', async () => {
    const h = harness();
    h.apple.add('pack', { type: 'Consumable', productId: 'nope', transactionId: 'n-1' });

    await expect(
      h.service.appleNotification({ data: { signedTransactionInfo: 'pack' } }),
    ).rejects.toBeInstanceOf(StoreRejectedError);
  });

  it('refuses when App Store purchases are not configured', async () => {
    const h = harness({ apple: false });

    await expect(
      h.service.appleNotification({ data: { signedTransactionInfo: 'x' } }),
    ).rejects.toMatchObject({ code: 'store_unavailable' });
  });
});

describe('Google Play: a subscription', () => {
  it('applies an active subscription, acknowledges it and records the order', async () => {
    const h = harness();
    h.play.subscriptions.set('tok', playSubscription({ acknowledged: false }));

    const result = await h.service.purchase(USER, googleBuy('premium_monthly', 'tok'), 'US', NOW);

    expect(result).toMatchObject({ outcome: 'applied', subscription: { status: 'active' } });
    expect(h.play.acknowledged).toEqual(['sub:premium_monthly:tok']);
    expect(h.ledger.rows[0]).toMatchObject({
      providerRef: 'GPA.1',
      amount: 999,
      currency: 'GBP',
      region: 'GB',
    });
  });

  it('never fails the request when the acknowledgement does', async () => {
    const h = harness();
    h.play.failAcks = true;
    h.play.subscriptions.set('tok', playSubscription({ acknowledged: false }));

    await expect(
      h.service.purchase(USER, googleBuy('premium_monthly', 'tok'), undefined, NOW),
    ).resolves.toMatchObject({ outcome: 'applied' });
  });

  it('records a free trial at zero in the recurring currency, and no charge without an order', async () => {
    const h = harness();
    const [line] = playSubscription().lineItems;
    h.play.subscriptions.set(
      'trial',
      playSubscription({ lineItems: [{ ...line!, freeTrial: true, latestOrderId: 'GPA.T' }] }),
    );
    h.play.subscriptions.set(
      'noorder',
      playSubscription({ regionCode: null, lineItems: [{ ...line!, latestOrderId: null }] }),
    );

    const trial = await h.service.purchase(USER, googleBuy('premium_monthly', 'trial'), 'US', NOW);
    await h.service.purchase(USER, googleBuy('premium_monthly', 'noorder'), 'US', NOW);

    expect(trial.subscription?.status).toBe('trialing');
    expect(h.ledger.rows).toHaveLength(1);
    expect(h.ledger.rows[0]).toMatchObject({ providerRef: 'GPA.T', amount: 0 });
    expect(h.subscriptionRows.key('google', 'noorder')?.region).toBe('US');
  });

  it('takes the catalogue’s currency, then the default, when Play names no price', async () => {
    const h = harness();
    const [line] = playSubscription().lineItems;
    h.play.subscriptions.set(
      'noprice',
      playSubscription({ lineItems: [{ ...line!, recurringPrice: null, latestOrderId: null }] }),
    );
    await h.service.purchase(USER, googleBuy('premium_monthly', 'noprice'), undefined, NOW);
    expect(h.subscriptionRows.key('google', 'noprice')?.currency).toBe('GBP');

    const bare = harness();
    bare.pricing.set({ planId: PLAN, countryEligibility: ['JP'] });
    bare.play.subscriptions.set(
      'noprice',
      playSubscription({ lineItems: [{ ...line!, recurringPrice: null, latestOrderId: 'o' }] }),
    );
    await bare.service.purchase(USER, googleBuy('premium_monthly', 'noprice'), undefined, NOW);
    expect(bare.subscriptionRows.key('google', 'noprice')?.currency).toBe('USD');
    expect(bare.ledger.rows[0]).toMatchObject({ amount: 0, currency: 'USD' });
  });

  it('answers a token Play does not know, or a product the token is not for, as not_found', async () => {
    const h = harness();
    h.play.subscriptions.set('tok', playSubscription());

    expect(await refusal(h.service.purchase(USER, googleBuy('premium_monthly', 'nope')))).toBe(
      'not_found',
    );
    expect(await refusal(h.service.purchase(USER, googleBuy('other_plan', 'tok')))).toBe(
      'not_found',
    );
  });

  it('grants and records nothing while Play says the purchase is pending', async () => {
    const h = harness();
    h.play.subscriptions.set('tok', playSubscription({ state: 'SUBSCRIPTION_STATE_PENDING' }));

    const result = await h.service.purchase(USER, googleBuy('premium_monthly', 'tok'));

    expect(result).toMatchObject({ outcome: 'pending', finish: false, subscription: null });
    expect(h.subscriptionRows.rows.size).toBe(0);
  });

  it('refuses a licence tester’s purchase where sandbox is not accepted', async () => {
    const h = harness();
    h.config.set('billing.store_sandbox_accepted', false);
    h.play.subscriptions.set('tok', playSubscription({ testPurchase: true }));

    expect(await refusal(h.service.purchase(USER, googleBuy('premium_monthly', 'tok')))).toBe(
      'sandbox_refused',
    );
  });

  it('records a sandbox purchase at zero', async () => {
    const h = harness();
    h.play.subscriptions.set('tok', playSubscription({ testPurchase: true }));

    const result = await h.service.purchase(USER, googleBuy('premium_monthly', 'tok'), 'GB', NOW);

    expect(result.environment).toBe('sandbox');
    expect(h.ledger.rows[0]).toMatchObject({
      amount: 0,
      metadata: expect.objectContaining({ environment: 'sandbox' }),
    });
  });

  it('ends the superseded row of the same account after an upgrade', async () => {
    const h = harness();
    const old = h.subscriptionRows.seed({ store: 'google', storeOriginalId: 'old-tok' });
    h.play.subscriptions.set('tok', playSubscription({ linkedPurchaseToken: 'old-tok' }));

    await h.service.purchase(USER, googleBuy('premium_monthly', 'tok'), undefined, NOW);

    expect(h.subscriptionRows.rows.get(old.id)).toMatchObject({
      status: 'expired',
      autoRenew: false,
    });
    expect(h.projected).toContain(old.id);
  });

  it('leaves a linked row of another account, or one already ended, alone', async () => {
    const h = harness();
    const theirs = h.subscriptionRows.seed({
      store: 'google',
      storeOriginalId: 'theirs',
      userId: OTHER,
    });
    const ended = h.subscriptionRows.seed({
      store: 'google',
      storeOriginalId: 'ended',
      status: 'cancelled',
    });
    h.play.subscriptions.set('t1', playSubscription({ linkedPurchaseToken: 'theirs' }));
    h.play.subscriptions.set('t2', playSubscription({ linkedPurchaseToken: 'ended' }));
    h.play.subscriptions.set('t3', playSubscription({ linkedPurchaseToken: 'missing' }));

    for (const token of ['t1', 't2', 't3']) {
      // oxlint-disable-next-line no-await-in-loop -- one after another, as the store delivers them
      await h.service.purchase(USER, googleBuy('premium_monthly', token), undefined, NOW);
    }

    expect(h.subscriptionRows.rows.get(theirs.id)?.status).toBe('active');
    expect(h.subscriptionRows.rows.get(ended.id)?.status).toBe('cancelled');
    expect(h.projected).not.toContain(theirs.id);
    expect(h.projected).not.toContain(ended.id);
  });
});

describe('Google Play: a consumable pack', () => {
  it('credits it and consumes it so the buyer can buy it again', async () => {
    const h = harness();
    h.catalog.packs.set('p', sku());
    h.play.products.set('tok', playProduct());

    const result = await h.service.purchase(USER, googleBuy('coins_100', 'tok'), undefined, NOW);

    expect(result).toMatchObject({ kind: 'consumable', outcome: 'applied' });
    expect(h.play.consumed).toEqual(['coins_100:tok']);
    expect(h.ledger.rows[0]).toMatchObject({ providerRef: 'GPA.9', amount: 499 });
  });

  it('keys an order-less purchase on the token’s hash and does not consume one already consumed', async () => {
    const h = harness();
    h.catalog.packs.set('p', sku());
    h.play.products.set(
      'tok',
      playProduct({ orderId: null, consumptionState: 1, regionCode: null }),
    );

    await h.service.purchase(USER, googleBuy('coins_100', 'tok'), 'FR', NOW);

    expect(h.ledger.rows[0]?.providerRef).toMatch(/^token:[0-9a-f]{64}$/u);
    expect(h.ledger.rows[0]).toMatchObject({ region: 'FR' });
    expect(h.play.consumed).toEqual([]);
  });

  it('logs rather than fails when consuming does', async () => {
    const h = harness();
    h.catalog.packs.set('p', sku());
    h.play.failAcks = true;
    h.play.products.set('tok', playProduct());

    await expect(
      h.service.purchase(USER, googleBuy('coins_100', 'tok'), undefined, NOW),
    ).resolves.toMatchObject({ outcome: 'applied' });
  });

  it('answers a pending, an unknown and a cancelled purchase', async () => {
    const h = harness();
    h.catalog.packs.set('p', sku());
    h.play.products.set('pending', playProduct({ purchaseState: 2 }));
    h.play.products.set('cancelled', playProduct({ purchaseState: 1 }));

    expect(await h.service.purchase(USER, googleBuy('coins_100', 'pending'))).toMatchObject({
      outcome: 'pending',
      kind: 'consumable',
    });
    expect(await refusal(h.service.purchase(USER, googleBuy('coins_100', 'gone')))).toBe(
      'not_found',
    );
    expect(
      await h.service.purchase(USER, googleBuy('coins_100', 'cancelled'), undefined, NOW),
    ).toMatchObject({ outcome: 'revoked' });
    expect(h.play.consumed).toEqual([]);
  });

  it('refuses a licence tester’s pack where sandbox is not accepted', async () => {
    const h = harness();
    h.catalog.packs.set('p', sku());
    h.config.set('billing.store_sandbox_accepted', false);
    h.play.products.set('tok', playProduct({ testPurchase: true }));

    expect(await refusal(h.service.purchase(USER, googleBuy('coins_100', 'tok')))).toBe(
      'sandbox_refused',
    );
  });
});

describe('Google Play: a lifetime plan', () => {
  it('records it, acknowledges it and never consumes it', async () => {
    const h = harness();
    h.play.products.set('tok', playProduct({ productId: 'lifetime_1', orderId: 'GPA.L' }));

    const result = await h.service.purchase(USER, googleBuy('lifetime_1', 'tok'), undefined, NOW);

    expect(result).toMatchObject({ outcome: 'applied', subscription: { planId: LIFETIME } });
    expect(h.play.acknowledged).toEqual(['product:lifetime_1:tok']);
    expect(h.play.consumed).toEqual([]);
    expect(h.ledger.rows[0]).toMatchObject({ providerRef: 'GPA.L', amount: 9_999 });
  });

  it('keys an order-less lifetime on the token and skips a purchase already acknowledged', async () => {
    const h = harness();
    h.play.products.set(
      'tok',
      playProduct({
        productId: 'lifetime_1',
        orderId: null,
        acknowledged: true,
        regionCode: null,
        purchasedAt: null,
      }),
    );

    await h.service.purchase(USER, googleBuy('lifetime_1', 'tok'), undefined, NOW);

    expect(h.ledger.rows[0]?.providerRef).toMatch(/^token:/u);
    expect(h.play.acknowledged).toEqual([]);
  });

  it('logs rather than fails when the acknowledgement does', async () => {
    const h = harness();
    h.play.failAcks = true;
    h.play.products.set('tok', playProduct({ productId: 'lifetime_1' }));

    await expect(
      h.service.purchase(USER, googleBuy('lifetime_1', 'tok'), undefined, NOW),
    ).resolves.toMatchObject({ outcome: 'applied' });
  });

  it('answers pending, not found, sandbox refused and revoked', async () => {
    const h = harness();
    h.play.products.set('pending', playProduct({ productId: 'lifetime_1', purchaseState: 2 }));
    h.play.products.set('cancel', playProduct({ productId: 'lifetime_1', purchaseState: 1 }));
    h.play.products.set('test', playProduct({ productId: 'lifetime_1', testPurchase: true }));

    expect(await h.service.purchase(USER, googleBuy('lifetime_1', 'pending'))).toMatchObject({
      outcome: 'pending',
      kind: 'subscription',
    });
    expect(await refusal(h.service.purchase(USER, googleBuy('lifetime_1', 'none')))).toBe(
      'not_found',
    );
    expect(await h.service.purchase(USER, googleBuy('lifetime_1', 'cancel'))).toMatchObject({
      outcome: 'revoked',
    });
    expect(h.play.acknowledged).toEqual([]);

    h.config.set('billing.store_sandbox_accepted', false);
    expect(await refusal(h.service.purchase(USER, googleBuy('lifetime_1', 'test')))).toBe(
      'sandbox_refused',
    );
  });
});

const rtdn = (body: Record<string, unknown>) => ({ packageName: PACKAGE, ...body });

describe('Play RTDN', () => {
  it('refuses when Play billing is not configured, and ignores another package', async () => {
    const h = harness();
    expect(await h.service.googleNotification({ packageName: 'com.other' })).toBe('ignored');

    h.play.name = null;
    await expect(h.service.googleNotification(rtdn({}))).rejects.toMatchObject({
      code: 'store_unavailable',
    });
  });

  it('ignores a test notification and a subscription nobody has presented', async () => {
    const h = harness();
    h.play.subscriptions.set('tok', playSubscription());

    expect(await h.service.googleNotification(rtdn({ testNotification: {} }))).toBe('ignored');
    expect(
      await h.service.googleNotification(
        rtdn({ subscriptionNotification: { purchaseToken: 'tok' } }),
        NOW,
      ),
    ).toBe('ignored');
  });

  it('re-reads a subscription an account owns and applies it', async () => {
    const h = harness();
    h.accounts.owners.set('acct', USER);
    h.play.subscriptions.set('tok', playSubscription({ obfuscatedAccountId: 'acct' }));

    expect(
      await h.service.googleNotification(
        rtdn({ subscriptionNotification: { purchaseToken: 'tok' } }),
        NOW,
      ),
    ).toBe('processed');
    expect(h.subscriptionRows.key('google', 'tok')?.userId).toBe(USER);
  });

  it('routes a one-time product to the pack or the lifetime plan it is', async () => {
    const h = harness();
    h.accounts.owners.set('acct', USER);
    h.catalog.packs.set('p', sku());
    h.play.products.set('pack', playProduct({ obfuscatedAccountId: 'acct' }));
    h.play.products.set(
      'life',
      playProduct({ productId: 'lifetime_1', orderId: 'GPA.L', obfuscatedAccountId: 'acct' }),
    );

    expect(
      await h.service.googleNotification(
        rtdn({ oneTimeProductNotification: { purchaseToken: 'pack', sku: 'coins_100' } }),
        NOW,
      ),
    ).toBe('processed');
    expect(
      await h.service.googleNotification(
        rtdn({ oneTimeProductNotification: { purchaseToken: 'life', sku: 'lifetime_1' } }),
        NOW,
      ),
    ).toBe('processed');
    expect(h.fulfilled).toHaveLength(1);
    expect(h.subscriptionRows.key('google', 'life')?.planId).toBe(LIFETIME);
  });

  it('ignores a voided purchase JEIGER never recorded, and refunds one it did', async () => {
    const h = harness();
    h.catalog.packs.set('p', sku());
    h.play.products.set('tok', playProduct());
    await h.service.purchase(USER, googleBuy('coins_100', 'tok'), undefined, NOW);

    expect(
      await h.service.googleNotification(
        rtdn({ voidedPurchaseNotification: { orderId: 'unknown', purchaseToken: 'x' } }),
      ),
    ).toBe('ignored');
    expect(
      await h.service.googleNotification(
        rtdn({ voidedPurchaseNotification: { orderId: 'GPA.9', productType: 2 } }),
      ),
    ).toBe('processed');
    expect(h.revokedPacks).toEqual(['txn-1']);
  });

  it('re-reads a voided subscription, swallowing "nobody yet" and store refusals', async () => {
    const h = harness();
    h.accounts.owners.set('acct', USER);
    h.play.subscriptions.set('tok', playSubscription({ obfuscatedAccountId: 'acct' }));
    await h.service.purchase(USER, googleBuy('premium_monthly', 'tok'), undefined, NOW);
    h.play.subscriptions.set(
      'tok',
      playSubscription({ obfuscatedAccountId: 'acct', state: 'SUBSCRIPTION_STATE_EXPIRED' }),
    );

    expect(
      await h.service.googleNotification(
        rtdn({
          voidedPurchaseNotification: { orderId: 'GPA.1', purchaseToken: 'tok', productType: 1 },
        }),
        NOW,
      ),
    ).toBe('processed');
    expect(h.subscriptionRows.key('google', 'tok')?.status).toBe('expired');

    // A token Play has forgotten is `not_found`, and nobody owns this one.
    h.play.subscriptions.set('orphan', playSubscription());
    for (const token of ['forgotten', 'orphan']) {
      // oxlint-disable-next-line no-await-in-loop -- one delivery after another
      await expect(
        h.service.googleNotification(
          rtdn({
            voidedPurchaseNotification: { orderId: 'GPA.1', purchaseToken: token, productType: 1 },
          }),
          NOW,
        ),
      ).resolves.toBe('processed');
    }
  });

  it('lets a failure that is neither through', async () => {
    const h = harness();
    h.catalog.packs.set('p', sku());
    h.play.products.set('tok', playProduct());
    await h.service.purchase(USER, googleBuy('coins_100', 'tok'), undefined, NOW);
    h.play.getSubscription = async () => {
      throw new Error('play down');
    };

    await expect(
      h.service.googleNotification(
        rtdn({
          voidedPurchaseNotification: { orderId: 'GPA.9', purchaseToken: 'tok', productType: 1 },
        }),
      ),
    ).rejects.toThrow('play down');
    await expect(
      h.service.googleNotification(rtdn({ subscriptionNotification: { purchaseToken: 'x' } })),
    ).rejects.toThrow('play down');
  });
});

describe('recording a charge', () => {
  it('refuses a charge already recorded against another account', async () => {
    const h = harness();
    h.catalog.packs.set('p', sku());
    h.apple.add('pack', { type: 'Consumable', productId: 'coins_100', transactionId: 'c-1' });
    await h.service.purchase(USER, appleBuy('pack'), undefined, NOW);
    h.accounts.owners.set('tok-other', OTHER);
    h.apple.add('pack2', {
      type: 'Consumable',
      productId: 'coins_100',
      transactionId: 'c-1',
      appAccountToken: 'tok-other',
    });

    expect(await refusal(h.service.purchase(OTHER, appleBuy('pack2')))).toBe('owned_elsewhere');
  });

  it('reads back the racing writer’s row when the unique index refuses the insert', async () => {
    const h = harness();
    h.catalog.packs.set('p', sku());
    h.apple.add('pack', { type: 'Consumable', productId: 'coins_100', transactionId: 'race' });
    h.ledger.failNext = { driverError: { code: '23505' } };
    h.ledger.racer = {
      id: 'txn-racer',
      type: 'consumable',
      payerId: USER,
      provider: 'apple',
      providerRef: 'race',
      amount: 499,
      refundedAmount: 0,
    } as never;

    await h.service.purchase(USER, appleBuy('pack'), undefined, NOW);

    expect(h.fulfilled).toEqual(['txn-racer']);
  });

  it('rethrows a unique violation with no row behind it, and any other failure', async () => {
    const h = harness();
    h.catalog.packs.set('p', sku());
    h.apple.add('pack', { type: 'Consumable', productId: 'coins_100', transactionId: 'z' });

    h.ledger.failNext = { code: '23505' };
    await expect(h.service.purchase(USER, appleBuy('pack'))).rejects.toMatchObject({
      code: '23505',
    });
    h.ledger.failNext = new Error('db down');
    await expect(h.service.purchase(USER, appleBuy('pack'))).rejects.toThrow('db down');
  });

  it('falls back to the region’s default currency when neither side names a price', async () => {
    const h = harness();
    h.catalog.packs.set('p', sku({ prices: [] }));
    h.apple.add('pack', { type: 'Consumable', productId: 'coins_100', transactionId: 'q' });

    await h.service.purchase(USER, appleBuy('pack'), 'JP', NOW);

    expect(h.ledger.rows[0]).toMatchObject({ amount: 0, currency: 'USD', region: 'JP' });
  });
});

describe('refunding a charge', () => {
  it('writes the refund once, tolerating a raced refund row, and never refunds a zero charge', async () => {
    const h = harness();
    h.catalog.packs.set('p', sku());
    h.apple.add('pack', { type: 'Consumable', productId: 'coins_100', transactionId: 'rf' });
    await h.service.purchase(USER, appleBuy('pack'), undefined, NOW);
    h.apple.add('rev', {
      type: 'Consumable',
      productId: 'coins_100',
      transactionId: 'rf',
      revocationDate: 1,
    });

    h.ledger.failReversal = { code: '23505' };
    await h.service.purchase(USER, appleBuy('rev'), undefined, NOW);
    h.ledger.failReversal = new Error('db down');
    await expect(h.service.purchase(USER, appleBuy('rev'), undefined, NOW)).rejects.toThrow(
      'db down',
    );
    await h.service.purchase(USER, appleBuy('rev'), undefined, NOW);
    await h.service.purchase(USER, appleBuy('rev'), undefined, NOW);
    expect(h.ledger.reversals).toHaveLength(1);

    const zero = harness();
    zero.catalog.packs.set('p', sku());
    zero.apple.add(
      'sb',
      { type: 'Consumable', productId: 'coins_100', transactionId: 's' },
      'sandbox',
    );
    await zero.service.purchase(USER, appleBuy('sb'), undefined, NOW);
    zero.apple.add(
      'sbrev',
      { type: 'Consumable', productId: 'coins_100', transactionId: 's', revocationDate: 1 },
      'sandbox',
    );
    await zero.service.purchase(USER, appleBuy('sbrev'), undefined, NOW);
    expect(zero.ledger.reversals).toHaveLength(0);
    expect(zero.revokedPacks).toEqual(['txn-1']);
  });
});

describe('storefrontRegion', () => {
  it('turns Apple’s alpha-3 storefront into alpha-2, and anything else into null', () => {
    expect(storefrontRegion(' gbr ')).toBe('GB');
    expect(storefrontRegion('ZZZ')).toBeNull();
    expect(storefrontRegion(null)).toBeNull();
    expect(storefrontRegion(undefined)).toBeNull();
  });
});
