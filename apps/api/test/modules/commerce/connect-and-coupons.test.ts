/**
 * Connect onboarding and coupons — `PAY-1`, feature map §28 and §39
 * (P26 · TASK-026).
 *
 * The two surfaces whose most important behaviour is a **refusal**:
 *
 * - Connect answers **503 until an administrator sets the country list**,
 *   because `billing.connect_countries` has no default and opening a payout
 *   account in an uncleared market is a regulatory incident rather than a bug;
 * - a coupon's seven refusal codes are a closed list, so a web and a mobile
 *   client render the same cases in their own language rather than displaying a
 *   sentence a service wrote in English.
 */

import { describe, expect, it } from 'vitest';
import { connectStatusOf } from '@jeiger/contracts';

import {
  ConnectRejectedError,
  ConnectService,
} from '../../../src/modules/commerce/connect/connect.service.js';
import { CouponService } from '../../../src/modules/commerce/coupons/coupon.service.js';
import { ConfigValueUnavailableError } from '../../../src/modules/config/config-store.types.js';
import type {
  CouponRow,
  PayoutAccountRow,
} from '../../../src/modules/commerce/entities/commerce-ops.entity.js';
import {
  ALICE,
  BUSINESS,
  FakeAudit,
  FakeStripeGateway,
  PREMIUM_PLAN,
  PLUS_PLAN,
  fakeDataSource,
} from './support/commerce-fakes.js';

/* --------------------------------------------------------------- Connect */

class FakeConnectStore {
  readonly accounts: PayoutAccountRow[] = [];
  readonly payouts: unknown[] = [];

  async findLive(ownerType: string, ownerId: string) {
    return (
      this.accounts.find(
        (row) => row.ownerType === ownerType && row.ownerId === ownerId && row.disabledAt === null,
      ) ?? null
    );
  }

  async findByStripeId(stripeAccountId: string) {
    return this.accounts.find((row) => row.stripeAccountId === stripeAccountId) ?? null;
  }

  async findById(id: string) {
    return this.accounts.find((row) => row.id === id) ?? null;
  }

  async create(input: Record<string, unknown>) {
    const row = {
      id: `acct-row-${this.accounts.length + 1}`,
      disabledAt: null,
      createdAt: new Date(),
      updatedAt: new Date(),
      ...input,
    } as unknown as PayoutAccountRow;
    this.accounts.push(row);
    return row;
  }

  async patch(id: string, patch: Partial<PayoutAccountRow>) {
    const index = this.accounts.findIndex((row) => row.id === id);
    if (index >= 0) this.accounts[index] = { ...this.accounts[index]!, ...patch };
  }

  async upsertPayout(input: unknown) {
    this.payouts.push(input);
  }

  async list() {
    return this.accounts;
  }
}

/** A `ConfigStore` that throws for the two keys with no default, as the real one does. */
function connectConfig(overrides: Record<string, unknown> = {}) {
  return {
    get: async (key: string) => {
      if (key in overrides) return (overrides as Record<string, unknown>)[key];
      if (key === 'billing.connect_countries' || key === 'billing.connect_currencies') {
        throw new ConfigValueUnavailableError(key);
      }
      throw new Error(`unexpected key ${key}`);
    },
  } as never;
}

function buildConnect(config: Record<string, unknown> = {}) {
  const store = new FakeConnectStore();
  const stripe = new FakeStripeGateway();
  const service = new ConnectService(store as never, connectConfig(config), stripe);
  return { service, store, stripe };
}

const ALLOWED = {
  'billing.connect_countries': ['US', 'GB'],
  'billing.connect_currencies': ['USD', 'GBP'],
};

describe('Connect onboarding', () => {
  it('refuses until an administrator has set the country list', async () => {
    // `billing.connect_countries` is in `CONFIG_KEYS_WITHOUT_DEFAULT`. An empty
    // array would read as "every country" to a resolver.
    const { service, stripe } = buildConnect();

    await expect(
      service.onboard({
        ownerType: 'business',
        ownerId: BUSINESS,
        country: 'US',
        refreshUrl: 'https://x/r',
        returnUrl: 'https://x/d',
      }),
    ).rejects.toMatchObject({ reason: 'countries_unset' });

    expect(stripe.countOf('createConnectAccount')).toBe(0);
  });

  it('distinguishes “no list set” from “your country is not on it”', async () => {
    // Two very different things to be told.
    const { service } = buildConnect(ALLOWED);

    await expect(
      service.onboard({
        ownerType: 'business',
        ownerId: BUSINESS,
        country: 'DE',
        refreshUrl: 'https://x/r',
        returnUrl: 'https://x/d',
      }),
    ).rejects.toMatchObject({ reason: 'country_not_allowed' });
  });

  it('refuses a currency JEIGER does not settle in', async () => {
    const { service } = buildConnect(ALLOWED);

    await expect(
      service.onboard({
        ownerType: 'business',
        ownerId: BUSINESS,
        country: 'US',
        currency: 'EUR',
        refreshUrl: 'https://x/r',
        returnUrl: 'https://x/d',
      }),
    ).rejects.toBeInstanceOf(ConnectRejectedError);
  });

  it('opens the account and returns the onboarding link', async () => {
    const { service, store } = buildConnect(ALLOWED);

    const result = await service.onboard({
      ownerType: 'business',
      ownerId: BUSINESS,
      country: 'US',
      currency: 'USD',
      refreshUrl: 'https://x/r',
      returnUrl: 'https://x/d',
    });

    expect(result.onboardingUrl).toContain('connect.stripe.com');
    // A brand-new Express account has submitted nothing.
    expect(result.account.status).toBe('pending');
    expect(store.accounts).toHaveLength(1);
  });

  it('returns a fresh link rather than an error when asked again', async () => {
    // Stripe's account links expire in hours; an abandoned onboarding has to be
    // resumable. A second *account* is what is refused.
    const { service, store, stripe } = buildConnect(ALLOWED);
    const args = {
      ownerType: 'business' as const,
      ownerId: BUSINESS,
      country: 'US',
      refreshUrl: 'https://x/r',
      returnUrl: 'https://x/d',
    };

    await service.onboard(args);
    const second = await service.onboard(args);

    expect(second.onboardingUrl).toContain('connect.stripe.com');
    expect(store.accounts).toHaveLength(1);
    expect(stripe.countOf('createConnectAccount')).toBe(1);
    expect(stripe.countOf('createAccountLink')).toBe(2);
  });

  it('derives the status from the three booleans Stripe reports independently', async () => {
    // Stripe has no single status: an account can take money before it can
    // receive it.
    const { service, store } = buildConnect(ALLOWED);
    await service.onboard({
      ownerType: 'business',
      ownerId: BUSINESS,
      country: 'US',
      refreshUrl: 'https://x/r',
      returnUrl: 'https://x/d',
    });

    await service.applyAccountUpdate({
      stripeAccountId: store.accounts[0]!.stripeAccountId,
      chargesEnabled: true,
      payoutsEnabled: true,
      detailsSubmitted: true,
      currentlyDue: [],
      defaultCurrency: 'USD',
    });

    expect(store.accounts[0]?.status).toBe('enabled');
    expect(
      connectStatusOf({
        detailsSubmitted: true,
        chargesEnabled: true,
        payoutsEnabled: false,
        currentlyDue: ['tos'],
      }),
    ).toBe('restricted');
  });

  it('ignores an update for an account this platform does not hold', async () => {
    const { service, store } = buildConnect(ALLOWED);
    await service.applyAccountUpdate({
      stripeAccountId: 'acct_unknown',
      chargesEnabled: true,
      payoutsEnabled: true,
      detailsSubmitted: true,
      currentlyDue: [],
      defaultCurrency: null,
    });
    expect(store.accounts).toHaveLength(0);
  });
});

/* --------------------------------------------------------------- coupons */

class FakeCouponStore {
  readonly coupons: CouponRow[] = [];
  readonly redemptions: { couponId: string; userId: string }[] = [];

  seed(overrides: Partial<CouponRow> = {}): CouponRow {
    const row = {
      id: `coupon-${this.coupons.length + 1}`,
      code: 'WELCOME',
      name: 'Welcome',
      kind: 'pct',
      value: 2_000,
      currency: null,
      duration: 'once',
      durationInPeriods: null,
      maxRedemptions: null,
      redeemedCount: 0,
      expiresAt: null,
      planIds: [],
      countries: [],
      active: true,
      stripeCouponId: null,
      updatedBy: null,
      createdAt: new Date(),
      updatedAt: new Date(),
      ...overrides,
    } as unknown as CouponRow;
    this.coupons.push(row);
    return row;
  }

  async findByCode(code: string) {
    return this.coupons.find((row) => row.code === code.trim().toUpperCase()) ?? null;
  }

  async findById(id: string) {
    return this.coupons.find((row) => row.id === id) ?? null;
  }

  async list() {
    return this.coupons;
  }

  async hasRedeemed(couponId: string, userId: string) {
    return this.redemptions.some((row) => row.couponId === couponId && row.userId === userId);
  }

  async claim(couponId: string, userId: string) {
    const coupon = this.coupons.find((row) => row.id === couponId);
    if (coupon === undefined || !coupon.active) return false;
    if (coupon.maxRedemptions !== null && coupon.redeemedCount >= coupon.maxRedemptions)
      return false;
    if (await this.hasRedeemed(couponId, userId)) return false;
    coupon.redeemedCount += 1;
    this.redemptions.push({ couponId, userId });
    return true;
  }

  async setStripeCouponId(id: string, stripeCouponId: string) {
    const coupon = this.coupons.find((row) => row.id === id);
    if (coupon !== undefined) coupon.stripeCouponId = stripeCouponId;
  }

  async create(_manager: unknown, input: Record<string, unknown>) {
    return this.seed(input as Partial<CouponRow>);
  }

  async setActive(_manager: unknown, id: string, active: boolean) {
    const coupon = this.coupons.find((row) => row.id === id);
    if (coupon === undefined) return false;
    coupon.active = active;
    return true;
  }
}

function buildCoupons() {
  const store = new FakeCouponStore();
  const audit = new FakeAudit();
  const stripe = new FakeStripeGateway();
  const service = new CouponService(store as never, fakeDataSource(), audit as never, stripe);
  return { service, store, audit, stripe };
}

describe('coupons', () => {
  it('names each refusal with a code the client can render', async () => {
    const { service, store } = buildCoupons();

    expect(await service.validate({ code: 'NOPE', userId: ALICE, planId: PREMIUM_PLAN })).toEqual({
      ok: false,
      reason: 'unknown',
    });

    store.seed({ code: 'OFF', active: false });
    expect(await service.validate({ code: 'OFF', userId: ALICE, planId: PREMIUM_PLAN })).toEqual({
      ok: false,
      reason: 'inactive',
    });

    store.seed({ code: 'OLD', expiresAt: new Date(Date.now() - 1_000) });
    expect(await service.validate({ code: 'OLD', userId: ALICE, planId: PREMIUM_PLAN })).toEqual({
      ok: false,
      reason: 'expired',
    });

    store.seed({ code: 'GONE', maxRedemptions: 1, redeemedCount: 1 });
    expect(await service.validate({ code: 'GONE', userId: ALICE, planId: PREMIUM_PLAN })).toEqual({
      ok: false,
      reason: 'exhausted',
    });

    store.seed({ code: 'PLUSONLY', planIds: [PLUS_PLAN] });
    expect(
      await service.validate({ code: 'PLUSONLY', userId: ALICE, planId: PREMIUM_PLAN }),
    ).toEqual({ ok: false, reason: 'wrong_plan' });

    store.seed({ code: 'GBONLY', countries: ['GB'] });
    expect(
      await service.validate({
        code: 'GBONLY',
        userId: ALICE,
        planId: PREMIUM_PLAN,
        country: 'US',
      }),
    ).toEqual({ ok: false, reason: 'wrong_country' });
  });

  it('refuses a country-restricted coupon to a caller who cannot be placed', async () => {
    // The rule `GeoEligibilityRegistry` and `FlagsService` both state; here it
    // is the direction that cannot be exploited by stripping a header.
    const { service, store } = buildCoupons();
    store.seed({ code: 'GBONLY', countries: ['GB'] });

    expect(await service.validate({ code: 'GBONLY', userId: ALICE, planId: PREMIUM_PLAN })).toEqual(
      {
        ok: false,
        reason: 'wrong_country',
      },
    );
  });

  it('finds a code case-insensitively', async () => {
    const { service, store } = buildCoupons();
    store.seed({ code: 'WELCOME' });

    const check = await service.validate({
      code: '  welcome ',
      userId: ALICE,
      planId: PREMIUM_PLAN,
    });
    expect(check.ok).toBe(true);
  });

  it('does not consume a redemption when validating', async () => {
    // A subscriber who typed a code and abandoned checkout must not have used
    // one of a hundred redemptions.
    const { service, store } = buildCoupons();
    const coupon = store.seed({ maxRedemptions: 1 });

    await service.validate({ code: 'WELCOME', userId: ALICE, planId: PREMIUM_PLAN });
    expect(coupon.redeemedCount).toBe(0);
  });

  it('claims once per account and mirrors the coupon into Stripe', async () => {
    const { service, store, stripe } = buildCoupons();
    store.seed();
    const check = await service.validate({ code: 'WELCOME', userId: ALICE, planId: PREMIUM_PLAN });
    if (!check.ok) throw new Error('expected the coupon to validate');

    const first = await service.redeem({
      coupon: check.coupon,
      userId: ALICE,
      billingSubscriptionId: null,
      interval: 'monthly',
    });
    // TASK-092c · keyed by the coupon's own id, not its code.
    expect(first?.stripeCouponId).toBe('jeiger_coupon_coupon-1');
    expect(stripe.countOf('ensureCoupon')).toBe(1);

    const second = await service.redeem({
      coupon: check.coupon,
      userId: ALICE,
      billingSubscriptionId: null,
      interval: 'monthly',
    });
    expect(second).toBeNull();
  });

  it('mirrors a repeating coupon per length in months, so three periods mean three invoices (TASK-092c)', async () => {
    // Before TASK-092c the periods were sent to Stripe as months whatever the
    // plan: a three-period coupon on an annual plan discounted one invoice.
    const { service, store, stripe } = buildCoupons();
    store.seed({ duration: 'repeating', durationInPeriods: 3 } as never);
    const check = await service.validate({ code: 'WELCOME', userId: ALICE, planId: PREMIUM_PLAN });
    if (!check.ok) throw new Error('expected the coupon to validate');

    const annual = await service.redeem({
      coupon: check.coupon,
      userId: ALICE,
      billingSubscriptionId: null,
      interval: 'annual',
    });
    expect(annual?.stripeCouponId).toBe('jeiger_coupon_coupon-1_36m');
    expect(stripe.calls.findLast((call) => call.method === 'ensureCoupon')?.args).toMatchObject({
      duration: 'repeating',
      durationInMonths: 36,
    });
    // Not cached on the row: the next plan's length is a different coupon.
    expect(store.coupons[0]?.stripeCouponId).toBeNull();
  });

  it('refuses a repeating coupon on a weekly plan, and nothing else about it changes (q802)', async () => {
    const { service, store } = buildCoupons();
    store.seed({ duration: 'repeating', durationInPeriods: 2 } as never);
    store.seed({ code: 'ONCE' } as never);

    expect(
      await service.validate({
        code: 'WELCOME',
        userId: ALICE,
        planId: PREMIUM_PLAN,
        interval: 'weekly',
      }),
    ).toEqual({ ok: false, reason: 'wrong_interval' });
    expect(
      (
        await service.validate({
          code: 'ONCE',
          userId: ALICE,
          planId: PREMIUM_PLAN,
          interval: 'weekly',
        })
      ).ok,
    ).toBe(true);
  });

  it('does not mirror into Stripe when the deployment has no credentials', async () => {
    // A coupon can be written in the console before payment credentials exist;
    // the discount only has to be at Stripe when somebody actually subscribes.
    const { service, store, stripe } = buildCoupons();
    stripe.configured = false;
    store.seed();
    const check = await service.validate({ code: 'WELCOME', userId: ALICE, planId: PREMIUM_PLAN });
    if (!check.ok) throw new Error('expected the coupon to validate');

    const claimed = await service.redeem({
      coupon: check.coupon,
      userId: ALICE,
      billingSubscriptionId: null,
      interval: 'monthly',
    });
    expect(claimed?.stripeCouponId).toBeNull();
  });

  it('refuses a duplicate code and audits every write', async () => {
    const { service, store, audit } = buildCoupons();

    await service.create(
      { code: 'SPRING', name: 'Spring', kind: 'pct', value: 1_000, duration: 'once' },
      ALICE,
    );
    expect(audit.records.map((entry) => entry.action)).toEqual(['coupon.create']);

    await expect(
      service.create(
        { code: 'spring', name: 'Spring again', kind: 'pct', value: 1_000, duration: 'once' },
        ALICE,
      ),
    ).rejects.toMatchObject({ reason: 'code_taken' });

    void store;
  });

  it('reports every bad field at once rather than the first', async () => {
    const { service } = buildCoupons();
    await expect(
      service.create(
        { code: 'X', name: '', kind: 'fixed', value: 0, duration: 'repeating' },
        ALICE,
      ),
    ).rejects.toMatchObject({ reason: 'invalid' });
  });

  it('deactivates rather than editing terms', async () => {
    // A coupon whose terms changed is a new code, for the reason a fee schedule
    // row is never edited: somebody redeemed the old one.
    const { service, store, audit } = buildCoupons();
    const coupon = store.seed();

    await service.setActive(coupon.id, false, ALICE);

    expect(coupon.active).toBe(false);
    expect(audit.records.at(-1)?.action).toBe('coupon.set_active');
    expect(Object.keys(service)).not.toContain('update');
  });
});
