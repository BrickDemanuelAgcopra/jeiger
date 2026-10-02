/**
 * The commerce module's half of erasure and export (`AUTH-6`, PDD §15; ASVS 8.x).
 *
 * `account-erasure.integration.test.ts` proves the rows go, against real
 * PostgreSQL. What it does not reach — and what this file does — is the
 * *ordering* and the *division*, both of which are the design:
 *
 * 1. **Stripe goes first, before the row that names the customer.** A failure
 *    then leaves the pointer intact and the job retries; the other order would
 *    delete the only record of which customer to remove, and personal data would
 *    sit at the processor for ever with nothing left pointing at it.
 * 2. **A failure at Stripe is thrown, not swallowed.** `ErasureService` keeps the
 *    account findable so the job can retry, which is the right outcome for
 *    personal data still held by a third party.
 * 3. **The financial record is retained and *detached*, never deleted.** An
 *    erasure may not destroy a ledger row, so nulling `payer_id` and `payee_id`
 *    is the only thing it can do — and those two columns are deliberately outside
 *    the immutability trigger's list for exactly this reason.
 * 4. **Export and erasure are one interface**, which is what makes it impossible
 *    to implement one and forget the other; and the export carries brand, last
 *    four and expiry because that is the only card data that exists here.
 */

import { describe, expect, it, vi } from 'vitest';

import { CommerceDataRightsContributor } from '../../../src/modules/commerce/commerce-data-rights.contributor.js';

interface Recorded {
  readonly contributor: CommerceDataRightsContributor;
  readonly registered: Record<string, unknown>[];
  readonly order: string[];
  readonly updates: Record<string, unknown>[];
}

const profileRow = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  userId: 'u1',
  stripeCustomerId: 'cus_1',
  defaultPaymentMethodId: null,
  country: 'GB',
  currency: 'GBP',
  taxId: null,
  createdAt: new Date('2026-01-01T00:00:00.000Z'),
  updatedAt: new Date('2026-01-02T00:00:00.000Z'),
  ...over,
});

/**
 * The contributor with every collaborator faked, recording the order in which it
 * touches them — which is the thing under test.
 */
const harness = (parts: {
  profile?: Record<string, unknown> | null;
  configured?: boolean;
  deleteCustomer?: () => Promise<void>;
  affected?: (number | undefined)[];
  methods?: Record<string, unknown>[];
  subscriptions?: unknown[];
  invoices?: unknown[];
  transactions?: unknown[];
}): Recorded => {
  const registered: Record<string, unknown>[] = [];
  const order: string[] = [];
  const updates: Record<string, unknown>[] = [];
  const affected = parts.affected ?? [2, 1];
  let updateIndex = 0;

  const updateBuilder = (): Record<string, unknown> => {
    const self: Record<string, unknown> = {};
    const record: Record<string, unknown> = {};
    self['update'] = () => self;
    self['set'] = (patch: Record<string, unknown>) => {
      record['set'] = Object.keys(patch);
      return self;
    };
    self['where'] = (clause: string) => {
      record['where'] = clause;
      return self;
    };
    self['execute'] = async () => {
      updates.push(record);
      return { affected: affected[updateIndex++] };
    };
    return self;
  };

  const selectBuilder = (): Record<string, unknown> => {
    const self: Record<string, unknown> = {};
    for (const method of ['where', 'orderBy', 'take']) self[method] = () => self;
    self['getMany'] = async () => parts.transactions ?? [];
    return self;
  };

  const contributor = new CommerceDataRightsContributor(
    {
      register: (entry: Record<string, unknown>) => {
        registered.push(entry);
      },
    } as never,
    {
      findProfile: async () => (parts.profile === undefined ? profileRow() : parts.profile),
      eraseFor: async () => {
        order.push('billing');
        return { billing_profiles: 1, payment_methods: 2 };
      },
      listMethods: async () => parts.methods ?? [],
    } as never,
    {
      eraseFor: async () => {
        order.push('subscriptions');
        return 3;
      },
      listFor: async () => parts.subscriptions ?? [],
    } as never,
    {
      detachFrom: async () => {
        order.push('invoices');
        return 4;
      },
      listFor: async () => parts.invoices ?? [],
    } as never,
    {
      eraseFor: async () => {
        order.push('coupons');
        return 5;
      },
    } as never,
    {
      eraseFor: async () => {
        order.push('payouts');
        return 6;
      },
    } as never,
    // P68: the wallet — detached, never deleted, after the ledger.
    {
      detach: async () => {
        order.push('wallet');
        return { ledger: 7, lots: 2, balances: 1 };
      },
      lotsForExport: async () => [],
      recentLedger: async () => [],
    } as never,
    // P78: the store binding — deleted with the person.
    {
      eraseFor: async () => {
        order.push('store_accounts');
        return 1;
      },
    } as never,
    {
      createQueryBuilder: () => {
        order.push('ledger');
        return updateBuilder();
      },
      getRepository: () => ({ createQueryBuilder: () => selectBuilder() }),
      // P102b: coin purchases — one detached on erasure, none to export.
      query: async (sql: string) => {
        if (sql.includes('UPDATE coin_pack_purchases')) {
          order.push('coin_pack_purchases');
          return [{}];
        }
        return [];
      },
    } as never,
    {
      isConfigured: () => parts.configured ?? true,
      deleteCustomer: async () => {
        order.push('stripe');
        if (parts.deleteCustomer !== undefined) await parts.deleteCustomer();
      },
    } as never,
  );

  const logger = (contributor as unknown as { logger: { log: (m: string) => void } }).logger;
  vi.spyOn(logger, 'log').mockImplementation(() => undefined);

  return { contributor, registered, order, updates };
};

/** The registered `erase` / `exportFor` pair. */
const rights = (
  recorded: Recorded,
): {
  erase: (
    userId: string,
  ) => Promise<{ removed: Record<string, number>; retained: Record<string, number> }>;
  exportFor: (userId: string) => Promise<Record<string, unknown>>;
} => {
  recorded.contributor.onModuleInit();
  return recorded.registered[0] as never;
};

describe('registration', () => {
  it('registers one contributor carrying both halves', () => {
    // `DataRightsRegistry` takes them as one interface, which is what makes it
    // impossible to implement the erasure and forget the export.
    const recorded = harness({});

    recorded.contributor.onModuleInit();

    expect(recorded.registered).toHaveLength(1);
    expect(recorded.registered[0]).toMatchObject({ name: 'commerce' });
    expect(typeof recorded.registered[0]?.['erase']).toBe('function');
    expect(typeof recorded.registered[0]?.['exportFor']).toBe('function');
  });
});

describe('erasure', () => {
  it('deletes the Stripe customer before the row that names it', async () => {
    // A failure then leaves the pointer intact and the job retries. The other
    // order would delete the only record of which customer to remove.
    const recorded = harness({});

    await rights(recorded).erase('u1');

    expect(recorded.order[0]).toBe('stripe');
    expect(recorded.order.indexOf('stripe')).toBeLessThan(recorded.order.indexOf('billing'));
  });

  it('reports what was removed and what was retained, separately', async () => {
    const recorded = harness({});

    expect(await rights(recorded).erase('u1')).toEqual({
      removed: {
        billing_profiles: 1,
        payment_methods: 2,
        billing_subscriptions: 3,
        coupon_redemptions: 5,
        payout_accounts: 6,
        // P78: the store binding.
        store_accounts: 1,
        // P68: the balance snapshot is only ever a derived figure.
        wallet_balances: 1,
      },
      // The financial record. Retained by law and detached from the person;
      // P68's wallet ledger and the lots it points at with it.
      retained: {
        invoices: 4,
        transactions: 3,
        wallet_ledger: 7,
        wallet_lots: 2,
        coin_pack_purchases: 1,
      },
    });
  });

  it('nulls only the two pointer columns on the ledger', async () => {
    // Everything that is actually money stays frozen by
    // `transactions_money_immutable()`; these two are outside its list precisely
    // so an erasure can reach the ledger at all.
    const recorded = harness({});

    await rights(recorded).erase('u1');

    expect(recorded.updates).toEqual([
      { set: ['payerId'], where: 'payer_id = :userId' },
      { set: ['payeeId'], where: 'payee_id = :userId' },
    ]);
  });

  it('counts both sides of the ledger, treating an unknown count as zero', async () => {
    const recorded = harness({ affected: [undefined, undefined] });

    expect((await rights(recorded).erase('u1')).retained['transactions']).toBe(0);
  });

  it('skips Stripe entirely on a deployment with no credentials', async () => {
    // There is no customer to delete, because nothing ever created one — and
    // failing the erasure over it would be worse than skipping it.
    const recorded = harness({ configured: false });

    const outcome = await rights(recorded).erase('u1');

    expect(recorded.order).not.toContain('stripe');
    expect(outcome.removed['billing_profiles']).toBe(1);
  });

  it('skips Stripe for an account that never had a customer', async () => {
    await Promise.all(
      [null, profileRow({ stripeCustomerId: null })].map(async (profile) => {
        const recorded = harness({ profile });

        await rights(recorded).erase('u1');

        expect(recorded.order).not.toContain('stripe');
      }),
    );
  });

  it('throws when Stripe refuses, so the account stays findable for a retry', async () => {
    // Swallowing it would leave personal data at the processor and an account
    // that reported itself erased.
    const recorded = harness({
      deleteCustomer: async () => {
        throw new Error('Stripe is down.');
      },
    });

    await expect(rights(recorded).erase('u1')).rejects.toThrow('Stripe is down.');
    // Nothing local was touched: the processor is first for this reason.
    expect(recorded.order).toEqual(['stripe']);
  });
});

describe('export', () => {
  it('answers a null billing profile for an account that has none', async () => {
    const recorded = harness({ profile: null });

    expect((await rights(recorded).exportFor('u1'))['billingProfile']).toBeNull();
  });

  it('carries the profile without its Stripe customer id', async () => {
    // The processor's handle is not the person's data and tells them nothing.
    const recorded = harness({ profile: profileRow({ taxId: 'GB123' }) });

    const exported = await rights(recorded).exportFor('u1');

    expect(exported['billingProfile']).toEqual({
      country: 'GB',
      currency: 'GBP',
      taxId: 'GB123',
      createdAt: '2026-01-01T00:00:00.000Z',
    });
    expect(JSON.stringify(exported)).not.toContain('cus_1');
  });

  it('carries brand, last four and expiry — the only card data that exists', async () => {
    const recorded = harness({
      methods: [
        {
          id: 'pm_row_1',
          stripePaymentMethodId: 'pm_1',
          kind: 'card',
          brand: 'visa',
          last4: '4242',
          expMonth: 12,
          expYear: 2030,
          isDefault: true,
          createdAt: new Date('2026-01-03T00:00:00.000Z'),
        },
      ],
    });

    const exported = await rights(recorded).exportFor('u1');

    expect(exported['paymentMethods']).toEqual([
      {
        kind: 'card',
        brand: 'visa',
        last4: '4242',
        expMonth: 12,
        expYear: 2030,
        isDefault: true,
        createdAt: '2026-01-03T00:00:00.000Z',
      },
    ]);
    // Stripe's handle for the method is not the person's data either.
    expect(JSON.stringify(exported)).not.toContain('pm_1');
  });

  it('answers empty collections rather than omitting them', async () => {
    // A person reading their export has to be able to tell "nothing here" from
    // "this was not included".
    const recorded = harness({ profile: null });

    expect(await rights(recorded).exportFor('u1')).toEqual({
      billingProfile: null,
      paymentMethods: [],
      subscriptions: [],
      invoices: [],
      transactions: [],
      wallet: { lots: [], ledger: [] },
      coinPurchases: [],
    });
  });
});
