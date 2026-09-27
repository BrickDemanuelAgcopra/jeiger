/**
 * The smaller commerce stores over the recording stand-in — `CouponStore`,
 * `InvoiceStore`, `BillingStore`, `WebhookLogStore` and `ConnectStore` (P26,
 * P40, TASK-092c).
 *
 * The unique indexes, the conditional counter bump and the upserts run against
 * PostgreSQL in the integration suites. What these hold is each store's own
 * logic around them: codes upper-cased, money written as strings and read as
 * numbers, the insert-then-read shapes and their "vanished" failures, the
 * claim that rolls back when the account already redeemed, and what an erasure
 * counts when the driver reports nothing.
 */

import { describe, expect, it } from 'vitest';

import {
  BillingStore,
  toPaymentMethod,
} from '../../../../src/modules/commerce/billing/billing.store.js';
import {
  ConnectStore,
  toPayoutAccount,
} from '../../../../src/modules/commerce/connect/connect.store.js';
import { CouponStore, toCoupon } from '../../../../src/modules/commerce/coupons/coupon.store.js';
import type {
  CouponRow,
  InvoiceRow,
  PayoutAccountRow,
} from '../../../../src/modules/commerce/entities/commerce-ops.entity.js';
import type { PaymentMethodRow } from '../../../../src/modules/commerce/entities/billing.entity.js';
import {
  InvoiceStore,
  toInvoice,
} from '../../../../src/modules/commerce/invoices/invoice.store.js';
import { WebhookLogStore } from '../../../../src/modules/commerce/webhooks/webhook-log.store.js';
import { recorder } from './store-fakes.js';

const USER = 'aaaaaaaa-8888-4888-8888-888888888801';
const AT = new Date('2026-09-20T10:00:00.000Z');

/*
 * ---------------------------------------------------------------- coupons
 */

function coupons() {
  const { rec, db } = recorder();
  return { rec, store: new CouponStore(db, db, db), db };
}

describe('CouponStore', () => {
  it('looks a code up upper-cased and trimmed, and lists newest first', async () => {
    const { rec, store } = coupons();

    await store.findByCode('  welcome ');
    await store.findById('c1');
    await store.list();

    expect(rec.ops('findOne').map((args) => args[0])).toEqual([
      { where: { code: 'WELCOME' } },
      { where: { id: 'c1' } },
    ]);
    expect(rec.ops('find')[0]?.[0]).toEqual({ order: { createdAt: 'DESC' } });
  });

  it('creates a coupon with its optional fields as null and its code upper-cased', async () => {
    const { store, db } = coupons();

    const bare = await store.create(
      db,
      {
        code: ' spring ',
        name: 'Spring',
        kind: 'pct',
        value: 1_000,
        duration: 'once',
        planIds: ['p1'],
        countries: [],
        active: true,
      } as never,
      null,
    );
    const full = await store.create(
      db,
      {
        code: 'X',
        name: 'X',
        kind: 'fixed',
        value: 500,
        currency: 'GBP',
        duration: 'repeating',
        durationInPeriods: 3,
        maxRedemptions: 10,
        expiresAt: AT.toISOString(),
        planIds: [],
        countries: ['GB'],
        active: false,
      } as never,
      USER,
    );

    expect(bare).toMatchObject({
      code: 'SPRING',
      currency: null,
      durationInPeriods: null,
      maxRedemptions: null,
      expiresAt: null,
      redeemedCount: 0,
      updatedBy: null,
    });
    expect(full).toMatchObject({
      currency: 'GBP',
      durationInPeriods: 3,
      maxRedemptions: 10,
      expiresAt: AT,
      countries: ['GB'],
      updatedBy: USER,
    });
    const nulled = await store.create(db, { ...(full as object), expiresAt: null } as never, null);
    expect(nulled).toMatchObject({ expiresAt: null });
  });

  it('switches a coupon on or off, answering whether a row changed', async () => {
    const { rec, store, db } = coupons();
    rec.answer('update', { affected: 1 }, {});

    expect(await store.setActive(db, 'c1', false, USER)).toBe(true);
    expect(await store.setActive(db, 'c1', true, USER)).toBe(false);
    await store.setStripeCouponId('c1', 'stripe_c');
    expect(rec.ops('update')[2]).toEqual([{ id: 'c1' }, { stripeCouponId: 'stripe_c' }]);
  });

  it('asks whether an account has redeemed', async () => {
    const { rec, store } = coupons();
    rec.answer('existsBy', true);
    expect(await store.hasRedeemed('c1', USER)).toBe(true);
    expect(rec.ops('existsBy')[0]).toEqual([{ couponId: 'c1', userId: USER }]);
  });

  it('claims when the counter moves and the redemption is new', async () => {
    const { rec, store } = coupons();
    rec.answer('execute', { affected: 1 }, { raw: [{ id: 'r1' }] });

    expect(await store.claim('c1', USER, 'sub-1')).toBe(true);
    expect(rec.ops('values')[0]).toEqual([
      { couponId: 'c1', userId: USER, billingSubscriptionId: 'sub-1' },
    ]);
    const bump = rec.ops('set')[0]?.[0] as { redeemedCount: () => string };
    expect(bump.redeemedCount()).toBe('redeemed_count + 1');
  });

  it('refuses when the ceiling, the expiry or the switch stopped the counter', async () => {
    const { rec, store } = coupons();
    rec.answer('execute', { affected: 0 }, {});

    expect(await store.claim('c1', USER, null)).toBe(false);
    expect(await store.claim('c1', USER, null)).toBe(false);
    expect(rec.ops('values')).toHaveLength(0);
  });

  it('rolls back when the account had already redeemed, and lets other failures through', async () => {
    const { rec, store } = coupons();
    rec.answer('execute', { affected: 1 }, { raw: [] });
    expect(await store.claim('c1', USER, null)).toBe(false);

    rec.answer('execute', new Error('db down'));
    await expect(store.claim('c1', USER, null)).rejects.toThrow('db down');
  });

  it('counts redemptions per coupon and erases an account’s', async () => {
    const { rec, store, db } = coupons();
    rec.answer('getRawMany', [{ couponId: 'c1', count: 4 }]).answer('delete', { affected: 2 }, {});

    expect(await store.redemptionCounts()).toEqual(new Map([['c1', 4]]));
    expect(await store.eraseFor(USER)).toBe(2);
    expect(await store.eraseFor(USER, db)).toBe(0);
  });

  it('maps a row, with and without an expiry', () => {
    const row = {
      id: 'c1',
      code: 'X',
      name: 'X',
      kind: 'pct',
      value: 10,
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
      createdAt: AT,
      updatedAt: AT,
    } as unknown as CouponRow;
    expect(toCoupon(row).expiresAt).toBeNull();
    expect(toCoupon({ ...row, expiresAt: AT } as CouponRow).expiresAt).toBe(AT.toISOString());
  });
});

/*
 * ---------------------------------------------------------------- invoices
 */

function invoices() {
  const { rec, db } = recorder();
  return { rec, store: new InvoiceStore(db, db), db };
}

describe('InvoiceStore', () => {
  it('upserts with money as strings, leaving the PDF key out of the update list', async () => {
    const { rec, store } = invoices();

    await store.upsert({
      userId: USER,
      stripeInvoiceId: 'in_1',
      number: 'J-1',
      status: 'paid',
      amountDue: 1_000,
      amountPaid: 1_000,
      taxAmount: 200,
      creditAmount: 0,
      currency: 'GBP',
      periodStart: null,
      periodEnd: null,
    });

    expect(rec.ops('values')[0]?.[0]).toMatchObject({
      amountDue: '1000',
      amountPaid: '1000',
      taxAmount: '200',
      creditAmount: '0',
    });
    const [columns, conflict] = rec.ops('orUpdate')[0] as [string[], string[]];
    expect(columns).not.toContain('pdf_object_key');
    expect(conflict).toEqual(['stripe_invoice_id']);
  });

  it('reads by key, lists with default and given limits, and sweeps the unarchived', async () => {
    const { rec, store } = invoices();

    await store.findByStripeId('in_1');
    await store.findById('i1');
    await store.listFor(USER);
    await store.listFor(USER, 5);
    await store.list();
    await store.list(7);
    await store.unarchived(3);
    await store.setPdfObjectKey('i1', 'key');

    expect(rec.ops('find').map((args) => (args[0] as { take: number }).take)).toEqual([
      100, 5, 200, 7, 3,
    ]);
    expect(rec.ops('update')[0]).toEqual([{ id: 'i1' }, { pdfObjectKey: 'key' }]);
  });

  it('detaches an account’s invoices, counting zero when the driver says nothing', async () => {
    const { rec, store, db } = invoices();
    rec.answer('execute', { affected: 3 }, {});

    expect(await store.detachFrom(USER)).toBe(3);
    expect(await store.detachFrom(USER, db)).toBe(0);
    const unlink = rec.ops('set')[0]?.[0] as { userId: () => string };
    expect(unlink.userId()).toBe('NULL');
  });

  it('totals a window as numbers, and zero when nothing was paid', async () => {
    const { rec, store } = invoices();
    rec.answer('getRawOne', { tax: '350', credit: '20', count: 2 });

    expect(await store.totals(AT, AT)).toEqual({ tax: 350, credit: 20, count: 2 });
    expect(await store.totals(AT, AT)).toEqual({ tax: 0, credit: 0, count: 0 });
  });

  it('maps a row, with and without a period', () => {
    const row = {
      id: 'i1',
      userId: USER,
      stripeInvoiceId: 'in_1',
      number: null,
      status: 'paid',
      amountDue: '1000',
      amountPaid: null,
      taxAmount: null,
      creditAmount: null,
      currency: 'GBP',
      periodStart: null,
      periodEnd: null,
      pdfObjectKey: null,
      createdAt: AT,
    } as unknown as InvoiceRow;
    expect(toInvoice(row)).toMatchObject({
      amountDue: 1_000,
      amountPaid: 0,
      taxAmount: 0,
      creditAmount: 0,
      periodStart: null,
    });
    expect(toInvoice({ ...row, amountDue: null } as unknown as InvoiceRow).amountDue).toBe(0);
    expect(toInvoice({ ...row, periodStart: AT, periodEnd: AT } as InvoiceRow)).toMatchObject({
      periodStart: AT.toISOString(),
      periodEnd: AT.toISOString(),
    });
  });
});

/*
 * ---------------------------------------------------------------- billing
 */

function billing() {
  const { rec, db } = recorder();
  return { rec, store: new BillingStore(db, db, db), db };
}

describe('BillingStore', () => {
  it('ensures a profile with null defaults and reads it back', async () => {
    const { rec, store } = billing();
    rec.answer('findOne', { userId: USER }, { userId: USER });

    expect(await store.ensureProfile(USER)).toEqual({ userId: USER });
    await store.ensureProfile(USER, { country: 'GB', currency: 'GBP' });

    expect(rec.ops('values')).toEqual([
      [{ userId: USER, country: null, currency: null }],
      [{ userId: USER, country: 'GB', currency: 'GBP' }],
    ]);
  });

  it('throws when the profile is not there after the upsert', async () => {
    const { store } = billing();
    await expect(store.ensureProfile(USER)).rejects.toThrow(/vanished/u);
  });

  it('upserts a method as not default and reads it back, or throws', async () => {
    const { rec, store } = billing();
    const input = {
      userId: USER,
      stripePaymentMethodId: 'pm_1',
      kind: 'card',
      brand: 'visa',
      last4: '4242',
      expMonth: 1,
      expYear: 2030,
    };
    await expect(store.upsertMethod(input)).rejects.toThrow(/pm_1 vanished/u);

    rec.answer('findOne', { id: 'm1' });
    expect(await store.upsertMethod(input)).toEqual({ id: 'm1' });
    expect(rec.ops('values')[1]?.[0]).toMatchObject({ isDefault: false });
  });

  it('reads and writes profiles and methods by the account', async () => {
    const { rec, store } = billing();

    await store.findProfile(USER);
    await store.setCustomerId(USER, 'cus_1');
    await store.updateProfile(USER, { taxId: 'GB1' });
    await store.listMethods(USER);
    await store.findMethod(USER, 'm1');
    await store.findMethodByProviderId('pm_1');
    await store.deleteMethod(USER, 'm1');

    expect(rec.ops('update')).toEqual([
      [{ userId: USER }, { stripeCustomerId: 'cus_1' }],
      [{ userId: USER }, { taxId: 'GB1' }],
    ]);
    expect(rec.ops('findOne').map((args) => args[0])).toEqual([
      { where: { userId: USER } },
      { where: { id: 'm1', userId: USER } },
      { where: { stripePaymentMethodId: 'pm_1' } },
    ]);
    expect(rec.ops('delete')[0]).toEqual([{ id: 'm1', userId: USER }]);
  });

  it('clears the old default before setting the new one, then points the profile at it', async () => {
    const { rec, store } = billing();

    await store.setDefaultMethod(USER, 'm2');

    expect(rec.ops('update')).toEqual([
      [{ userId: USER, isDefault: true }, { isDefault: false }],
      [{ userId: USER, id: 'm2' }, { isDefault: true }],
      [{ userId: USER }, { defaultPaymentMethodId: 'm2' }],
    ]);
  });

  it('erases methods and profile, counting zero when the driver says nothing', async () => {
    const { rec, store, db } = billing();
    rec.answer('delete', { affected: 2 }, { affected: 1 }, {}, {});

    expect(await store.eraseFor(USER)).toEqual({ payment_methods: 2, billing_profiles: 1 });
    expect(await store.eraseFor(USER, db)).toEqual({ payment_methods: 0, billing_profiles: 0 });
  });

  it('maps a method', () => {
    expect(
      toPaymentMethod({
        id: 'm1',
        kind: 'card',
        brand: 'visa',
        last4: '4242',
        expMonth: 1,
        expYear: 2030,
        isDefault: true,
        createdAt: AT,
      } as unknown as PaymentMethodRow),
    ).toMatchObject({ id: 'm1', isDefault: true, createdAt: AT.toISOString() });
  });
});

/*
 * ---------------------------------------------------------------- webhook log
 */

function webhookLog() {
  const { rec, db } = recorder();
  return { rec, store: new WebhookLogStore(db) };
}

describe('WebhookLogStore', () => {
  const delivery = { provider: 'stripe' as const, eventId: 'evt_1', type: 'x', payload: {} };

  it('wins the claim when the row is inserted', async () => {
    const { rec, store } = webhookLog();
    rec.answer('execute', { raw: [{ id: 'w1' }] });

    expect(await store.claim(delivery)).toEqual({ won: true, id: 'w1' });
    expect(rec.ops('values')[0]?.[0]).toMatchObject({ status: 'received', attempts: 0 });
  });

  it('loses to the row already there, and throws when there is neither', async () => {
    const { rec, store } = webhookLog();
    await expect(store.claim(delivery)).rejects.toThrow(/neither inserted nor found/u);

    rec.answer('findOne', { id: 'w0' });
    expect(await store.claim(delivery)).toEqual({ won: false, id: 'w0' });
  });

  it('settles with the error, or none, and bumps attempts in SQL', async () => {
    const { rec, store } = webhookLog();

    await store.settle('w1', 'processed');
    await store.settle('w1', 'failed', 'boom');

    const [first, second] = rec.ops('update').map((args) => args[1] as Record<string, unknown>);
    expect(first).toMatchObject({ status: 'processed', error: null });
    expect(second).toMatchObject({ status: 'failed', error: 'boom' });
    const attempts = first?.['attempts'] as (() => string) | undefined;
    expect(attempts?.()).toBe('attempts + 1');
    expect(first?.['processedAt']).toBeInstanceOf(Date);
  });

  it('lists with or without a status filter', async () => {
    const { rec, store } = webhookLog();

    await store.findById('w1');
    await store.list();
    await store.list({ status: 'failed', limit: 5 });

    expect(rec.ops('find').map((args) => args[0])).toEqual([
      { order: { receivedAt: 'DESC' }, take: 100 },
      { where: { status: 'failed' }, order: { receivedAt: 'DESC' }, take: 5 },
    ]);
  });

  it('matches fraud alerts by each prefix, and asks nothing for none', async () => {
    const { rec, store } = webhookLog();

    expect(await store.fraudAlerts([], 10)).toEqual([]);
    expect(rec.calls).toHaveLength(0);

    await store.fraudAlerts(['radar.', 'review.'], 10);
    expect(rec.ops('where')).toEqual([['w.type LIKE :prefix0', { prefix0: 'radar.%' }]]);
    expect(rec.ops('orWhere')).toEqual([['w.type LIKE :prefix1', { prefix1: 'review.%' }]]);
  });

  it('counts failed and stuck deliveries', async () => {
    const { rec, store } = webhookLog();
    rec.answer('countBy', 2, 1);

    expect(await store.countFailed(AT)).toBe(2);
    expect(await store.countStuck(AT)).toBe(1);
    expect(rec.ops('countBy').map((args) => (args[0] as { status: string }).status)).toEqual([
      'failed',
      'received',
    ]);
  });
});

/*
 * ---------------------------------------------------------------- Connect
 */

function connect() {
  const { rec, db } = recorder();
  return { rec, store: new ConnectStore(db, db, db), db };
}

describe('ConnectStore', () => {
  it('reads accounts by owner, Stripe id and id, and lists them', async () => {
    const { rec, store } = connect();

    await store.findLive('business', 'b1');
    await store.findByStripeId('acct_1');
    await store.findById('p1');
    await store.list();

    expect(
      rec.ops('findOne').map((args) => Object.keys((args[0] as { where: object }).where)),
    ).toEqual([['ownerType', 'ownerId', 'disabledAt'], ['stripeAccountId'], ['id']]);
  });

  it('creates an account with its own copy of what is due, and patches narrowly', async () => {
    const { rec, store } = connect();
    const due = ['external_account'];

    const created = await store.create({
      ownerType: 'user',
      ownerId: USER,
      stripeAccountId: 'acct_1',
      country: 'GB',
      defaultCurrency: null,
      status: 'pending',
      chargesEnabled: false,
      payoutsEnabled: false,
      detailsSubmitted: false,
      currentlyDue: due,
    });
    await store.patch('p1', { payoutsEnabled: true });

    expect(created).toMatchObject({ currentlyDue: ['external_account'] });
    expect((created as unknown as { currentlyDue: string[] }).currentlyDue).not.toBe(due);
    expect(rec.ops('update')[0]).toEqual([{ id: 'p1' }, { payoutsEnabled: true }]);
  });

  it('upserts a payout with its amount as a string', async () => {
    const { rec, store } = connect();

    await store.upsertPayout({
      payoutAccountId: 'p1',
      stripePayoutId: 'po_1',
      amount: 900,
      currency: 'EUR',
      status: 'paid',
      arrivalDate: null,
      failureCode: null,
    });

    expect(rec.ops('values')[0]?.[0]).toMatchObject({ amount: '900' });
    expect(rec.ops('orUpdate')[0]).toEqual([
      ['status', 'arrival_date', 'failure_code'],
      ['stripe_payout_id'],
    ]);
  });

  it('lists payouts for everyone or one account', async () => {
    const { rec, store } = connect();

    await store.listPayouts();
    await store.listPayouts('p1');

    expect(rec.ops('find').map((args) => args[0])).toEqual([
      { order: { createdAt: 'DESC' }, take: 200 },
      { where: { payoutAccountId: 'p1' }, order: { createdAt: 'DESC' }, take: 200 },
    ]);
  });

  it('erases only a personal account, counting zero when the driver says nothing', async () => {
    const { rec, store, db } = connect();
    rec.answer('delete', { affected: 1 }, {});

    expect(await store.eraseFor(USER)).toBe(1);
    expect(await store.eraseFor(USER, db)).toBe(0);
    expect(rec.ops('delete')[0]).toEqual([{ ownerType: 'user', ownerId: USER }]);
  });

  it('maps an account', () => {
    expect(
      toPayoutAccount({
        id: 'p1',
        ownerType: 'user',
        ownerId: USER,
        stripeAccountId: 'acct_1',
        country: 'GB',
        defaultCurrency: 'GBP',
        status: 'enabled',
        chargesEnabled: true,
        payoutsEnabled: true,
        detailsSubmitted: true,
        currentlyDue: [],
        createdAt: AT,
        updatedAt: AT,
      } as unknown as PayoutAccountRow),
    ).toMatchObject({ id: 'p1', createdAt: AT.toISOString() });
  });
});
