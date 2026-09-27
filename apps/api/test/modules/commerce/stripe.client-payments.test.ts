/**
 * `StripeClient`'s one-off money calls (P76 gifts, P77 settlements, TASK-092f
 * seats): PaymentIntents, transfers, and the few conditional fields and
 * fallbacks `stripe.client.test.ts` does not reach — what is sent for each
 * optional argument, what comes back when Stripe omits a field, and the card
 * error's intent and code surviving translation.
 *
 * The SDK is replaced the way that file explains: the private field, after
 * construction.
 */

import { Stripe } from 'stripe';
import { describe, expect, it } from 'vitest';

import { StripeClient } from '../../../src/modules/commerce/stripe/stripe.client.js';

const env = (): never => ({ get: () => 'sk_test_51abcdefghijklmnop' }) as never;

function clientWith(sdk: Record<string, Record<string, (...args: unknown[]) => unknown>>): {
  client: StripeClient;
  calls: { method: string; args: unknown[] }[];
} {
  const calls: { method: string; args: unknown[] }[] = [];
  const wrapped: Record<string, Record<string, unknown>> = {};
  for (const [resource, methods] of Object.entries(sdk)) {
    wrapped[resource] = {};
    for (const [name, fn] of Object.entries(methods)) {
      wrapped[resource][name] = async (...args: unknown[]) => {
        calls.push({ method: `${resource}.${name}`, args });
        return fn(...args);
      };
    }
  }
  const client = new StripeClient(env());
  (client as unknown as { stripe: unknown }).stripe = wrapped;
  return { client, calls };
}

const intent = { id: 'pi_1', status: 'succeeded', client_secret: 'pi_1_secret', amount: 500 };

describe('PaymentIntents', () => {
  it('creates a guest intent the browser confirms: no customer, no method, no metadata', async () => {
    const { client, calls } = clientWith({ paymentIntents: { create: () => intent } });

    expect(await client.createPaymentIntent({ amount: 500, currency: 'GBP' })).toEqual({
      id: 'pi_1',
      status: 'succeeded',
      clientSecret: 'pi_1_secret',
      amount: 500,
    });
    expect(calls[0]?.args).toEqual([
      {
        amount: 500,
        currency: 'gbp',
        automatic_payment_methods: { enabled: true, allow_redirects: 'never' },
      },
      {},
    ]);
  });

  it('confirms a saved method at once, off-session when asked, with the idempotency key', async () => {
    const { client, calls } = clientWith({ paymentIntents: { create: () => intent } });

    await client.createPaymentIntent({
      customerId: 'cus_1',
      amount: 500,
      currency: 'EUR',
      paymentMethodId: 'pm_1',
      offSession: true,
      metadata: { settlement_id: 's1' },
      idempotencyKey: 'charge:s1',
    });
    await client.createPaymentIntent({
      amount: 500,
      currency: 'EUR',
      paymentMethodId: 'pm_1',
      offSession: false,
    });

    expect(calls[0]?.args).toEqual([
      {
        amount: 500,
        currency: 'eur',
        customer: 'cus_1',
        automatic_payment_methods: { enabled: true, allow_redirects: 'never' },
        payment_method: 'pm_1',
        confirm: true,
        off_session: true,
        metadata: { settlement_id: 's1' },
      },
      { idempotencyKey: 'charge:s1' },
    ]);
    expect(calls[1]?.args[0]).not.toHaveProperty('off_session');
    expect(calls[1]?.args[0]).toMatchObject({ confirm: true });
  });

  it('retrieves, confirms and cancels an intent', async () => {
    const { client, calls } = clientWith({
      paymentIntents: {
        retrieve: () => intent,
        confirm: () => ({ ...intent, status: 'processing' }),
        cancel: () => ({ ...intent, status: 'canceled', client_secret: null }),
      },
    });

    expect((await client.retrievePaymentIntent('pi_1')).status).toBe('succeeded');
    expect(
      (
        await client.confirmPaymentIntent({
          paymentIntentId: 'pi_1',
          paymentMethodId: 'pm_1',
          offSession: true,
          idempotencyKey: 'confirm:1',
        })
      ).status,
    ).toBe('processing');
    await client.confirmPaymentIntent({
      paymentIntentId: 'pi_1',
      paymentMethodId: 'pm_1',
      offSession: false,
    });
    expect(await client.cancelPaymentIntent('pi_1')).toMatchObject({
      status: 'canceled',
      clientSecret: null,
    });

    expect(calls.map((call) => ([call.method] as unknown[]).concat(call.args))).toEqual([
      ['paymentIntents.retrieve', 'pi_1'],
      [
        'paymentIntents.confirm',
        'pi_1',
        { payment_method: 'pm_1', off_session: true },
        { idempotencyKey: 'confirm:1' },
      ],
      ['paymentIntents.confirm', 'pi_1', { payment_method: 'pm_1', off_session: false }, {}],
      ['paymentIntents.cancel', 'pi_1', { cancellation_reason: 'abandoned' }],
    ]);
  });

  it('keeps the intent and the error code a declined off-session charge carries', async () => {
    const { client } = clientWith({
      paymentIntents: {
        create: () => {
          throw new Stripe.errors.StripeCardError({
            type: 'card_error',
            message: 'Authentication required.',
            code: 'authentication_required',
            decline_code: 'authentication_required',
            payment_intent: { id: 'pi_left' },
          } as never);
        },
      },
    });

    await expect(
      client.createPaymentIntent({
        amount: 500,
        currency: 'GBP',
        paymentMethodId: 'pm_1',
        offSession: true,
      }),
    ).rejects.toMatchObject({
      kind: 'card_declined',
      operation: 'paymentIntents.create',
      details: { paymentIntentId: 'pi_left', code: 'authentication_required' },
    });
  });
});

describe('transfers', () => {
  it('sends the optional group and metadata and reads a string destination', async () => {
    const { client, calls } = clientWith({
      transfers: {
        create: () => ({ id: 'tr_1', amount: 900, currency: 'gbp', destination: 'acct_1' }),
      },
    });

    expect(
      await client.createTransfer({
        destination: 'acct_1',
        amount: 900,
        currency: 'GBP',
        transferGroup: 'gift:1',
        metadata: { gift_id: '1' },
        idempotencyKey: 'gift-payout:1',
      }),
    ).toEqual({ id: 'tr_1', amount: 900, currency: 'GBP', destination: 'acct_1' });
    expect(calls[0]?.args).toEqual([
      {
        amount: 900,
        currency: 'gbp',
        destination: 'acct_1',
        transfer_group: 'gift:1',
        metadata: { gift_id: '1' },
      },
      { idempotencyKey: 'gift-payout:1' },
    ]);
  });

  it('reads an expanded destination, and falls back to the asked one when Stripe names none', async () => {
    const answers = [
      { id: 'tr_2', amount: 1, currency: 'eur', destination: { id: 'acct_x' } },
      { id: 'tr_3', amount: 1, currency: 'eur', destination: null },
    ];
    const { client, calls } = clientWith({ transfers: { create: () => answers.shift() } });

    const expanded = await client.createTransfer({
      destination: 'acct_2',
      amount: 1,
      currency: 'EUR',
    });
    const missing = await client.createTransfer({
      destination: 'acct_2',
      amount: 1,
      currency: 'EUR',
    });

    expect(expanded.destination).toBe('acct_x');
    expect(missing.destination).toBe('acct_2');
    expect(calls[0]?.args).toEqual([{ amount: 1, currency: 'eur', destination: 'acct_2' }, {}]);
  });
});

describe('fallbacks on what Stripe leaves out', () => {
  it('takes the asked amount when a price comes back without one', async () => {
    const { client } = clientWith({
      prices: { create: () => ({ id: 'price_1', unit_amount: null, currency: 'usd' }) },
    });

    expect(
      await client.ensurePrice({
        planId: 'p',
        planName: 'Plus',
        amount: 1_299,
        currency: 'USD',
        interval: 'monthly',
      }),
    ).toEqual({ id: 'price_1', amount: 1_299, currency: 'USD' });
  });

  it('reads a refund with no status as pending', async () => {
    const { client } = clientWith({
      refunds: { create: () => ({ id: 're_1', amount: 100, currency: 'gbp', status: null }) },
    });

    expect(await client.refund({ paymentIntentId: 'pi_1' })).toMatchObject({
      status: 'pending',
      currency: 'GBP',
    });
  });

  it('sends a quantity on a new subscription line only when one is given', async () => {
    const subscription = {
      id: 'sub_1',
      customer: { id: 'cus_1' },
      status: 'active',
      items: { data: [] },
      trial_end: null,
      cancel_at_period_end: false,
      currency: 'eur',
      latest_invoice: { id: undefined },
    };
    const { client, calls } = clientWith({ subscriptions: { create: () => subscription } });

    const created = await client.createSubscription({
      customerId: 'cus_1',
      priceId: 'price_1',
      quantity: 3,
    });

    expect(calls[0]?.args[0]).toMatchObject({ items: [{ price: 'price_1', quantity: 3 }] });
    expect(created).toMatchObject({
      customerId: 'cus_1',
      currentPeriodStart: null,
      currentPeriodEnd: null,
      latestInvoiceId: null,
    });
  });

  it('refuses to re-quantify a subscription that has no line', async () => {
    const { client, calls } = clientWith({
      subscriptions: { retrieve: () => ({ items: { data: [] } }), update: () => ({}) },
    });

    await expect(
      client.setSubscriptionQuantity({
        subscriptionId: 'sub_1',
        quantity: 2,
        prorationBehavior: 'none',
      }),
    ).rejects.toMatchObject({ kind: 'invalid_request', operation: 'subscriptions.update' });
    expect(calls.map((call) => call.method)).toEqual(['subscriptions.retrieve']);
  });
});
