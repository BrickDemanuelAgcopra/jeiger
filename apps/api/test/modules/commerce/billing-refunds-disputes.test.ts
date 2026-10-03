/**
 * Three money paths that nothing unit-tested, and the fee store beneath them
 * (`PAY-1`, `PLAN-3`, `MON-1`; PDD §13, feature map §28).
 *
 * `commerce.integration.test.ts` drives these against real PostgreSQL and a fake
 * gateway, which proves the rows land. What it does not reach is the *ordering*
 * and the *refusals*, and in a money path those are the whole design:
 *
 * 1. **Stripe is asked before the ledger is written, everywhere.** A refund
 *    recorded first would leave a `refund` row for money that never moved and a
 *    parent whose `refunded_amount` had already dropped — so a legitimate retry
 *    would be refused as "too large". The same argument runs through
 *    `setDefaultMethod` and `removeMethod`: the vendor first, so a refusal leaves
 *    nothing local moved.
 * 2. **Two doors, two windows.** `billing.refund_window_days` bounds the
 *    self-service path and bounds **nothing** an administrator does, because a
 *    statutory or goodwill refund is precisely the case a window gets in the way
 *    of. `admin_audit` is written only when a person decided — an automatic
 *    reversal has no actor.
 * 3. **A dispute arrives three times, out of order.** `created`, `updated` and
 *    `closed` all describe one dispute and webhooks are not ordered, so the row
 *    is an upsert; a won dispute *releases* the reversal rather than deleting it,
 *    and a dispute for a charge this platform has no row for is recorded as an
 *    orphan rather than dropped.
 */

import { describe, expect, it, vi } from 'vitest';

import {
  BillingRejectedError,
  BillingService,
} from '../../../src/modules/commerce/billing/billing.service.js';
import { RefundService } from '../../../src/modules/commerce/refunds/refund.service.js';
import { DisputeWebhookHandler } from '../../../src/modules/commerce/webhooks/handlers/dispute.handler.js';
import { FeeStore, toContract } from '../../../src/modules/monetization/fees/fee.store.js';

const NOW = Date.parse('2026-06-15T12:00:00.000Z');

const transaction = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  id: 'tx_1',
  amount: 1000,
  refundedAmount: 0,
  status: 'succeeded',
  provider: 'stripe',
  providerRef: 'pi_1',
  createdAt: '2026-06-10T00:00:00.000Z',
  ...over,
});

/*
 * ---------------------------------------------------------------------------
 * Refunds
 * ---------------------------------------------------------------------------
 */

const request = (over: Record<string, unknown> = {}): never =>
  ({
    transactionId: 'tx_1',
    actorId: null,
    surface: 'consumer',
    enforceWindow: false,
    ...over,
  }) as never;

interface Harness {
  readonly service: RefundService;
  readonly refunds: unknown[];
  readonly reversals: Record<string, unknown>[];
  readonly audits: Record<string, unknown>[];
}

const harness = (parts: {
  parent?: Record<string, unknown> | null;
  windowDays?: number;
  configured?: boolean;
  refundStatus?: string;
  refundAmount?: number;
}): Harness => {
  const refunds: unknown[] = [];
  const reversals: Record<string, unknown>[] = [];
  const audits: Record<string, unknown>[] = [];

  const service = new RefundService(
    {
      recordReversal: async (input: Record<string, unknown>) => {
        reversals.push(input);
        return { id: 'tx_refund', ...input };
      },
    } as never,
    {
      findById: async () => (parts.parent === undefined ? transaction() : parts.parent),
    } as never,
    { get: async () => parts.windowDays ?? 14 } as never,
    {
      record: async (entry: Record<string, unknown>) => {
        audits.push(entry);
      },
    } as never,
    {
      isConfigured: () => parts.configured ?? true,
      refund: async (args: unknown) => {
        refunds.push(args);
        return {
          id: 're_1',
          amount: parts.refundAmount ?? 1000,
          currency: 'GBP',
          status: parts.refundStatus ?? 'succeeded',
        };
      },
    } as never,
  );

  return { service, refunds, reversals, audits };
};

describe('refunding a transaction', () => {
  it('404s a transaction that is not there', async () => {
    const { service } = harness({ parent: null });

    await expect(service.refund(request())).rejects.toMatchObject({
      name: 'RefundRejectedError',
      reason: 'not_found',
    });
  });

  it.each(['pending', 'failed', 'refunded', 'disputed', 'reversed'])(
    'refuses to refund a %s transaction',
    async (status) => {
      const { service } = harness({ parent: transaction({ status }) });

      await expect(service.refund(request())).rejects.toMatchObject({
        reason: 'not_refundable',
      });
    },
  );

  it('allows a refund of a partially refunded transaction', async () => {
    const { service, refunds } = harness({
      parent: transaction({ status: 'partially_refunded', refundedAmount: 400 }),
      refundAmount: 600,
    });

    await service.refund(request());

    expect(refunds[0]).toMatchObject({ amount: 600 });
  });

  it('refuses a transaction that was not taken through Stripe', async () => {
    const { service } = harness({ parent: transaction({ provider: 'apple' }) });
    await expect(service.refund(request())).rejects.toMatchObject({ reason: 'not_refundable' });

    const { service: noRef } = harness({ parent: transaction({ providerRef: null }) });
    await expect(noRef.refund(request())).rejects.toMatchObject({ reason: 'not_refundable' });
  });

  it('closes the self-service window after the configured days', async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(NOW);
      // Charged 10 June; a 3-day window closed on the 13th.
      const { service } = harness({ windowDays: 3 });

      await expect(service.refund(request({ enforceWindow: true }))).rejects.toMatchObject({
        reason: 'window_closed',
      });
      await expect(service.refund(request({ enforceWindow: true }))).rejects.toThrow(
        /available for 3 days/,
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps the self-service window open inside it', async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(NOW);
      const { service, refunds } = harness({ windowDays: 14 });

      await service.refund(request({ enforceWindow: true }));

      expect(refunds).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('ignores the window entirely for an administrator', async () => {
    // A statutory or goodwill refund is precisely the case a window gets in the
    // way of, so `permission.refund.issue` is not bounded by it.
    vi.useFakeTimers();
    try {
      vi.setSystemTime(Date.parse('2027-01-01T00:00:00.000Z'));
      const { service, refunds } = harness({ windowDays: 14 });

      await service.refund(request({ actorId: 'admin-1', enforceWindow: false }));

      expect(refunds).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('scopes the window to the region when one is known', async () => {
    // A legal question per market, which is why it is region-scoped rather than
    // a constant.
    const scopes: unknown[] = [];
    const service = new RefundService(
      { recordReversal: async () => ({ id: 'tx_refund' }) } as never,
      { findById: async () => transaction() } as never,
      {
        get: async (_key: string, context: unknown) => {
          scopes.push(context);
          return 365;
        },
      } as never,
      { record: async () => undefined } as never,
      {
        isConfigured: () => true,
        refund: async () => ({ id: 're_1', amount: 1000, currency: 'GBP', status: 'succeeded' }),
      } as never,
    );

    await service.refund(request({ enforceWindow: true, region: 'PT' }));
    await service.refund(request({ enforceWindow: true }));

    expect(scopes).toEqual([{ region: 'PT' }, {}]);
  });

  it('refunds what is left when no amount is given', async () => {
    const { service, refunds } = harness({
      parent: transaction({ refundedAmount: 250 }),
      refundAmount: 750,
    });

    await service.refund(request());

    expect(refunds[0]).toMatchObject({ amount: 750 });
  });

  it('refuses an amount of zero, a negative one, and one over what is left', async () => {
    await Promise.all(
      [0, -100, 1001].map(async (amount) => {
        const { service } = harness({});

        await expect(service.refund(request({ amount })), String(amount)).rejects.toMatchObject({
          reason: 'too_large',
        });
      }),
    );
  });

  it('refuses when the deployment has no Stripe credentials', async () => {
    const { service } = harness({ configured: false });

    await expect(service.refund(request())).rejects.toMatchObject({ reason: 'not_configured' });
  });

  it('derives an idempotency key that includes the amount', async () => {
    // Two *different* partial refunds of one charge are legitimate, so the
    // amount has to be in the key — and a double-clicked button still cannot
    // refund twice.
    const { service, refunds } = harness({ refundAmount: 400 });

    await service.refund(request({ amount: 400 }));

    expect(refunds[0]).toMatchObject({ idempotencyKey: 'refund:tx_1:400' });
  });

  it('prefers an idempotency key the caller supplied', async () => {
    const { service, refunds } = harness({});

    await service.refund(request({ idempotencyKey: 'settlement:unwind:ev_1' }));

    expect(refunds[0]).toMatchObject({ idempotencyKey: 'settlement:unwind:ev_1' });
  });

  it('passes a reason to Stripe and into the ledger metadata', async () => {
    const { service, refunds, reversals } = harness({});

    await service.refund(request({ reason: 'fraudulent' }));

    expect(refunds[0]).toMatchObject({ reason: 'fraudulent' });
    expect(reversals[0]).toMatchObject({ metadata: { reason: 'fraudulent' } });
  });

  it('omits the reason from both when none was given', async () => {
    const { service, refunds, reversals } = harness({});

    await service.refund(request());

    expect(refunds[0]).not.toHaveProperty('reason');
    expect(reversals[0]?.['metadata']).toEqual({});
  });

  it('records what Stripe answered, not what was asked for', async () => {
    const { service, reversals } = harness({ refundAmount: 999 });

    await service.refund(request({ amount: 1000 }));

    expect(reversals[0]).toMatchObject({
      parentTransactionId: 'tx_1',
      type: 'refund',
      amount: 999,
      provider: 'stripe',
      providerRef: 're_1',
      surface: 'consumer',
    });
  });

  it('maps anything that is not `succeeded` to `pending`', async () => {
    // The safe direction: a reversal counted against the parent can be released
    // by a later `failed`, while one that was not counted could be issued twice.
    await Promise.all(
      (
        [
          ['succeeded', 'succeeded'],
          ['pending', 'pending'],
          ['failed', 'pending'],
          ['canceled', 'pending'],
          ['requires_action', 'pending'],
        ] as const
      ).map(async ([stripeStatus, recorded]) => {
        const { service, reversals } = harness({ refundStatus: stripeStatus });

        await service.refund(request());

        expect(reversals[0]?.['status'], stripeStatus).toBe(recorded);
      }),
    );
  });

  it('audits only when a person decided', async () => {
    const { service, audits } = harness({});
    await service.refund(request({ actorId: null }));
    expect(audits).toEqual([]);

    const { service: byAdmin, audits: recorded } = harness({
      parent: transaction({ refundedAmount: 100, status: 'partially_refunded' }),
      refundAmount: 900,
    });
    await byAdmin.refund(request({ actorId: 'admin-1', reason: 'duplicate' }));

    expect(recorded[0]).toMatchObject({
      actorId: 'admin-1',
      action: 'transaction.refund',
      entityType: 'transaction',
      entityId: 'tx_1',
      before: { status: 'partially_refunded', refundedAmount: 100 },
      after: { refundId: 'tx_refund', amount: 900, reason: 'duplicate' },
    });
  });

  it('records a null reason in the audit when none was given', async () => {
    const { service, audits } = harness({});

    await service.refund(request({ actorId: 'admin-1' }));

    expect((audits[0]?.['after'] as { reason: unknown } | undefined)?.reason).toBeNull();
  });
});

/*
 * ---------------------------------------------------------------------------
 * Billing profiles and payment methods
 * ---------------------------------------------------------------------------
 */

const profileRow = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  userId: 'u1',
  stripeCustomerId: null,
  defaultPaymentMethodId: null,
  country: 'GB',
  currency: 'GBP',
  taxId: null,
  createdAt: new Date('2026-01-01T00:00:00.000Z'),
  updatedAt: new Date('2026-01-02T00:00:00.000Z'),
  ...over,
});

const methodRow = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  id: 'pm_row_1',
  userId: 'u1',
  stripePaymentMethodId: 'pm_1',
  kind: 'card',
  brand: 'visa',
  last4: '4242',
  expMonth: 12,
  expYear: 2030,
  isDefault: false,
  createdAt: new Date('2026-01-01T00:00:00.000Z'),
  ...over,
});

describe('billing', () => {
  const serviceWith = (parts: {
    store?: Record<string, unknown>;
    config?: Record<string, unknown>;
    stripe?: Record<string, unknown>;
    restricted?: boolean;
  }): BillingService =>
    new BillingService(
      {
        findProfile: async () => null,
        ensureProfile: async () => profileRow(),
        setCustomerId: async () => undefined,
        updateProfile: async () => undefined,
        listMethods: async () => [],
        upsertMethod: async (input: Record<string, unknown>) => methodRow(input),
        deleteMethod: async () => undefined,
        findMethod: async () => null,
        setDefaultMethod: async () => undefined,
        ...parts.store,
      } as never,
      { get: async () => 'GBP', ...parts.config } as never,
      {
        isConfigured: () => true,
        ensureCustomer: async () => 'cus_new',
        createSetupIntent: async () => 'seti_secret',
        listPaymentMethods: async () => [],
        setDefaultPaymentMethod: async () => undefined,
        detachPaymentMethod: async () => undefined,
        ...parts.stripe,
      } as never,
      { isRestricted: async () => parts.restricted ?? false } as never,
    );

  it('returns an existing profile without touching config', async () => {
    let configRead = false;
    const service = serviceWith({
      store: { findProfile: async () => profileRow({ stripeCustomerId: 'cus_1' }) },
      config: {
        get: async () => {
          configRead = true;
          return 'USD';
        },
      },
    });

    expect(await service.profileFor('u1', 'PT')).toMatchObject({
      userId: 'u1',
      stripeCustomerId: 'cus_1',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-02T00:00:00.000Z',
    });
    expect(configRead).toBe(false);
  });

  it('creates a profile with the region as the initial country and currency', async () => {
    const created: unknown[] = [];
    const scopes: unknown[] = [];
    const service = serviceWith({
      store: {
        findProfile: async () => null,
        ensureProfile: async (_id: string, input: unknown) => {
          created.push(input);
          return profileRow();
        },
      },
      config: {
        get: async (_key: string, context: unknown) => {
          scopes.push(context);
          return 'EUR';
        },
      },
    });

    await service.profileFor('u1', 'PT');
    await service.profileFor('u1');

    expect(created[0]).toEqual({ country: 'PT', currency: 'EUR' });
    // No country means no region scope — not a scope naming `undefined`.
    expect(created[1]).toEqual({ country: null, currency: 'EUR' });
    expect(scopes).toEqual([{ region: 'PT' }, {}]);
  });

  it('returns an existing Stripe customer without calling Stripe', async () => {
    let called = false;
    const service = serviceWith({
      store: { ensureProfile: async () => profileRow({ stripeCustomerId: 'cus_known' }) },
      stripe: {
        ensureCustomer: async () => {
          called = true;
          return 'cus_new';
        },
      },
    });

    expect(await service.ensureCustomer('u1')).toBe('cus_known');
    expect(called).toBe(false);
  });

  it('creates a customer with the payer’s country and stores the id', async () => {
    const asked: unknown[] = [];
    const stored: unknown[] = [];
    const service = serviceWith({
      store: {
        ensureProfile: async () => profileRow({ country: 'PT' }),
        setCustomerId: async (userId: string, id: string) => {
          stored.push([userId, id]);
        },
      },
      stripe: {
        ensureCustomer: async (args: unknown) => {
          asked.push(args);
          return 'cus_new';
        },
      },
    });

    expect(await service.ensureCustomer('u1')).toBe('cus_new');
    expect(asked[0]).toEqual({ userId: 'u1', existingCustomerId: null, country: 'PT' });
    expect(stored[0]).toEqual(['u1', 'cus_new']);
  });

  it('omits the country when the profile has none', async () => {
    const asked: unknown[] = [];
    const service = serviceWith({
      store: { ensureProfile: async () => profileRow({ country: null }) },
      stripe: {
        ensureCustomer: async (args: unknown) => {
          asked.push(args);
          return 'cus_new';
        },
      },
    });

    await service.ensureCustomer('u1');

    expect(asked[0]).toEqual({ userId: 'u1', existingCustomerId: null });
  });

  it('refuses every charging path when Stripe is not configured', async () => {
    const service = serviceWith({ stripe: { isConfigured: () => false } });

    await expect(service.ensureCustomer('u1')).rejects.toMatchObject({
      name: 'BillingRejectedError',
      reason: 'not_configured',
    });
    expect(() => service.assertConfigured()).toThrow(BillingRejectedError);
  });

  it('refuses to save a card for a frozen account, because it is the first step of a charge', async () => {
    const service = serviceWith({ restricted: true });

    await expect(service.createSetupIntent('u1')).rejects.toMatchObject({
      reason: 'payments_frozen',
    });
    await expect(service.assertNotFrozen('u1')).rejects.toBeInstanceOf(BillingRejectedError);
  });

  it('answers a SetupIntent secret with the customer it belongs to', async () => {
    const service = serviceWith({
      store: { ensureProfile: async () => profileRow({ stripeCustomerId: 'cus_1' }) },
    });

    expect(await service.createSetupIntent('u1')).toEqual({
      clientSecret: 'seti_secret',
      customerId: 'cus_1',
    });
  });

  it('narrows a currency patch and passes only the keys it was given', async () => {
    const patches: unknown[] = [];
    const service = serviceWith({
      store: {
        updateProfile: async (_id: string, patch: unknown) => {
          patches.push(patch);
        },
      },
    });

    await service.updateProfile('u1', { country: 'PT' });
    await service.updateProfile('u1', { currency: null, taxId: 'PT123' });
    await service.updateProfile('u1', {});

    expect(patches[0]).toEqual({ country: 'PT' });
    expect(patches[1]).toEqual({ currency: null, taxId: 'PT123' });
    expect(patches[2]).toEqual({});
  });

  it('mirrors every method Stripe holds and deletes the ones it does not', async () => {
    // A local row for a method that cannot be charged is worse than no row: the
    // client would offer it at checkout.
    const deleted: unknown[] = [];
    const service = serviceWith({
      store: {
        ensureProfile: async () => profileRow({ stripeCustomerId: 'cus_1' }),
        listMethods: async () => [
          methodRow({ id: 'row_live', stripePaymentMethodId: 'pm_1' }),
          methodRow({ id: 'row_stale', stripePaymentMethodId: 'pm_gone' }),
        ],
        deleteMethod: async (userId: string, id: string) => {
          deleted.push([userId, id]);
        },
      },
      stripe: {
        listPaymentMethods: async () => [
          { id: 'pm_1', kind: 'card', brand: 'visa', last4: '4242', expMonth: 12, expYear: 2030 },
        ],
      },
    });

    const synced = await service.sync('u1');

    // One row back — the live method. The projection deliberately does **not**
    // carry `stripePaymentMethodId`: it is Stripe's handle and no client needs it.
    expect(synced).toHaveLength(1);
    expect(synced[0]).toMatchObject({ brand: 'visa', last4: '4242' });
    expect(synced[0]).not.toHaveProperty('stripePaymentMethodId');
    expect(deleted).toEqual([['u1', 'row_stale']]);
  });

  it('falls back to the local list when Stripe holds nothing', async () => {
    // Stripe is the authority on what is attached, but a sync that answered an
    // empty list would make a client think the account had no cards when the
    // mirror was merely not refreshed.
    const service = serviceWith({
      store: {
        ensureProfile: async () => profileRow({ stripeCustomerId: 'cus_1' }),
        listMethods: async () => [],
      },
      stripe: { listPaymentMethods: async () => [] },
    });

    expect(await service.sync('u1')).toEqual([]);
  });

  it('lists the mirror for the client to render', async () => {
    const service = serviceWith({
      store: { listMethods: async () => [methodRow({ isDefault: true })] },
    });

    expect(await service.listMethods('u1')).toEqual([
      {
        id: 'pm_row_1',
        kind: 'card',
        brand: 'visa',
        last4: '4242',
        expMonth: 12,
        expYear: 2030,
        isDefault: true,
        createdAt: '2026-01-01T00:00:00.000Z',
      },
    ]);
  });

  it('refuses to default or remove a method the account does not hold', async () => {
    const service = serviceWith({ store: { findMethod: async () => null } });

    await expect(service.setDefaultMethod('u1', 'pm_row_1')).rejects.toMatchObject({
      reason: 'unknown_method',
    });
    await expect(service.removeMethod('u1', 'pm_row_1')).rejects.toMatchObject({
      reason: 'unknown_method',
    });
  });

  it('sets the default at Stripe before locally', async () => {
    // The other order would leave a local default the renewal does not use.
    const order: string[] = [];
    const service = serviceWith({
      store: {
        findMethod: async () => methodRow(),
        ensureProfile: async () => profileRow({ stripeCustomerId: 'cus_1' }),
        setDefaultMethod: async () => {
          order.push('local');
        },
      },
      stripe: {
        setDefaultPaymentMethod: async () => {
          order.push('stripe');
        },
      },
    });

    await service.setDefaultMethod('u1', 'pm_row_1');

    expect(order).toEqual(['stripe', 'local']);
  });

  it('detaches at Stripe before deleting locally', async () => {
    const order: string[] = [];
    const service = serviceWith({
      store: {
        findMethod: async () => methodRow(),
        deleteMethod: async () => {
          order.push('local');
        },
      },
      stripe: {
        detachPaymentMethod: async () => {
          order.push('stripe');
        },
      },
    });

    await service.removeMethod('u1', 'pm_row_1');

    expect(order).toEqual(['stripe', 'local']);
  });

  it('answers the default method’s provider id, falling back to the first', async () => {
    const withDefault = serviceWith({
      store: {
        listMethods: async () => [
          methodRow({ stripePaymentMethodId: 'pm_a' }),
          methodRow({ id: 'row_b', stripePaymentMethodId: 'pm_b', isDefault: true }),
        ],
      },
    });
    expect(await withDefault.defaultMethodProviderId('u1')).toBe('pm_b');

    const noDefault = serviceWith({
      store: { listMethods: async () => [methodRow({ stripePaymentMethodId: 'pm_a' })] },
    });
    expect(await noDefault.defaultMethodProviderId('u1')).toBe('pm_a');

    const none = serviceWith({ store: { listMethods: async () => [] } });
    expect(await none.defaultMethodProviderId('u1')).toBeNull();
  });

  it('answers a provider id only for one of the account’s own methods', async () => {
    const owned = serviceWith({ store: { findMethod: async () => methodRow() } });
    expect(await owned.providerIdFor('u1', 'pm_row_1')).toBe('pm_1');

    const foreign = serviceWith({ store: { findMethod: async () => null } });
    expect(await foreign.providerIdFor('u1', 'pm_row_1')).toBeNull();
  });
});

/*
 * ---------------------------------------------------------------------------
 * Disputes
 * ---------------------------------------------------------------------------
 */

const dispute = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  id: 'dp_1',
  payment_intent: 'pi_1',
  amount: 1000,
  currency: 'gbp',
  status: 'needs_response',
  reason: 'fraudulent',
  evidence_details: { due_by: 1_800_000_000 },
  ...over,
});

interface DisputeHarness {
  readonly handler: DisputeWebhookHandler;
  readonly upserts: Record<string, unknown>[];
  readonly conflicts: unknown[][];
  readonly reversals: Record<string, unknown>[];
  readonly advances: unknown[][];
}

const disputeHarness = (parts: {
  charge?: Record<string, unknown> | null;
  reversal?: Record<string, unknown> | null;
}): DisputeHarness => {
  const upserts: Record<string, unknown>[] = [];
  const conflicts: unknown[][] = [];
  const reversals: Record<string, unknown>[] = [];
  const advances: unknown[][] = [];

  // A query-builder chain that records the values and the conflict target.
  const builder = {
    insert: () => builder,
    into: () => builder,
    values: (row: Record<string, unknown>) => {
      upserts.push(row);
      return builder;
    },
    orUpdate: (...args: unknown[]) => {
      conflicts.push(args);
      return builder;
    },
    execute: async () => ({ identifiers: [] }),
  };

  const handler = new DisputeWebhookHandler(
    { createQueryBuilder: () => builder } as never,
    {
      findByProviderRef: async (_provider: string, ref: string) =>
        // `'charge' in parts` rather than `??`: a test that deliberately says
        // there is no ledger row passes `null`, which `??` would collapse back
        // to the default.
        ref.startsWith('dp_')
          ? (parts.reversal ?? null)
          : 'charge' in parts
            ? parts.charge
            : { id: 'tx_1' },
      recordReversal: async (input: Record<string, unknown>) => {
        reversals.push(input);
        return { id: 'tx_reversal' };
      },
      advance: async (...args: unknown[]) => {
        advances.push(args);
      },
      // P77 (q472): the ledger settles a closed dispute in one move.
      closeDispute: async (reversalId: string, won: boolean) => {
        advances.push(['closeDispute', reversalId, won]);
      },
    } as never,
    // P76: the gift service, never reached by a non-gift charge.
    {} as never,
    // P77: the settlement service, never reached by a non-settlement charge.
    {} as never,
    // P86b: the ticket announcer — it ignores every row that is not a ticket.
    { announce: async () => undefined } as never,
    // TASK-092b: the lifetime reconciler; a no-op for every other charge.
    { reconcile: async () => undefined } as never,
    {
      fulfil: async () => false,
      reconcile: async () => 0,
      revokeAll: async () => 0,
      packForStoreProduct: async () => null,
    } as never,
    { announce: async () => undefined } as never,
    // P103b: the donation announcer, which ignores every row that is not a donation.
    { announce: async () => undefined } as never,
  );

  const logger = (handler as unknown as { logger: { warn: (m: string) => void } }).logger;
  vi.spyOn(logger, 'warn').mockImplementation(() => undefined);

  return { handler, upserts, conflicts, reversals, advances };
};

describe('the dispute webhook', () => {
  /**
   * A whole Stripe event, because `objectOf` reads `data.object`.
   *
   * Passing the dispute alone would throw "Stripe event has no data.object" and
   * the tests would be asserting on the wrong layer.
   */
  const event = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
    data: { object: dispute(over) },
  });

  it('ignores a payload with no dispute id', async () => {
    const { handler, upserts } = disputeHarness({});

    await handler.handle('charge.dispute.created', { data: { object: {} } });

    expect(upserts).toEqual([]);
  });

  it('upserts on the Stripe dispute id, because the three events arrive out of order', async () => {
    const { handler, upserts, conflicts } = disputeHarness({});

    await handler.handle('charge.dispute.created', event());

    expect(upserts[0]).toMatchObject({
      transactionId: 'tx_1',
      stripeDisputeId: 'dp_1',
      amount: '1000',
      currency: 'GBP',
      reason: 'fraudulent',
      status: 'needs_response',
      evidenceDueAt: new Date(1_800_000_000_000),
    });
    expect(conflicts[0]).toEqual([
      ['status', 'evidence_due_at', 'transaction_id'],
      ['stripe_dispute_id'],
    ]);
  });

  it('defaults a missing amount, reason and status', async () => {
    const { handler, upserts } = disputeHarness({});

    await handler.handle(
      'charge.dispute.updated',
      event({ amount: undefined, reason: undefined, status: undefined }),
    );

    expect(upserts[0]).toMatchObject({ amount: '0', reason: 'unknown', status: 'needs_response' });
  });

  it('records a null evidence deadline when Stripe sent no details', async () => {
    const { handler, upserts } = disputeHarness({});

    await handler.handle('charge.dispute.created', event({ evidence_details: null }));
    await handler.handle('charge.dispute.created', event({ evidence_details: undefined }));

    expect(upserts[0]?.['evidenceDueAt']).toBeNull();
    expect(upserts[1]?.['evidenceDueAt']).toBeNull();
  });

  it('records an orphan when there is no ledger row for the charge', async () => {
    // Dropped would mean a chargeback this platform never learned about.
    const { handler, upserts, reversals, advances } = disputeHarness({ charge: null });

    await handler.handle('charge.dispute.created', event());

    expect(upserts[0]).toMatchObject({ transactionId: null });
    expect(reversals).toEqual([]);
    expect(advances).toEqual([]);
  });

  it('records an orphan when the dispute names no payment intent', async () => {
    const { handler, upserts, reversals } = disputeHarness({ charge: null });

    await handler.handle('charge.dispute.created', event({ payment_intent: undefined }));

    expect(upserts[0]).toMatchObject({ transactionId: null });
    expect(reversals).toEqual([]);
  });

  it('records a pending chargeback on creation, which marks the charge disputed (q472)', async () => {
    // `pending` rather than `succeeded`: the money is gone but the outcome is
    // undecided, and a won dispute releases the reversal. The charge's move to
    // `disputed` is `recordReversal`'s own (P77), not a second write here.
    const { handler, reversals, advances } = disputeHarness({});

    await handler.handle('charge.dispute.created', event());

    expect(reversals[0]).toEqual({
      parentTransactionId: 'tx_1',
      type: 'chargeback',
      amount: 1000,
      provider: 'stripe',
      providerRef: 'dp_1',
      status: 'pending',
      surface: 'system',
      metadata: { reason: 'fraudulent' },
    });
    expect(advances).toEqual([]);
  });

  it.each(['won', 'warning_closed'])(
    'releases the reversal when a dispute is %s',
    async (status) => {
      const { handler, advances } = disputeHarness({ reversal: { id: 'tx_reversal' } });

      await handler.handle('charge.dispute.closed', event({ status }));

      expect(advances).toEqual([['closeDispute', 'tx_reversal', true]]);
    },
  );

  it('records the chargeback first when the close beats the creation (webhooks are not ordered)', async () => {
    const { handler, advances, reversals } = disputeHarness({ reversal: null });

    await handler.handle('charge.dispute.closed', event({ status: 'won' }));

    expect(reversals).toHaveLength(1);
    expect(advances).toEqual([['closeDispute', 'tx_reversal', true]]);
  });

  it('confirms the reversal and reverses the charge when a dispute is lost', async () => {
    const { handler, advances } = disputeHarness({ reversal: { id: 'tx_reversal' } });

    await handler.handle('charge.dispute.closed', event({ status: 'lost' }));

    expect(advances).toEqual([['closeDispute', 'tx_reversal', false]]);
  });

  it('does nothing to the ledger for a status that is neither open nor resolved', async () => {
    const { handler, advances, reversals } = disputeHarness({});

    await handler.handle('charge.dispute.updated', event({ status: 'under_review' }));

    expect(advances).toEqual([]);
    expect(reversals).toEqual([]);
  });
});

/*
 * ---------------------------------------------------------------------------
 * The fee schedule store
 * ---------------------------------------------------------------------------
 */

const entity = (over: Record<string, unknown> = {}): never =>
  ({
    id: 'fee_1',
    stream: 'subscription_consumer',
    region: null,
    planId: null,
    partnerId: null,
    effectiveDate: new Date('2026-03-01T00:00:00.000Z'),
    feeType: 'percentage',
    value: 500,
    tiersJson: null,
    currency: 'GBP',
    min: null,
    max: null,
    active: true,
    note: null,
    updatedBy: null,
    updatedAt: new Date('2026-02-01T00:00:00.000Z'),
    ...over,
  }) as never;

const storeWith = (
  repository: Record<string, unknown>,
): { store: FeeStore; queries: unknown[] } => {
  const queries: unknown[] = [];
  const rows = {
    find: async (options: unknown) => {
      queries.push(options);
      return (repository['find'] as unknown[] | undefined) ?? [];
    },
    findOne: async (options: unknown) => {
      queries.push(options);
      return repository['findOne'] ?? null;
    },
  };
  return { store: new FeeStore(rows as never), queries };
};

describe('the fee schedule store', () => {
  it('bounds the candidate query by date in SQL, newest first', async () => {
    // A schedule planned months ahead is ordinary — an operator writes the April
    // price in February — and returning rows that cannot win would make the
    // candidate set grow with planning horizon.
    const at = new Date('2026-06-01T00:00:00.000Z');
    const { store, queries } = storeWith({ find: [entity()] });

    const candidates = await store.candidates('subscription_consumer', at);

    expect(candidates).toHaveLength(1);
    expect(queries[0]).toMatchObject({
      where: { stream: 'subscription_consumer', active: true },
      order: { effectiveDate: 'DESC' },
    });
  });

  it('lists every row for the console, filtered or not', async () => {
    const { store, queries } = storeWith({ find: [entity({ active: false })] });

    await store.list('gift_fee');
    await store.list();

    expect(queries[0]).toMatchObject({ where: { stream: 'gift_fee' } });
    expect(queries[1]).not.toHaveProperty('where');
    expect(queries[1]).toMatchObject({ order: { stream: 'ASC', effectiveDate: 'DESC' } });
  });

  it('answers null for an id that is not there', async () => {
    const { store } = storeWith({});

    expect(await store.findById('fee_nope')).toBeNull();
  });

  it('projects a row, narrowing the bigint money columns to numbers', async () => {
    expect(toContract(entity({ min: '100', max: '50000', note: 'launch' }))).toEqual({
      id: 'fee_1',
      stream: 'subscription_consumer',
      region: null,
      planId: null,
      partnerId: null,
      effectiveDate: '2026-03-01T00:00:00.000Z',
      feeType: 'percentage',
      value: 500,
      tiers: null,
      currency: 'GBP',
      min: 100,
      max: 50_000,
      active: true,
      note: 'launch',
      updatedBy: null,
      updatedAt: '2026-02-01T00:00:00.000Z',
    });
  });

  it('projects absent money bounds as null rather than zero', async () => {
    // A fee with no floor is not a fee with a floor of nothing, and a dashboard
    // that rendered `0` would read as "always charged".
    const projected = toContract(entity({ min: null, max: null }));

    expect(projected.min).toBeNull();
    expect(projected.max).toBeNull();
  });

  it('writes a new row through the caller’s transaction, defaulting every optional', async () => {
    // The manager is not optional: every write is paired with an `admin_audit`
    // row that has to commit with it, and the type is how that is expressed
    // rather than remembered.
    const created: unknown[] = [];
    const manager = {
      getRepository: () => ({
        create: (row: Record<string, unknown>) => {
          created.push(row);
          return row;
        },
        save: async (row: Record<string, unknown>) => entity(row),
      }),
    };
    const { store } = storeWith({});

    await store.create(
      manager as never,
      {
        stream: 'gift_fee',
        effectiveDate: '2026-04-01T00:00:00.000Z',
        feeType: 'flat',
        currency: 'EUR',
        active: true,
      } as never,
      'admin-1',
    );

    expect(created[0]).toEqual({
      stream: 'gift_fee',
      region: null,
      planId: null,
      partnerId: null,
      effectiveDate: new Date('2026-04-01T00:00:00.000Z'),
      feeType: 'flat',
      value: null,
      tiersJson: null,
      currency: 'EUR',
      min: null,
      max: null,
      active: true,
      note: null,
      updatedBy: 'admin-1',
    });
  });

  it('stringifies the money bounds it was given, including zero', async () => {
    const created: unknown[] = [];
    const manager = {
      getRepository: () => ({
        create: (row: Record<string, unknown>) => {
          created.push(row);
          return row;
        },
        save: async (row: Record<string, unknown>) => entity(row),
      }),
    };
    const { store } = storeWith({});

    await store.create(
      manager as never,
      {
        stream: 'gift_fee',
        effectiveDate: '2026-04-01T00:00:00.000Z',
        feeType: 'tiered',
        tiers: [{ upTo: 1000, value: 500 }],
        currency: 'EUR',
        min: 0,
        max: 100,
        region: 'PT',
        planId: 'plan_1',
        partnerId: 'partner_1',
        value: 250,
        note: 'pilot',
        active: false,
      } as never,
      null,
    );

    expect(created[0]).toMatchObject({
      min: '0',
      max: '100',
      region: 'PT',
      planId: 'plan_1',
      partnerId: 'partner_1',
      value: 250,
      tiersJson: [{ upTo: 1000, value: 500 }],
      note: 'pilot',
      active: false,
      updatedBy: null,
    });
  });

  it('deactivates only a row that is still active, and says whether it did', async () => {
    // The only edit the console offers: a price that changed is a *new* row,
    // because `effective_date` is what makes "the commission was 5% until March"
    // answerable.
    const updates: unknown[][] = [];
    const manager = (affected: number | undefined) => ({
      getRepository: () => ({
        update: async (...args: unknown[]) => {
          updates.push(args);
          return { affected };
        },
      }),
    });
    const { store } = storeWith({});

    expect(await store.deactivate(manager(1) as never, 'fee_1', 'admin-1')).toBe(true);
    expect(await store.deactivate(manager(0) as never, 'fee_1', 'admin-1')).toBe(false);
    expect(await store.deactivate(manager(undefined) as never, 'fee_1', null)).toBe(false);

    expect(updates[0]).toEqual([
      { id: 'fee_1', active: true },
      { active: false, updatedBy: 'admin-1' },
    ]);
  });
});
