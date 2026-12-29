/**
 * The commerce vocabulary — `PAY-1`, `PLAN-3`, `MON-5` (P26 · TASK-026).
 *
 * TASK-026's third acceptance criterion, **"ledger invariant test"**, in its
 * pure form: {@link ledgerViolations} is the statement of what must be true of
 * a `transactions` row and its refunds, and this file enumerates every way it
 * can be false. The *enforced* half — the CHECK constraints and the
 * immutability trigger — is asserted against a real PostgreSQL in
 * `apps/api/test/integration/commerce.integration.test.ts`; both exist for the
 * reason the function's own comment gives, that a constraint says "no" and a
 * sweep says "here is the row that is wrong".
 *
 * The Stripe → JEIGER status translation is here too, because it is the one
 * place a wrong answer silently grants or withholds a paid capability.
 */

import { describe, expect, it } from 'vitest';

import {
  applyCoupon,
  canTransitionTransaction,
  CancelSubscriptionInputSchema,
  COMMERCE_SURFACES,
  connectStatusOf,
  CouponInputSchema,
  FRAUD_ALERT_EVENT_PREFIXES,
  isHandledStripeEvent,
  LedgerEntryInputSchema,
  ledgerViolations,
  listingAddOnPlanIds,
  ListingPlansSchema,
  ProviderSubscriptionStateSchema,
  refundedStatusFor,
  subscriptionStatusFromStripe,
  TRANSACTION_STATUSES,
  TRANSACTION_TRANSITIONS,
  TRANSACTION_TYPES,
  type Transaction,
} from '../src/commerce.js';
import { subscriptionEntitles } from '../src/plans.js';

const PARENT = '00000000-0000-4000-8000-000000000001';
const CHILD = '00000000-0000-4000-8000-000000000002';
const USER = '00000000-0000-4000-8000-0000000000aa';

function transaction(overrides: Partial<Transaction> = {}): Transaction {
  return {
    id: PARENT,
    type: 'subscription',
    payerId: USER,
    payeeId: null,
    eventId: null,
    giftId: null,
    amount: 1_000,
    feeAmount: 0,
    taxAmount: 0,
    refundedAmount: 0,
    currency: 'USD',
    stream: 'subscription_consumer',
    surface: 'checkout',
    region: 'US',
    planId: null,
    provider: 'stripe',
    providerRef: 'pi_test',
    status: 'succeeded',
    parentTransactionId: null,
    feeScheduleId: null,
    partnerId: null,
    brandId: null,
    createdAt: '2026-06-01T00:00:00.000Z',
    updatedAt: '2026-06-01T00:00:00.000Z',
    ...overrides,
  };
}

describe('the ledger', () => {
  it('accepts a well-formed charge with no refunds', () => {
    expect(ledgerViolations(transaction())).toEqual([]);
  });

  it('refuses a fee larger than the amount it is taken from', () => {
    const violations = ledgerViolations(transaction({ amount: 100, feeAmount: 101 }));
    expect(violations.map((entry) => entry.rule)).toContain('fee_within_amount');
  });

  it('refuses a negative amount, fee or tax', () => {
    expect(ledgerViolations(transaction({ amount: -1 })).map((v) => v.rule)).toContain(
      'amount_non_negative',
    );
    expect(ledgerViolations(transaction({ feeAmount: -1 })).map((v) => v.rule)).toContain(
      'fee_non_negative',
    );
    expect(ledgerViolations(transaction({ taxAmount: -1 })).map((v) => v.rule)).toContain(
      'tax_non_negative',
    );
  });

  it('requires a reversal to name its parent and forbids anything else from having one', () => {
    // Rule 4: a refund is a new row pointing at the old one, never an edit.
    expect(
      ledgerViolations(transaction({ type: 'refund', parentTransactionId: null })).map(
        (v) => v.rule,
      ),
    ).toContain('reversal_names_parent');
    expect(
      ledgerViolations(transaction({ type: 'subscription', parentTransactionId: PARENT })).map(
        (v) => v.rule,
      ),
    ).toContain('reversal_names_parent');
  });

  it('refuses refunds totalling more than the parent', () => {
    // The invariant that matters most: money cannot be returned twice.
    const violations = ledgerViolations(transaction({ amount: 1_000, refundedAmount: 1_200 }), [
      transaction({ id: CHILD, type: 'refund', amount: 1_200, parentTransactionId: PARENT }),
    ]);
    expect(violations.map((entry) => entry.rule)).toContain('refunds_within_amount');
  });

  it('ignores a failed refund when totalling, so a retry is not double-counted', () => {
    // A refund that failed moved no money. Counting it would exhaust the
    // parent's balance and make the retry impossible.
    const violations = ledgerViolations(transaction({ amount: 1_000, refundedAmount: 1_000 }), [
      transaction({
        id: CHILD,
        type: 'refund',
        amount: 1_000,
        status: 'failed',
        parentTransactionId: PARENT,
      }),
      transaction({
        id: '00000000-0000-4000-8000-000000000003',
        type: 'refund',
        amount: 1_000,
        status: 'succeeded',
        parentTransactionId: PARENT,
      }),
    ]);
    expect(violations.map((entry) => entry.rule)).not.toContain('refunds_within_amount');
  });

  it('refuses a child in another currency', () => {
    const violations = ledgerViolations(transaction(), [
      transaction({
        id: CHILD,
        type: 'refund',
        currency: 'EUR',
        amount: 10,
        parentTransactionId: PARENT,
      }),
    ]);
    expect(violations.map((entry) => entry.rule)).toContain('currency_matches_parent');
  });

  it('refuses a child pointing somewhere else', () => {
    const violations = ledgerViolations(transaction(), [
      transaction({ id: CHILD, type: 'refund', amount: 10, parentTransactionId: CHILD }),
    ]);
    expect(violations.map((entry) => entry.rule)).toContain('child_points_at_parent');
  });

  it('requires the parent status to match how much has come back', () => {
    const violations = ledgerViolations(
      transaction({ amount: 1_000, refundedAmount: 400, status: 'refunded' }),
      [transaction({ id: CHILD, type: 'refund', amount: 400, parentTransactionId: PARENT })],
    );
    expect(violations.map((entry) => entry.rule)).toContain('refund_status_matches');
  });

  it('lands on `refunded` when a full refund arrives in two parts', () => {
    // The boundary that gets written wrong. Two partial refunds totalling the
    // whole amount must not leave the row `partially_refunded` for ever.
    expect(refundedStatusFor(1_000, 0)).toBe('succeeded');
    expect(refundedStatusFor(1_000, 400)).toBe('partially_refunded');
    expect(refundedStatusFor(1_000, 1_000)).toBe('refunded');
    expect(refundedStatusFor(1_000, 1_200)).toBe('refunded');
  });

  it('rejects a ledger entry whose fee exceeds its amount at the schema boundary too', () => {
    const parsed = LedgerEntryInputSchema.safeParse({
      type: 'subscription',
      amount: 100,
      feeAmount: 500,
      currency: 'USD',
      surface: 'checkout',
      provider: 'stripe',
      status: 'succeeded',
    });
    expect(parsed.success).toBe(false);
  });
});

describe('the transaction state machine', () => {
  it('is total — every status has a (possibly empty) transition list', () => {
    for (const status of TRANSACTION_STATUSES) {
      expect(TRANSACTION_TRANSITIONS[status]).toBeDefined();
    }
  });

  it('never transitions to a status that is not in the vocabulary', () => {
    for (const targets of Object.values(TRANSACTION_TRANSITIONS)) {
      for (const target of targets) {
        expect(TRANSACTION_STATUSES).toContain(target);
      }
    }
  });

  it('makes a failed charge terminal, so a dunning retry is a new row', () => {
    // Otherwise attempt three would overwrite the evidence of attempts one and
    // two, and "why did this subscription lapse" would have one row to read.
    expect(TRANSACTION_TRANSITIONS.failed).toEqual([]);
    expect(canTransitionTransaction('failed', 'succeeded')).toBe(false);
  });

  it('lets a won dispute leave the original charge standing', () => {
    expect(canTransitionTransaction('disputed', 'succeeded')).toBe(true);
    expect(canTransitionTransaction('disputed', 'reversed')).toBe(true);
  });

  it('lets nothing out of `refunded` or `reversed`', () => {
    expect(TRANSACTION_TRANSITIONS.refunded).toEqual([]);
    expect(TRANSACTION_TRANSITIONS.reversed).toEqual([]);
  });

  it('names every type and surface exactly once', () => {
    expect(new Set(TRANSACTION_TYPES).size).toBe(TRANSACTION_TYPES.length);
    expect(new Set(COMMERCE_SURFACES).size).toBe(COMMERCE_SURFACES.length);
  });
});

describe('subscriptionStatusFromStripe', () => {
  const now = new Date('2026-06-01T00:00:00.000Z');
  const later = new Date('2026-06-10T00:00:00.000Z');
  const earlier = new Date('2026-05-20T00:00:00.000Z');

  it('maps the statuses that entitle', () => {
    expect(subscriptionStatusFromStripe('active', { now })).toBe('active');
    expect(subscriptionStatusFromStripe('trialing', { now })).toBe('trialing');
  });

  it('puts a failed renewal in `grace` while the plan says so and `past_due` after', () => {
    // Feature map §29's "grace period", which is the whole reason the function
    // takes a window rather than being a lookup table.
    expect(subscriptionStatusFromStripe('past_due', { now, graceEndsAt: later })).toBe('grace');
    expect(subscriptionStatusFromStripe('past_due', { now, graceEndsAt: earlier })).toBe(
      'past_due',
    );
    expect(subscriptionStatusFromStripe('past_due', { now, graceEndsAt: null })).toBe('past_due');
    expect(subscriptionStatusFromStripe('unpaid', { now, graceEndsAt: later })).toBe('grace');
  });

  it('keeps a snoozed subscription entitled — "snooze keeps subscription"', () => {
    expect(subscriptionStatusFromStripe('paused', { now })).toBe('grace');
    expect(subscriptionEntitles(subscriptionStatusFromStripe('paused', { now }))).toBe(true);
  });

  it('refuses to entitle an incomplete or unknown subscription', () => {
    // A status this code has never seen must not grant a capability. Stripe
    // adds statuses; a default of `active` would hand out paid features on the
    // strength of a word from a future API version.
    expect(subscriptionEntitles(subscriptionStatusFromStripe('incomplete', { now }))).toBe(false);
    expect(subscriptionStatusFromStripe('incomplete_expired', { now })).toBe('expired');
    expect(subscriptionEntitles(subscriptionStatusFromStripe('something_new', { now }))).toBe(
      false,
    );
  });

  it('maps a cancellation to `cancelled`, which does not entitle', () => {
    expect(subscriptionStatusFromStripe('canceled', { now })).toBe('cancelled');
    expect(subscriptionEntitles('cancelled')).toBe(false);
  });
});

describe('cancellation', () => {
  it('requires a comment when the reason is `other`', () => {
    // Otherwise `PLAN-3`'s "cancellation reasons" records a bucket that says
    // nothing, which is the bucket most people pick.
    expect(CancelSubscriptionInputSchema.safeParse({ reason: 'other' }).success).toBe(false);
    expect(
      CancelSubscriptionInputSchema.safeParse({ reason: 'other', comment: 'Moving abroad' })
        .success,
    ).toBe(true);
    expect(CancelSubscriptionInputSchema.safeParse({ reason: 'too_expensive' }).success).toBe(true);
  });

  it('defaults to end-of-period rather than immediate', () => {
    const parsed = CancelSubscriptionInputSchema.parse({ reason: 'not_using' });
    expect(parsed.immediate).toBe(false);
  });
});

describe('coupons', () => {
  it('floors a discount at zero rather than producing a credit', () => {
    // A negative charge would be a credit, and a credit is an `adjustment`
    // somebody authorised — not a rounding consequence.
    expect(applyCoupon({ kind: 'fixed', value: 5_000 }, 1_000)).toBe(0);
  });

  it('rounds the discount in the customer’s favour', () => {
    // 33% of 1 000 is 330. 33.33% (3 333 bps) of 1 000 is 333.3 → 333 off.
    expect(applyCoupon({ kind: 'pct', value: 3_300 }, 1_000)).toBe(670);
    expect(applyCoupon({ kind: 'pct', value: 3_333 }, 1_000)).toBe(667);
    expect(applyCoupon({ kind: 'pct', value: 10_000 }, 1_000)).toBe(0);
    expect(applyCoupon({ kind: 'pct', value: 0 }, 1_000)).toBe(1_000);
  });

  it('refuses a non-integer or negative base', () => {
    expect(() => applyCoupon({ kind: 'pct', value: 100 }, -1)).toThrow(RangeError);
  });

  it('pairs a currency with `fixed` and forbids it on `pct`', () => {
    const base = { code: 'WELCOME', name: 'Welcome', duration: 'once' as const };
    expect(CouponInputSchema.safeParse({ ...base, kind: 'fixed', value: 500 }).success).toBe(false);
    expect(
      CouponInputSchema.safeParse({ ...base, kind: 'fixed', value: 500, currency: 'USD' }).success,
    ).toBe(true);
    expect(
      CouponInputSchema.safeParse({ ...base, kind: 'pct', value: 2_000, currency: 'USD' }).success,
    ).toBe(false);
  });

  it('refuses a percentage discount above 100%', () => {
    expect(
      CouponInputSchema.safeParse({
        code: 'TOOMUCH',
        name: 'Too much',
        duration: 'once',
        kind: 'pct',
        value: 10_001,
      }).success,
    ).toBe(false);
  });

  it('pairs `durationInPeriods` with `repeating` alone', () => {
    const base = { code: 'HALFYEAR', name: 'Half year', kind: 'pct' as const, value: 2_000 };
    expect(CouponInputSchema.safeParse({ ...base, duration: 'repeating' }).success).toBe(false);
    expect(
      CouponInputSchema.safeParse({ ...base, duration: 'repeating', durationInPeriods: 6 }).success,
    ).toBe(true);
    expect(
      CouponInputSchema.safeParse({ ...base, duration: 'forever', durationInPeriods: 6 }).success,
    ).toBe(false);
  });
});

describe('Stripe Connect', () => {
  it('reads a status off the three independent booleans', () => {
    // Stripe has no single status: an account can take money before it can
    // receive it.
    const base = {
      detailsSubmitted: true,
      chargesEnabled: true,
      payoutsEnabled: true,
      currentlyDue: [],
    };
    expect(connectStatusOf(base)).toBe('enabled');
    expect(connectStatusOf({ ...base, detailsSubmitted: false })).toBe('pending');
    expect(connectStatusOf({ ...base, payoutsEnabled: false, currentlyDue: ['tos'] })).toBe(
      'restricted',
    );
    expect(connectStatusOf({ ...base, payoutsEnabled: false })).toBe('disabled');
  });
});

describe('webhook routing', () => {
  it('handles every family the P26 prompt names', () => {
    for (const type of [
      'invoice.paid',
      'invoice.payment_failed',
      'customer.subscription.updated',
      'customer.subscription.deleted',
      'payment_intent.succeeded',
      'payment_intent.payment_failed',
      'charge.dispute.created',
      'charge.dispute.closed',
      'account.updated',
    ]) {
      expect(isHandledStripeEvent(type)).toBe(true);
    }
  });

  it('handles the two families the finance console needs beyond the prompt', () => {
    expect(isHandledStripeEvent('payout.paid')).toBe(true);
    expect(isHandledStripeEvent('radar.early_fraud_warning.created')).toBe(true);
  });

  it('ignores anything else rather than failing on it', () => {
    // Stripe sends what the endpoint is subscribed to; an unexpected type is a
    // dashboard misconfiguration, not a bug.
    expect(isHandledStripeEvent('customer.created')).toBe(false);
    expect(isHandledStripeEvent('checkout.session.completed')).toBe(false);
  });

  it('builds the fraud-alert read model from prefixes the router already handles', () => {
    for (const prefix of FRAUD_ALERT_EVENT_PREFIXES) {
      expect(isHandledStripeEvent(`${prefix}anything`)).toBe(true);
    }
  });
});

/** One plan as `listingAddOnPlanIds` reads it: active, business, naming no add-ons. */
function plan(id: string, extra: object = {}) {
  return {
    id,
    audience: 'business',
    status: 'active',
    isDefault: false,
    addons: [] as string[],
    ...extra,
  };
}

describe('plans bought for one listing (TASK-324)', () => {
  it('names the active plans an active plan of the audience lists, sorted, never the default', () => {
    const plans = [
      plan('free', { isDefault: true, addons: ['b', 'a', 'free', 'retired', 'c-consumer'] }),
      plan('a'),
      plan('b'),
      plan('unlisted'),
      plan('retired', { status: 'retired' }),
      plan('c-consumer', { audience: 'consumer' }),
      // Named only by a plan that is off sale, or by another audience's plan.
      plan('old', { status: 'retired', addons: ['orphan'] }),
      plan('orphan'),
      plan('consumer-base', { audience: 'consumer', addons: ['unlisted'] }),
    ];
    expect(listingAddOnPlanIds(plans, 'business')).toEqual(['a', 'b']);
    expect(listingAddOnPlanIds(plans, 'organizer')).toEqual([]);
    expect(listingAddOnPlanIds([], 'business')).toEqual([]);
  });

  it('lets a projection name a listing or none, and keeps the listing read strict', () => {
    const state = {
      userId: '11111111-1111-4111-8111-111111111111',
      planId: '22222222-2222-4222-8222-222222222222',
      status: 'active',
      renewsAt: null,
      endsAt: null,
      store: 'web',
      externalId: 'sub_1',
    };
    expect(ProviderSubscriptionStateSchema.safeParse(state).success).toBe(true);
    expect(ProviderSubscriptionStateSchema.safeParse({ ...state, businessId: null }).success).toBe(
      true,
    );
    expect(
      ProviderSubscriptionStateSchema.safeParse({ ...state, businessId: 'not-an-id' }).success,
    ).toBe(false);
    expect(ListingPlansSchema.safeParse({ addOnPlanIds: [], held: [], payer: 'x' }).success).toBe(
      false,
    );
  });
});
