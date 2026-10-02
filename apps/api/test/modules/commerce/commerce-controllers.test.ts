/**
 * The commerce controllers' own work (P26 billing, P68 wallet, P77 coupons,
 * TASK-092g/h finance analytics): what each route passes through, the
 * validation a DTO cannot state, and the mapping of each module refusal to the
 * status a client can act on. The services behind them are recording fakes.
 */

import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import { FORECAST_HISTORY_MONTHS, FORECAST_HORIZON_MONTHS, utcMonthOf } from '@jeiger/contracts';

import { ValidationFailedException } from '../../../src/common/exceptions/validation-failed.exception.js';
import {
  MeBillingController,
  mapBillingError,
} from '../../../src/modules/commerce/billing/me-billing.controller.js';
import { BillingRejectedError } from '../../../src/modules/commerce/billing/billing.service.js';
import {
  AdminCouponsController,
  mapCouponError,
} from '../../../src/modules/commerce/coupons/admin-coupons.controller.js';
import { CouponRejectedError } from '../../../src/modules/commerce/coupons/coupon.service.js';
import { AdminFinanceController } from '../../../src/modules/commerce/finance/admin-finance.controller.js';
import {
  StripeCallError,
  StripeNotConfiguredError,
} from '../../../src/modules/commerce/stripe/stripe.gateway.js';
import { PurchaseRejectedError } from '../../../src/modules/commerce/wallet/consumable-purchase.service.js';
import {
  MeWalletController,
  mapPurchaseError,
} from '../../../src/modules/commerce/wallet/me-wallet.controller.js';
import type { Principal } from '../../../src/modules/identity/identity.types.js';
import { ADMIN, ALICE } from './support/commerce-fakes.js';

const principal = { id: ALICE, userType: 'consumer' } as Principal;
const admin = { id: ADMIN } as Principal;

/*
 * ---------------------------------------------------------------- /me/billing
 */

function meBilling(failure: unknown = null) {
  const calls: { method: string; args: unknown[] }[] = [];
  const answer =
    (method: string, value: unknown = { method }) =>
    async (...args: unknown[]) => {
      calls.push({ method, args });
      if (failure !== null && method !== 'profileFor' && method !== 'updateProfile') throw failure;
      return value;
    };
  const controller = new MeBillingController(
    {
      profileFor: answer('profileFor', { country: 'GB' }),
      updateProfile: answer('updateProfile'),
      createSetupIntent: answer('createSetupIntent', { clientSecret: 'seti_secret' }),
      listMethods: answer('listMethods', [{ id: 'm1' }]),
      sync: answer('sync', [{ id: 'm2' }]),
      setDefaultMethod: answer('setDefaultMethod'),
      removeMethod: answer('removeMethod'),
    } as never,
    {
      listFor: async () => [],
    } as never,
    { signedGetUrl: async () => 'https://signed' } as never,
  );
  return { controller, calls };
}

describe('/me/billing', () => {
  it('reads and updates the profile, resolving it for the request’s country first', async () => {
    const { controller, calls } = meBilling();

    expect(await controller.profile(principal, { geo: { country: 'GB' } })).toEqual({
      country: 'GB',
    });
    await controller.updateProfile(principal, { geo: { country: 'FR' } }, {
      country: 'FR',
    } as never);

    expect(calls.map((call) => ([call.method] as unknown[]).concat(call.args))).toEqual([
      ['profileFor', ALICE, 'GB'],
      ['profileFor', ALICE, 'FR'],
      ['updateProfile', ALICE, { country: 'FR' }],
      ['profileFor', ALICE],
    ]);
  });

  it('passes the payment-method routes through', async () => {
    const { controller, calls } = meBilling();

    expect(await controller.setupIntent(principal, {})).toEqual({ clientSecret: 'seti_secret' });
    expect(await controller.list(principal)).toEqual({ items: [{ id: 'm1' }] });
    expect(await controller.sync(principal)).toEqual({ items: [{ id: 'm2' }] });
    await controller.setDefault(principal, 'm1');
    await controller.remove(principal, 'm1');

    expect(calls.map((call) => call.method)).toEqual([
      'createSetupIntent',
      'listMethods',
      'sync',
      'setDefaultMethod',
      'removeMethod',
    ]);
  });

  it('maps a refusal on every route that can be refused', async () => {
    const { controller } = meBilling(new BillingRejectedError('unknown_method', 'not yours'));

    await expect(controller.setupIntent(principal, {})).rejects.toBeInstanceOf(NotFoundException);
    await expect(controller.sync(principal)).rejects.toBeInstanceOf(NotFoundException);
    await expect(controller.setDefault(principal, 'x')).rejects.toBeInstanceOf(NotFoundException);
    await expect(controller.remove(principal, 'x')).rejects.toBeInstanceOf(NotFoundException);
  });

  it('maps each billing refusal to its status, and nothing else', () => {
    expect(mapBillingError(new BillingRejectedError('payments_frozen', 'x'))).toBeInstanceOf(
      ForbiddenException,
    );
    expect(mapBillingError(new BillingRejectedError('not_configured', 'x'))).toBeInstanceOf(
      ServiceUnavailableException,
    );
    expect(mapBillingError(new BillingRejectedError('unknown_customer', 'x'))).toBeInstanceOf(
      BadRequestException,
    );
    const other = new Error('x');
    expect(mapBillingError(other)).toBe(other);
  });
});

/*
 * ---------------------------------------------------------------- /me/wallet
 */

function meWallet(failure: unknown = null) {
  const wallet = { view: vi.fn(async () => ({ kinds: [] })) };
  const catalog = { pricedFor: vi.fn(async () => [{ code: 'pack' }]) };
  const purchases = {
    purchase: vi.fn(async (_args: unknown) => {
      if (failure !== null) throw failure;
      return { transactionId: 't' };
    }),
  };
  return {
    controller: new MeWalletController(wallet as never, catalog as never, purchases as never),
    wallet,
    catalog,
    purchases,
  };
}

describe('/me/wallet', () => {
  it('shows the wallet with the request’s entitlement context and prices packs for its country', async () => {
    const { controller, wallet, catalog } = meWallet();
    const request = { user: principal, geo: { country: 'GB' } } as never;

    await controller.view(principal, request);
    expect(await controller.skus(request)).toEqual({ items: [{ code: 'pack' }] });

    expect(wallet.view).toHaveBeenCalledWith(ALICE, {
      userId: ALICE,
      audience: 'consumer',
      country: 'GB',
    });
    expect(catalog.pricedFor).toHaveBeenCalledWith('GB');
  });

  it('buys a pack with the namespaced idempotency key, with or without a method', async () => {
    const { controller, purchases } = meWallet();

    await controller.purchase(
      principal,
      { headers: { 'idempotency-key': 'abc' } } as never,
      { sku: 'pack', paymentMethodId: 'm1' } as never,
    );
    await controller.purchase(principal, {} as never, { sku: 'pack' } as never);

    expect(purchases.purchase.mock.calls.map((call) => call[0])).toEqual([
      {
        userId: ALICE,
        request: { sku: 'pack', paymentMethodId: 'm1' },
        region: undefined,
        idempotencyKey: 'consumable:abc',
      },
      {
        userId: ALICE,
        request: { sku: 'pack', paymentMethodId: null },
        region: undefined,
        idempotencyKey: undefined,
      },
    ]);
  });

  it('maps a purchase refusal', async () => {
    const { controller } = meWallet(new PurchaseRejectedError('not_sold_here', 'no'));
    await expect(
      controller.purchase(principal, {} as never, { sku: 'pack' } as never),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('maps each purchase failure to the status a buyer can act on', () => {
    expect(mapPurchaseError(new StripeNotConfiguredError())).toBeInstanceOf(
      ServiceUnavailableException,
    );
    const declined = mapPurchaseError(
      new StripeCallError(
        'paymentIntents.create',
        'declined',
        'card_declined',
        'insufficient_funds',
      ),
    ) as BadRequestException;
    expect(declined.getResponse()).toMatchObject({
      reason: 'card_declined',
      declineCode: 'insufficient_funds',
    });
    const bare = mapPurchaseError(
      new StripeCallError('paymentIntents.create', 'declined', 'card_declined'),
    ) as BadRequestException;
    expect(bare.getResponse()).not.toHaveProperty('declineCode');
    expect(
      mapPurchaseError(new StripeCallError('paymentIntents.create', 'down', 'provider')),
    ).toBeInstanceOf(ServiceUnavailableException);
    expect(mapPurchaseError(new BillingRejectedError('payments_frozen', 'x'))).toBeInstanceOf(
      ForbiddenException,
    );
  });
});

/*
 * ---------------------------------------------------------------- /admin/coupons
 */

function coupons(failure: unknown = null) {
  const service = {
    list: vi.fn(async () => [{ id: 'c1' }]),
    create: vi.fn(async () => {
      if (failure !== null) throw failure;
      return { id: 'c2' };
    }),
    setActive: vi.fn(async () => {
      if (failure !== null) throw failure;
    }),
  };
  return { controller: new AdminCouponsController(service as never), service };
}

describe('/admin/coupons', () => {
  it('lists, creates and switches a coupon on or off', async () => {
    const { controller, service } = coupons();

    expect(await controller.list()).toEqual({ items: [{ id: 'c1' }] });
    expect(await controller.create(admin, { code: 'SAVE' } as never)).toEqual({ id: 'c2' });
    await controller.setActive(admin, { id: 'c1' } as never, { active: false } as never);

    expect(service.create).toHaveBeenCalledWith({ code: 'SAVE' }, ADMIN);
    expect(service.setActive).toHaveBeenCalledWith('c1', false, ADMIN);
  });

  it('maps a taken code, an unknown coupon and an invalid one', async () => {
    await expect(
      coupons(new CouponRejectedError('code_taken', 'taken')).controller.create(admin, {} as never),
    ).rejects.toBeInstanceOf(ConflictException);
    await expect(
      coupons(new CouponRejectedError('not_found', 'gone')).controller.setActive(
        admin,
        { id: 'x' } as never,
        { active: true } as never,
      ),
    ).rejects.toBeInstanceOf(NotFoundException);

    const invalid = mapCouponError(
      new CouponRejectedError('invalid', 'bad', [{ path: 'value', message: 'too big' }]),
    ) as BadRequestException;
    expect(invalid.getResponse()).toMatchObject({
      reason: 'invalid',
      fieldErrors: [{ path: 'value', message: 'too big' }],
    });
    const other = new Error('db');
    expect(mapCouponError(other)).toBe(other);
  });
});

/*
 * ---------------------------------------------------------------- /admin/finance analytics
 */

function finance() {
  const analytics = {
    unitEconomics: vi.fn(async (_window: unknown) => ({ report: 'unit' })),
    cohorts: vi.fn(async (_range: unknown) => ({ report: 'cohorts' })),
    forecast: vi.fn(async (_args: unknown) => ({ report: 'forecast' })),
  };
  const read = { attribution: vi.fn(async () => ({ report: 'attribution' })) };
  const checkouts = { conversions: vi.fn(async () => ({ report: 'conversions' })) };
  const connect = { list: vi.fn(async () => []) };
  const controller = new AdminFinanceController(
    read as never,
    {} as never,
    connect as never,
    {} as never,
    {} as never,
    {} as never,
    checkouts as never,
    analytics as never,
    {
      fulfil: async () => false,
      reconcile: async () => 0,
      revokeAll: async () => 0,
      packForStoreProduct: async () => null,
    } as never,
  );
  return { controller, analytics, read, checkouts, connect };
}

const window = { from: '2026-08-01T00:00:00.000Z', to: '2026-09-01T00:00:00.000Z' };
const asDates = { from: new Date(window.from), to: new Date(window.to) };

describe('/admin/finance analytics', () => {
  it('passes the window as dates to attribution, conversions and unit economics', async () => {
    const { controller, read, checkouts, analytics } = finance();

    await controller.attribution(window as never);
    await controller.adFreeConversions(window as never);
    await controller.unitEconomics(window as never);

    expect(read.attribution).toHaveBeenCalledWith(asDates);
    expect(checkouts.conversions).toHaveBeenCalledWith(asDates);
    expect(analytics.unitEconomics).toHaveBeenCalledWith(asDates);
  });

  it('reads cohorts up to this month by default, and up to the month asked', async () => {
    const { controller, analytics } = finance();

    await controller.cohorts({ from: '2026-01', to: '2026-03' } as never);
    await controller.cohorts({ from: '2026-01', to: '2026-03', asOf: '2026-06' } as never);

    expect(analytics.cohorts.mock.calls.map((call) => call[0])).toEqual([
      { fromCohort: '2026-01', toCohort: '2026-03', asOf: utcMonthOf(new Date()) },
      { fromCohort: '2026-01', toCohort: '2026-03', asOf: '2026-06' },
    ]);
  });

  it('refuses a reversed range, one of too many cohorts, and an asOf before the last cohort', async () => {
    const { controller, analytics } = finance();

    for (const [query, code] of [
      [{ from: '2026-05', to: '2026-03', asOf: '2026-06' }, 'cohort_range'],
      [{ from: '2024-01', to: '2026-01', asOf: '2026-06' }, 'cohort_range'],
      [{ from: '2026-01', to: '2026-05', asOf: '2026-03' }, 'cohort_as_of'],
    ] as const) {
      // oxlint-disable-next-line no-await-in-loop -- one refusal after another
      await expect(controller.cohorts(query as never)).rejects.toMatchObject({
        fieldErrors: [expect.objectContaining({ code })],
      });
    }
    await expect(
      controller.cohorts({ from: '2026-05', to: '2026-03' } as never),
    ).rejects.toBeInstanceOf(ValidationFailedException);
    expect(analytics.cohorts).not.toHaveBeenCalled();
  });

  it('forecasts with the catalogued defaults, or what was asked', async () => {
    const { controller, analytics } = finance();

    await controller.forecast({} as never);
    await controller.forecast({ months: 6, horizon: 2 } as never);

    expect(analytics.forecast.mock.calls.map((call) => call[0])).toEqual([
      { months: FORECAST_HISTORY_MONTHS.default, horizon: FORECAST_HORIZON_MONTHS.default },
      { months: 6, horizon: 2 },
    ]);
  });

  it('lists every payout account in the wire shape', async () => {
    const { controller, connect } = finance();
    const at = new Date('2026-09-01T00:00:00.000Z');
    connect.list.mockResolvedValue([
      {
        id: 'a1',
        ownerType: 'business',
        ownerId: 'b1',
        stripeAccountId: 'acct_1',
        country: 'GB',
        defaultCurrency: 'GBP',
        status: 'active',
        chargesEnabled: true,
        payoutsEnabled: true,
        detailsSubmitted: true,
        currentlyDue: [],
        createdAt: at,
        updatedAt: at,
      },
    ] as never);

    const { items } = await controller.payoutAccounts();

    expect(items).toEqual([
      expect.objectContaining({ id: 'a1', stripeAccountId: 'acct_1', createdAt: at.toISOString() }),
    ]);
  });
});
