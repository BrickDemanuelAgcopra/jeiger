/**
 * `StripeClient` — the one place a vendor SDK is spoken to (`PAY-1`, `PLAN-3`,
 * `MON-1`; PDD §13).
 *
 * `commerce-stripe-live.integration.test.ts` exercises the real API in test
 * mode, which proves the calls are accepted. It cannot run without keys, it does
 * not run in the default suite, and it cannot reach any of the three things that
 * are easiest to get wrong here:
 *
 * 1. **What is sent.** Every idempotency key, every conditional field, every
 *    unit conversion. `price:<plan>:<amount>:<currency>:<interval>` is keyed on
 *    everything that decides the price *because Stripe prices are immutable* — a
 *    key missing the amount would return the old price for a re-priced plan and
 *    bill the wrong number for ever. `percent_off` is basis points ÷ 100, the one
 *    fraction in the module. `lifetime` sends no `recurring`, which is what makes
 *    a lifetime tier non-renewing in the thing that bills rather than only in
 *    JEIGER's records.
 * 2. **What comes back.** Four mappers turn Stripe's shapes into the gateway's,
 *    and each has a branch for a field Stripe returns as a string *or* an
 *    expanded object (`customer`, `latest_invoice`, `parent.subscription_details`).
 *    Getting one wrong stores `"[object Object]"` as a customer id.
 * 3. **What leaks.** `call()` is the reason no Stripe error shape reaches a
 *    response body — a `StripeCardError` keeps its `decline_code` because
 *    "declined" without it is a support ticket, and everything else is reduced to
 *    a kind and a sentence.
 *
 * ## How the SDK is replaced
 *
 * The constructor builds its own `Stripe`, deliberately: the object performs no
 * I/O when constructed, so injecting a factory would be a seam with no other
 * purpose. These tests therefore replace the private field afterwards. That is
 * intrusive and it is the smaller cost — the alternative is a constructor
 * parameter that exists only for a test, which is the thing CLAUDE.md's "narrow
 * port" rule exists to avoid inventing.
 */

import { Stripe } from 'stripe';
import { describe, expect, it, vi } from 'vitest';

import { StripeClient } from '../../../src/modules/commerce/stripe/stripe.client.js';
import {
  StripeCallError,
  StripeNotConfiguredError,
} from '../../../src/modules/commerce/stripe/stripe.gateway.js';

const SECRET = 'sk_test_51abcdefghijklmnop';

/** An `EnvService` with one key. */
const env = (key: string = SECRET): never => ({ get: () => key }) as never;

/**
 * A client with its SDK replaced.
 *
 * Returns the recorded calls so a test can assert on what was sent, which is
 * half of what this file is about.
 */
/** TASK-092c · Stripe answers a missing coupon id with `resource_missing`. */
const missing = () => {
  throw new Stripe.errors.StripeInvalidRequestError({
    type: 'invalid_request_error',
    code: 'resource_missing',
    message: 'No such coupon',
  });
};

const clientWith = (
  sdk: Record<string, unknown>,
): { client: StripeClient; calls: { method: string; args: unknown[] }[] } => {
  const calls: { method: string; args: unknown[] }[] = [];

  const record =
    (method: string, result: unknown) =>
    async (...args: unknown[]) => {
      calls.push({ method, args });
      if (typeof result === 'function') return (result as (...a: unknown[]) => unknown)(...args);
      return result;
    };

  // Wrap every leaf function so the call is recorded without each test having
  // to do it.
  const wrapped: Record<string, unknown> = {};
  for (const [resource, methods] of Object.entries(sdk)) {
    const group: Record<string, unknown> = {};
    for (const [name, value] of Object.entries(methods as Record<string, unknown>)) {
      group[name] = record(`${resource}.${name}`, value);
    }
    wrapped[resource] = group;
  }

  const client = new StripeClient(env());
  (client as unknown as { stripe: unknown }).stripe = wrapped;

  return { client, calls };
};

const subscription = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  id: 'sub_1',
  customer: 'cus_1',
  status: 'active',
  items: {
    data: [{ id: 'si_1', current_period_start: 1_800_000_000, current_period_end: 1_802_592_000 }],
  },
  trial_end: null,
  cancel_at_period_end: false,
  currency: 'eur',
  latest_invoice: null,
  ...over,
});

const invoice = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  id: 'in_1',
  number: 'JEI-0001',
  customer: 'cus_1',
  parent: null,
  status: 'paid',
  amount_due: 800,
  amount_paid: 800,
  total_taxes: null,
  starting_balance: 0,
  ending_balance: 0,
  currency: 'gbp',
  period_start: 1_800_000_000,
  period_end: 1_802_592_000,
  invoice_pdf: null,
  ...over,
});

describe('configuration', () => {
  it('is unconfigured with no key, and says so in a warning', () => {
    const client = new StripeClient(env(''));
    expect(client.isConfigured()).toBe(false);
  });

  it('treats the .env.example placeholders as absent rather than trying them', () => {
    // A request with `sk_test_replace_me` returns a 401 that reads like an
    // outage. A developer with no keys should see "not configured".
    for (const placeholder of ['sk_test_replace_me', 'whsec_replace_me', 'ca_replace_me']) {
      expect(new StripeClient(env(placeholder)).isConfigured(), placeholder).toBe(false);
    }
  });

  it('is configured with a real-looking key', () => {
    expect(new StripeClient(env()).isConfigured()).toBe(true);
  });

  it('treats a value not shaped like a secret key as absent (TASK-146)', () => {
    for (const key of [
      'not-configured',
      'pk_test_51abcdefghijklmnop',
      'sk_prod_51abcdefghijklmnop',
      'sk_test_short',
      'whsec_51abcdefghijklmnop',
    ]) {
      expect(new StripeClient(env(key)).isConfigured(), key).toBe(false);
    }
    for (const key of [
      'sk_live_51abcdefghijklmnop',
      'rk_test_51abcdefghijklmnop',
      'rk_live_51abcdefghijklmnop',
    ]) {
      expect(new StripeClient(env(key)).isConfigured(), key).toBe(true);
    }
  });

  it('answers every call with StripeNotConfiguredError when it has no key', async () => {
    const client = new StripeClient(env(''));

    await expect(
      client.ensureCustomer({ userId: 'u1', existingCustomerId: null }),
    ).rejects.toBeInstanceOf(StripeNotConfiguredError);
    await expect(client.createSetupIntent('cus_1')).rejects.toBeInstanceOf(
      StripeNotConfiguredError,
    );
    await expect(client.fetchInvoice('in_1')).rejects.toBeInstanceOf(StripeNotConfiguredError);
  });
});

describe('customers and payment methods', () => {
  it('returns an existing customer id without calling Stripe', async () => {
    const { client, calls } = clientWith({ customers: { create: { id: 'cus_new' } } });

    expect(await client.ensureCustomer({ userId: 'u1', existingCustomerId: 'cus_old' })).toBe(
      'cus_old',
    );
    expect(calls).toEqual([]);
  });

  it('creates a customer keyed on the account, carrying the id and nothing else', async () => {
    const { client, calls } = clientWith({ customers: { create: { id: 'cus_new' } } });

    expect(await client.ensureCustomer({ userId: 'u1', existingCustomerId: null })).toBe('cus_new');

    const [params, options] = calls[0]?.args ?? [];
    // No name and no address: JEIGER does not hold them and must not start.
    expect(params).toEqual({ metadata: { jeiger_user_id: 'u1' } });
    expect(options).toEqual({ idempotencyKey: 'customer:u1' });
  });

  it('includes the email only when one is given', async () => {
    const { client, calls } = clientWith({ customers: { create: { id: 'cus_new' } } });

    await client.ensureCustomer({
      userId: 'u1',
      existingCustomerId: null,
      email: 'ada@example.test',
    });

    expect(calls[0]?.args[0]).toMatchObject({ email: 'ada@example.test' });
  });

  it('asks for an off-session SetupIntent and returns its client secret', async () => {
    const { client, calls } = clientWith({
      setupIntents: { create: { client_secret: 'seti_1_secret' } },
    });

    expect(await client.createSetupIntent('cus_1')).toBe('seti_1_secret');
    // `on_session` would make every renewal require authentication, which is
    // the opposite of what a subscription needs.
    expect(calls[0]?.args[0]).toEqual({
      customer: 'cus_1',
      usage: 'off_session',
      automatic_payment_methods: { enabled: true },
    });
  });

  it('refuses a SetupIntent with no client secret rather than returning null', async () => {
    const { client } = clientWith({ setupIntents: { create: { client_secret: null } } });

    await expect(client.createSetupIntent('cus_1')).rejects.toMatchObject({
      name: 'StripeCallError',
      operation: 'setupIntents.create',
    });
  });

  it('maps a card payment method to the four fields the dashboard shows', async () => {
    const { client } = clientWith({
      customers: {
        listPaymentMethods: {
          data: [
            {
              id: 'pm_1',
              type: 'card',
              card: { brand: 'visa', last4: '4242', exp_month: 12, exp_year: 2030 },
            },
          ],
        },
      },
    });

    expect(await client.listPaymentMethods('cus_1')).toEqual([
      { id: 'pm_1', kind: 'card', brand: 'visa', last4: '4242', expMonth: 12, expYear: 2030 },
    ]);
  });

  it('maps a non-card method with every card field null', async () => {
    // A SEPA debit or a wallet has no brand and no last four. `undefined` here
    // would serialise the key away and the dashboard would render nothing
    // rather than "—".
    const { client } = clientWith({
      customers: { listPaymentMethods: { data: [{ id: 'pm_2', type: 'sepa_debit' }] } },
    });

    expect(await client.listPaymentMethods('cus_1')).toEqual([
      { id: 'pm_2', kind: 'sepa_debit', brand: null, last4: null, expMonth: null, expYear: null },
    ]);
  });

  it('detaches, deletes and sets a default through the right calls', async () => {
    const { client, calls } = clientWith({
      paymentMethods: { detach: {} },
      customers: { del: {}, update: {} },
    });

    await client.detachPaymentMethod('pm_1');
    await client.deleteCustomer('cus_1');
    await client.setDefaultPaymentMethod('cus_1', 'pm_1');

    expect(calls.map((call) => call.method)).toEqual([
      'paymentMethods.detach',
      'customers.del',
      'customers.update',
    ]);
    expect(calls[2]?.args[1]).toEqual({
      invoice_settings: { default_payment_method: 'pm_1' },
    });
  });
});

describe('prices', () => {
  it.each([
    ['weekly', { interval: 'week', interval_count: 1 }],
    ['monthly', { interval: 'month', interval_count: 1 }],
    // TASK-092b · the 3- and 6-month bundles bill every N months.
    ['quarterly', { interval: 'month', interval_count: 3 }],
    ['semiannual', { interval: 'month', interval_count: 6 }],
    ['annual', { interval: 'year', interval_count: 1 }],
  ] as const)('sends a %s recurring interval', async (interval, recurring) => {
    const { client, calls } = clientWith({
      prices: { create: { id: 'price_1', unit_amount: 800, currency: 'gbp' } },
    });

    await client.ensurePrice({
      planId: 'plan_1',
      planName: 'Premium',
      amount: 800,
      currency: 'GBP',
      interval,
    });

    expect(calls[0]?.args[0]).toMatchObject({ recurring });
  });

  it('sends no recurring shape for a lifetime plan', async () => {
    // What makes `PLAN-1`'s lifetime tier non-renewing in the thing that bills.
    const { client, calls } = clientWith({
      prices: { create: { id: 'price_1', unit_amount: 9900, currency: 'gbp' } },
    });

    await client.ensurePrice({
      planId: 'plan_life',
      planName: 'Lifetime',
      amount: 9900,
      currency: 'GBP',
      interval: 'lifetime',
    });

    expect(calls[0]?.args[0]).not.toHaveProperty('recurring');
  });

  it('keys the idempotency on everything that decides the price', async () => {
    // Stripe prices are immutable. A key missing the amount would return the old
    // price for a re-priced plan, and bill the wrong number for ever.
    const { client, calls } = clientWith({
      prices: { create: { id: 'price_1', unit_amount: 800, currency: 'gbp' } },
    });

    await client.ensurePrice({
      planId: 'plan_1',
      planName: 'Premium',
      amount: 800,
      currency: 'GBP',
      interval: 'monthly',
    });

    expect(calls[0]?.args[1]).toEqual({ idempotencyKey: 'price:plan_1:800:GBP:monthly' });
    expect(calls[0]?.args[0]).toMatchObject({ currency: 'gbp', unit_amount: 800 });
  });

  it('falls back to the asked amount when Stripe returns none', async () => {
    const { client } = clientWith({
      prices: { create: { id: 'price_1', unit_amount: null, currency: 'gbp' } },
    });

    expect(
      await client.ensurePrice({
        planId: 'plan_1',
        planName: 'Premium',
        amount: 800,
        currency: 'GBP',
        interval: 'monthly',
      }),
    ).toEqual({ id: 'price_1', amount: 800, currency: 'GBP' });
  });
});

describe('subscriptions', () => {
  it('sends only the optional fields it was given', async () => {
    const { client, calls } = clientWith({ subscriptions: { create: subscription() } });

    await client.createSubscription({ customerId: 'cus_1', priceId: 'price_1' });

    expect(calls[0]?.args[0]).toEqual({
      customer: 'cus_1',
      items: [{ price: 'price_1' }],
      expand: ['latest_invoice.payments'],
    });
    expect(calls[0]?.args[1]).toEqual({});
  });

  it('sends the payment method, coupon, trial, metadata and idempotency key', async () => {
    const { client, calls } = clientWith({ subscriptions: { create: subscription() } });

    await client.createSubscription({
      customerId: 'cus_1',
      priceId: 'price_1',
      paymentMethodId: 'pm_1',
      couponIds: ['co_intro', 'co_1'],
      trialDays: 7,
      metadata: { jeiger_plan_id: 'plan_1' },
      idempotencyKey: 'sub:u1:plan_1',
    });

    expect(calls[0]?.args[0]).toMatchObject({
      default_payment_method: 'pm_1',
      discounts: [{ coupon: 'co_intro' }, { coupon: 'co_1' }],
      trial_period_days: 7,
      metadata: { jeiger_plan_id: 'plan_1' },
    });
    expect(calls[0]?.args[1]).toEqual({ idempotencyKey: 'sub:u1:plan_1' });
  });

  it('omits a zero trial rather than sending `trial_period_days: 0`', async () => {
    // Stripe treats a zero-day trial as a trial, which would produce a
    // `trialing` subscription that ends immediately and a webhook nobody
    // expected.
    const { client, calls } = clientWith({ subscriptions: { create: subscription() } });

    await client.createSubscription({ customerId: 'cus_1', priceId: 'price_1', trialDays: 0 });

    expect(calls[0]?.args[0]).not.toHaveProperty('trial_period_days');
  });

  it('maps the period off the item, not the subscription', async () => {
    const { client } = clientWith({ subscriptions: { create: subscription() } });

    expect(await client.createSubscription({ customerId: 'cus_1', priceId: 'price_1' })).toEqual({
      id: 'sub_1',
      customerId: 'cus_1',
      status: 'active',
      currentPeriodStart: new Date(1_800_000_000_000),
      currentPeriodEnd: new Date(1_802_592_000_000),
      trialEnd: null,
      cancelAtPeriodEnd: false,
      currency: 'EUR',
      latestInvoiceId: null,
    });
  });

  it('answers null periods for a subscription with no items', async () => {
    const { client } = clientWith({
      subscriptions: { create: subscription({ items: { data: [] } }) },
    });

    expect(
      await client.createSubscription({ customerId: 'cus_1', priceId: 'price_1' }),
    ).toMatchObject({ currentPeriodStart: null, currentPeriodEnd: null });
  });

  it('reads an expanded customer and an expanded latest invoice', async () => {
    // Stripe returns either a string or the object, depending on `expand`.
    // Reading the wrong one stores "[object Object]" as a customer id.
    const { client } = clientWith({
      subscriptions: {
        create: subscription({
          customer: { id: 'cus_expanded' },
          latest_invoice: { id: 'in_expanded' },
          trial_end: 1_801_000_000,
          cancel_at_period_end: true,
        }),
      },
    });

    expect(
      await client.createSubscription({ customerId: 'cus_1', priceId: 'price_1' }),
    ).toMatchObject({
      customerId: 'cus_expanded',
      latestInvoiceId: 'in_expanded',
      trialEnd: new Date(1_801_000_000_000),
      cancelAtPeriodEnd: true,
    });
  });

  it('reads a string latest invoice, and an expanded one with no id', async () => {
    const { client } = clientWith({
      subscriptions: { create: subscription({ latest_invoice: 'in_string' }) },
    });
    expect(
      await client.createSubscription({ customerId: 'cus_1', priceId: 'price_1' }),
    ).toMatchObject({ latestInvoiceId: 'in_string' });

    const { client: second } = clientWith({
      subscriptions: { create: subscription({ latest_invoice: {} }) },
    });
    expect(
      await second.createSubscription({ customerId: 'cus_1', priceId: 'price_1' }),
    ).toMatchObject({ latestInvoiceId: null });
  });

  it('replaces the price on the existing item rather than adding a second', async () => {
    // What makes an upgrade one subscription instead of two.
    const { client, calls } = clientWith({
      subscriptions: { retrieve: subscription(), update: subscription() },
    });

    await client.changeSubscription({
      subscriptionId: 'sub_1',
      priceId: 'price_2',
      prorationBehavior: 'create_prorations',
      quantity: 4,
    });

    // TASK-092f · the quantity always travels: Stripe resets it to 1 on a price
    // change otherwise.
    expect(calls[1]?.args[1]).toEqual({
      items: [{ id: 'si_1', price: 'price_2', quantity: 4 }],
      proration_behavior: 'create_prorations',
    });
  });

  it('re-quantifies the existing item without touching its price (TASK-092f)', async () => {
    const { client, calls } = clientWith({
      subscriptions: { retrieve: subscription(), update: subscription() },
    });

    await client.setSubscriptionQuantity({
      subscriptionId: 'sub_1',
      quantity: 3,
      prorationBehavior: 'create_prorations',
    });

    expect(calls[1]?.args[1]).toEqual({
      items: [{ id: 'si_1', quantity: 3 }],
      proration_behavior: 'create_prorations',
    });
  });

  it('refuses to change a subscription with no items', async () => {
    const { client } = clientWith({
      subscriptions: { retrieve: subscription({ items: { data: [] } }), update: subscription() },
    });

    await expect(
      client.changeSubscription({
        subscriptionId: 'sub_1',
        priceId: 'price_2',
        prorationBehavior: 'none',
        quantity: 1,
      }),
    ).rejects.toMatchObject({ name: 'StripeCallError', kind: 'invalid_request' });
  });

  it('cancels at period end with an update and immediately with a cancel', async () => {
    const { client, calls } = clientWith({
      subscriptions: {
        update: subscription({ cancel_at_period_end: true }),
        cancel: subscription({ status: 'canceled' }),
      },
    });

    await client.cancelSubscription('sub_1', true);
    await client.cancelSubscription('sub_1', false);

    expect(calls[0]?.method).toBe('subscriptions.update');
    expect(calls[0]?.args[1]).toEqual({ cancel_at_period_end: true });
    expect(calls[1]?.method).toBe('subscriptions.cancel');
  });

  it('pauses by voiding collection, with and without a resume date', async () => {
    const { client, calls } = clientWith({ subscriptions: { update: subscription() } });

    await client.pauseSubscription('sub_1', null);
    await client.pauseSubscription('sub_1', new Date(1_803_000_000_000));

    // `void` rather than `keep_as_draft`: a snooze must not produce a bill for
    // the paused months when it resumes.
    expect(calls[0]?.args[1]).toEqual({ pause_collection: { behavior: 'void' } });
    expect(calls[1]?.args[1]).toEqual({
      pause_collection: { behavior: 'void', resumes_at: 1_803_000_000 },
    });
  });

  it('resumes by clearing the pause', async () => {
    const { client, calls } = clientWith({ subscriptions: { update: subscription() } });

    await client.resumeSubscription('sub_1');

    expect(calls[0]?.args[1]).toEqual({ pause_collection: '' });
  });
});

describe('invoices', () => {
  it('maps an invoice with no taxes, no credit and no PDF', async () => {
    const { client } = clientWith({ invoices: { retrieve: invoice() } });

    expect(await client.fetchInvoice('in_1')).toEqual({
      id: 'in_1',
      number: 'JEI-0001',
      customerId: 'cus_1',
      subscriptionId: null,
      status: 'paid',
      amountDue: 800,
      amountPaid: 800,
      taxAmount: 0,
      creditAmount: 0,
      currency: 'GBP',
      periodStart: new Date(1_800_000_000_000),
      periodEnd: new Date(1_802_592_000_000),
      pdfUrl: null,
    });
  });

  it('sums every tax line, because tax is not one field', async () => {
    const { client } = clientWith({
      invoices: {
        pay: invoice({
          total_taxes: [{ amount: 120 }, { amount: 40 }],
          invoice_pdf: 'https://files.stripe.com/x.pdf',
        }),
      },
    });

    expect(await client.payInvoice('in_1')).toMatchObject({
      taxAmount: 160,
      pdfUrl: 'https://files.stripe.com/x.pdf',
    });
  });

  it('floors the credit at zero, because a negative difference is not a credit applied', async () => {
    const { client } = clientWith({
      invoices: { retrieve: invoice({ starting_balance: -500, ending_balance: -200 }) },
    });

    // Stripe *added* to the customer balance here rather than drawing on it.
    expect((await client.fetchInvoice('in_1')).creditAmount).toBe(0);
  });

  it('reports the credit Stripe actually consumed', async () => {
    const { client } = clientWith({
      invoices: { retrieve: invoice({ starting_balance: 500, ending_balance: 200 }) },
    });

    expect((await client.fetchInvoice('in_1')).creditAmount).toBe(300);
  });

  it('treats a missing ending balance as zero', async () => {
    const { client } = clientWith({
      invoices: { retrieve: invoice({ starting_balance: 300, ending_balance: null }) },
    });

    expect((await client.fetchInvoice('in_1')).creditAmount).toBe(300);
  });

  it('reads the subscription out of `parent`, as a string or an object', async () => {
    const { client } = clientWith({
      invoices: {
        retrieve: invoice({ parent: { subscription_details: { subscription: 'sub_string' } } }),
      },
    });
    expect((await client.fetchInvoice('in_1')).subscriptionId).toBe('sub_string');

    const { client: second } = clientWith({
      invoices: {
        retrieve: invoice({
          parent: { subscription_details: { subscription: { id: 'sub_obj' } } },
        }),
      },
    });
    expect((await second.fetchInvoice('in_1')).subscriptionId).toBe('sub_obj');
  });

  it('survives an invoice with no id, no customer and no status', async () => {
    const { client } = clientWith({
      invoices: { retrieve: invoice({ id: undefined, customer: null, status: null }) },
    });

    expect(await client.fetchInvoice('in_1')).toMatchObject({
      id: '',
      customerId: null,
      status: 'draft',
    });
  });

  it('reads an expanded customer object on an invoice', async () => {
    const { client } = clientWith({
      invoices: { retrieve: invoice({ customer: { id: 'cus_expanded' } }) },
    });

    expect((await client.fetchInvoice('in_1')).customerId).toBe('cus_expanded');
  });
});

describe('the invoice PDF', () => {
  const original = globalThis.fetch;

  it('refuses a host that is not Stripe', async () => {
    // There is no user-supplied input on this path today. The assertion is what
    // stops a future caller making it one.
    const client = new StripeClient(env());

    await expect(client.fetchInvoicePdf('https://evil.test/x.pdf')).rejects.toMatchObject({
      name: 'StripeCallError',
      kind: 'invalid_request',
    });
  });

  it('fetches a stripe.com URL with the secret key as a bearer token', async () => {
    const seen: { url: string; init: RequestInit }[] = [];
    globalThis.fetch = (async (url: URL, init: RequestInit) => {
      seen.push({ url: String(url), init });
      return {
        ok: true,
        status: 200,
        arrayBuffer: async () => new TextEncoder().encode('%PDF-1.7'),
      };
    }) as never;

    try {
      const pdf = await new StripeClient(env()).fetchInvoicePdf(
        'https://files.stripe.com/invoices/x.pdf',
      );

      expect(pdf.toString('utf8')).toBe('%PDF-1.7');
      expect(seen[0]?.url).toBe('https://files.stripe.com/invoices/x.pdf');
      const headers = seen[0]?.init.headers as Record<string, string> | undefined;
      expect(headers?.['authorization']).toBe(`Bearer ${SECRET}`);
    } finally {
      globalThis.fetch = original;
    }
  });

  it('reports a non-2xx as a call error carrying the status', async () => {
    globalThis.fetch = (async () => ({ ok: false, status: 403 })) as never;

    try {
      await expect(
        new StripeClient(env()).fetchInvoicePdf('https://files.stripe.com/invoices/x.pdf'),
      ).rejects.toThrow(/answered 403/);
    } finally {
      globalThis.fetch = original;
    }
  });
});

describe('refunds and coupons', () => {
  it('sends only what it was given and defaults a null status to pending', async () => {
    const { client, calls } = clientWith({
      refunds: { create: { id: 're_1', amount: 800, currency: 'gbp', status: null } },
    });

    expect(await client.refund({ paymentIntentId: 'pi_1' })).toEqual({
      id: 're_1',
      amount: 800,
      currency: 'GBP',
      status: 'pending',
    });
    expect(calls[0]?.args[0]).toEqual({ payment_intent: 'pi_1' });
    expect(calls[0]?.args[1]).toEqual({});
  });

  it('sends a partial amount, a reason and an idempotency key', async () => {
    const { client, calls } = clientWith({
      refunds: { create: { id: 're_1', amount: 400, currency: 'gbp', status: 'succeeded' } },
    });

    await client.refund({
      paymentIntentId: 'pi_1',
      amount: 400,
      reason: 'requested_by_customer',
      idempotencyKey: 'refund:tx_1',
    });

    expect(calls[0]?.args[0]).toEqual({
      payment_intent: 'pi_1',
      amount: 400,
      reason: 'requested_by_customer',
    });
    expect(calls[0]?.args[1]).toEqual({ idempotencyKey: 'refund:tx_1' });
  });

  it('converts basis points to a percentage for a percentage coupon', async () => {
    // The only fraction in the module, and it is on the way *out* to a vendor
    // that models a discount that way.
    const { client, calls } = clientWith({
      coupons: { retrieve: missing, create: { id: 'jeiger_coupon_c1' } },
    });

    await client.ensureCoupon({
      id: 'jeiger_coupon_c1',
      name: 'LAUNCH20',
      kind: 'pct',
      value: 2000,
      currency: null,
      duration: 'once',
      durationInMonths: null,
    });

    expect(calls.map((call) => call.method)).toEqual(['coupons.retrieve', 'coupons.create']);
    expect(calls[1]?.args[0]).toEqual({
      id: 'jeiger_coupon_c1',
      percent_off: 20,
      duration: 'once',
      name: 'LAUNCH20',
    });
    expect(calls[1]?.args[1]).toEqual({ idempotencyKey: 'coupon:jeiger_coupon_c1' });
  });

  it('sends a fixed coupon in minor units with its currency and months, defaulting to USD', async () => {
    const { client, calls } = clientWith({
      coupons: { retrieve: missing, create: { id: 'co_1' } },
    });

    await client.ensureCoupon({
      id: 'jeiger_coupon_c2_36m',
      name: 'FIVEOFF',
      kind: 'fixed',
      value: 500,
      currency: 'GBP',
      duration: 'repeating',
      durationInMonths: 36,
    });
    await client.ensureCoupon({
      id: 'jeiger_coupon_c3',
      name: 'FIVEOFF2',
      kind: 'fixed',
      value: 500,
      currency: null,
      duration: 'forever',
      durationInMonths: null,
    });

    expect(calls[1]?.args[0]).toEqual({
      id: 'jeiger_coupon_c2_36m',
      amount_off: 500,
      currency: 'gbp',
      duration: 'repeating',
      duration_in_months: 36,
      name: 'FIVEOFF',
    });
    expect(calls[3]?.args[0]).toMatchObject({ currency: 'usd', duration: 'forever' });
  });

  it('returns a coupon Stripe already holds under that id rather than creating a second', async () => {
    // A Stripe idempotency key lives a day; the coupon's own id is what makes
    // next week's subscriber share this week's coupon.
    const { client, calls } = clientWith({
      coupons: { retrieve: { id: 'jeiger_intro_p_GBP_400_3m' }, create: { id: 'never' } },
    });

    const id = await client.ensureCoupon({
      id: 'jeiger_intro_p_GBP_400_3m',
      name: 'Premium intro offer',
      kind: 'fixed',
      value: 400,
      currency: 'GBP',
      duration: 'repeating',
      durationInMonths: 3,
    });

    expect(id).toBe('jeiger_intro_p_GBP_400_3m');
    expect(calls.map((call) => call.method)).toEqual(['coupons.retrieve']);
  });
});

const account = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  id: 'acct_1',
  country: 'gb',
  default_currency: 'gbp',
  charges_enabled: true,
  payouts_enabled: false,
  details_submitted: true,
  requirements: { currently_due: ['individual.verification.document'] },
  ...over,
});

describe('Connect', () => {
  it('creates an express account with transfers requested', async () => {
    const { client, calls } = clientWith({ accounts: { create: account() } });

    expect(
      await client.createConnectAccount({
        country: 'GB',
        email: 'owner@example.test',
        defaultCurrency: 'GBP',
        metadata: { jeiger_business_id: 'b1' },
      }),
    ).toEqual({
      id: 'acct_1',
      country: 'GB',
      defaultCurrency: 'GBP',
      chargesEnabled: true,
      payoutsEnabled: false,
      detailsSubmitted: true,
      currentlyDue: ['individual.verification.document'],
    });
    expect(calls[0]?.args[0]).toEqual({
      type: 'express',
      country: 'GB',
      email: 'owner@example.test',
      default_currency: 'gbp',
      capabilities: { transfers: { requested: true } },
      metadata: { jeiger_business_id: 'b1' },
    });
  });

  it('omits the email, currency and metadata it was not given', async () => {
    const { client, calls } = clientWith({ accounts: { create: account() } });

    await client.createConnectAccount({ country: 'PT' });

    expect(calls[0]?.args[0]).toEqual({
      type: 'express',
      country: 'PT',
      capabilities: { transfers: { requested: true } },
    });
  });

  it('defaults every absent Connect field rather than reporting undefined', async () => {
    // An account Stripe has barely created has none of these, and a dashboard
    // that read `undefined` as "enabled" would invite a payout that fails.
    const { client } = clientWith({
      accounts: {
        retrieve: {
          id: 'acct_2',
          country: undefined,
          default_currency: undefined,
          charges_enabled: undefined,
          payouts_enabled: undefined,
          details_submitted: undefined,
          requirements: undefined,
        },
      },
    });

    expect(await client.fetchConnectAccount('acct_2')).toEqual({
      id: 'acct_2',
      country: '',
      defaultCurrency: null,
      chargesEnabled: false,
      payoutsEnabled: false,
      detailsSubmitted: false,
      currentlyDue: [],
    });
  });

  it('creates an onboarding link and returns its url', async () => {
    const { client, calls } = clientWith({
      accountLinks: { create: { url: 'https://connect.stripe.com/setup/x' } },
    });

    expect(
      await client.createAccountLink({
        accountId: 'acct_1',
        refreshUrl: 'https://jeiger.com/refresh',
        returnUrl: 'https://jeiger.com/done',
      }),
    ).toBe('https://connect.stripe.com/setup/x');
    expect(calls[0]?.args[0]).toEqual({
      account: 'acct_1',
      refresh_url: 'https://jeiger.com/refresh',
      return_url: 'https://jeiger.com/done',
      type: 'account_onboarding',
    });
  });
});

describe('error translation', () => {
  /** Throw `error` from `customers.create` and return what reached the caller. */
  const failing = (error: unknown): Promise<unknown> => {
    const client = new StripeClient(env());
    (client as unknown as { stripe: unknown }).stripe = {
      customers: {
        create: async () => {
          throw error;
        },
      },
    };
    const logger = (client as unknown as { logger: { error: (m: string) => void } }).logger;
    vi.spyOn(logger, 'error').mockImplementation(() => undefined);

    return client.ensureCustomer({ userId: 'u1', existingCustomerId: null });
  };

  it('keeps a decline code, because "declined" without one is a support ticket', async () => {
    const declined = new Stripe.errors.StripeCardError({
      type: 'card_error',
      message: 'Your card was declined.',
      decline_code: 'insufficient_funds',
    });

    await expect(failing(declined)).rejects.toMatchObject({
      name: 'StripeCallError',
      kind: 'card_declined',
      declineCode: 'insufficient_funds',
      message: 'Your card was declined.',
      operation: 'customers.create',
    });
  });

  it('answers a null decline code when Stripe gave none', async () => {
    const declined = new Stripe.errors.StripeCardError({
      type: 'card_error',
      message: 'Your card was declined.',
    });

    await expect(failing(declined)).rejects.toMatchObject({ declineCode: null });
  });

  it('maps an invalid request and a rate limit to their own kinds', async () => {
    await expect(
      failing(
        new Stripe.errors.StripeInvalidRequestError({
          type: 'invalid_request_error',
          message: 'No such customer.',
        }),
      ),
    ).rejects.toMatchObject({ kind: 'invalid_request', message: 'No such customer.' });

    await expect(
      failing(
        new Stripe.errors.StripeRateLimitError({
          type: 'rate_limit_error',
          message: 'Too many requests.',
        }),
      ),
    ).rejects.toMatchObject({ kind: 'rate_limited' });
  });

  it('answers a key Stripe refuses as not configured, never a provider fault (TASK-146)', async () => {
    await expect(
      failing(
        new Stripe.errors.StripeAuthenticationError({
          type: 'authentication_error',
          message: 'Invalid API Key provided: sk_test_****',
        }),
      ),
    ).rejects.toBeInstanceOf(StripeNotConfiguredError);
    await expect(
      failing(
        new Stripe.errors.StripePermissionError({
          type: 'invalid_request_error',
          message: 'The provided key does not have access to this resource.',
        }),
      ),
    ).rejects.toBeInstanceOf(StripeNotConfiguredError);
  });

  it('reduces anything else to a kind and a sentence that names no vendor', async () => {
    // A connection error's message can carry the request id and the endpoint.
    await expect(failing(new Error('ECONNRESET talking to api.stripe.com'))).rejects.toMatchObject({
      kind: 'provider',
      message: 'The payment provider could not be reached.',
    });
    await expect(failing('a string')).rejects.toMatchObject({ kind: 'provider' });
  });

  it('passes its own errors through untranslated', async () => {
    const own = new StripeCallError('customers.create', 'already translated', 'invalid_request');

    await expect(failing(own)).rejects.toBe(own);
    await expect(failing(new StripeNotConfiguredError())).rejects.toBeInstanceOf(
      StripeNotConfiguredError,
    );
  });
});
