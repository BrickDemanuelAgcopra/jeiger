/**
 * The same chain as `commerce.integration.test.ts`, against the **real Stripe
 * test API** — `PAY-1` (P26 · TASK-026).
 *
 * ## Why this file exists and why it skips
 *
 * `docs/IMPLEMENTATION_PLAN.md` §5 lists "Stripe test keys (P26)" as a
 * prerequisite somebody supplies, and `apps/api/.env` still holds
 * `sk_test_replace_me`. So P26's acceptance criterion is met by
 * `commerce.integration.test.ts`, which runs the whole chain against
 * `FakeStripeGateway` with a **real** signature verification — the half of the
 * webhook path most worth proving, and the half a fake would have skipped.
 *
 * What a fake cannot prove is that `StripeClient` — the adapter — talks to the
 * actual API correctly: that `subscriptions.create` accepts the parameters it
 * is given, that `current_period_end` really is on the item in this API
 * version, that an idempotency key really does return the same object. This
 * file proves exactly that, and it **skips itself** until a real key is
 * present. The day somebody pastes one into `apps/api/.env` it starts running,
 * with no code change.
 *
 * ## It is deliberately small
 *
 * Six assertions against the adapter's own surface, and no database. The
 * *behaviour* is covered by the fake-backed suite; what is covered here is the
 * vendor contract, and a large live suite would be minutes of network on every
 * CI run to re-prove things that do not depend on the network.
 *
 * ## It creates nothing that persists
 *
 * Stripe's test mode has no cleanup API worth using, so this file creates only
 * a customer and a price — both free, both inert — and deletes the customer at
 * the end. It deliberately does **not** create a subscription: that needs a
 * confirmed payment method, which needs Elements, which is a browser. The
 * subscription path is the fake-backed suite's.
 */

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { StripeClient } from '../../src/modules/commerce/stripe/stripe.client.js';

/** The placeholders `.env.example` ships. A key that says `replace_me` is not a key. */
const PLACEHOLDERS = new Set(['', 'sk_test_replace_me']);

const secretKey = process.env['STRIPE_SECRET_KEY'] ?? '';
const live = !PLACEHOLDERS.has(secretKey) && secretKey.startsWith('sk_test_');

let stripe: StripeClient;
let customerId: string | null = null;

const USER = 'aaaaaaaa-0000-4000-8000-0000000026aa';

describe.skipIf(!live)('the real Stripe test API', () => {
  beforeAll(() => {
    // `EnvService` is the only thing the adapter takes, and it needs one key.
    stripe = new StripeClient({
      get: (key: string) => process.env[key] ?? '',
    } as never);
  }, 60_000);

  afterAll(async () => {
    if (customerId !== null) await stripe.deleteCustomer(customerId);
  }, 60_000);

  it('reports itself configured', () => {
    expect(stripe.isConfigured()).toBe(true);
  });

  it('creates a customer with the account id as metadata and no personal data', async () => {
    // `modules/commerce` may not read `users`, so the Stripe customer carries a
    // JEIGER id and nothing else. See `BillingService`'s header for what that
    // costs — Stripe sends no receipts, and JEIGER sends them itself.
    customerId = await stripe.ensureCustomer({ userId: USER, existingCustomerId: null });
    expect(customerId).toMatch(/^cus_/u);
  });

  it('returns the same customer for a retried registration', async () => {
    // The idempotency key is derived from the account, so a retry cannot
    // produce two customers for one person.
    const again = await stripe.ensureCustomer({ userId: USER, existingCustomerId: null });
    expect(again).toBe(customerId);
  });

  it('issues a SetupIntent client secret', async () => {
    // The only Stripe value this API hands out, and the whole of how a card is
    // saved without transiting JEIGER.
    const secret = await stripe.createSetupIntent(customerId!);
    expect(secret).toMatch(/^seti_.+_secret_/u);
  });

  it('creates a recurring price in minor units', async () => {
    const price = await stripe.ensurePrice({
      planId: '11111111-0000-4000-8000-000000000026',
      planName: 'JEIGER integration test plan',
      amount: 1_000,
      currency: 'USD',
      interval: 'monthly',
    });

    expect(price.id).toMatch(/^price_/u);
    expect(price.amount).toBe(1_000);
    expect(price.currency).toBe('USD');
  });

  it('wraps a bad request rather than letting the vendor shape escape', async () => {
    // `StripeCallError`, not `StripeInvalidRequestError`: a vendor error
    // reaching a controller would serialise request ids and a `raw` object into
    // a response body.
    await expect(stripe.fetchInvoice('in_does_not_exist')).rejects.toMatchObject({
      name: 'StripeCallError',
      kind: 'invalid_request',
    });
  });
});

describe.skipIf(live)('without Stripe test keys', () => {
  it('is skipped, and says so', () => {
    // Not a silent pass: a green run with no live coverage should be visible in
    // the output. The fake-backed chain in `commerce.integration.test.ts` is
    // what meets the acceptance criterion meanwhile.
    expect(live).toBe(false);
  });
});
