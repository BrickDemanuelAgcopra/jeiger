/**
 * `LedgerService` — the rules `ledger.test.ts` does not reach (P77 · q472
 * disputes; P68 provider references; P92a attribution).
 *
 * `closeDispute` decides a parent's status from what is still live after a
 * chargeback is won or lost; `attachProviderRef` cites a processor id once and
 * never re-points it; `reversedStatusFor` keeps a disputed charge disputed; and
 * the two attribution reads fail to "recorded none", never to a failed write.
 */

import { describe, expect, it, vi } from 'vitest';
import type { LedgerEntryInput, Transaction } from '@jeiger/contracts';

import {
  LedgerService,
  reversedStatusFor,
} from '../../../src/modules/commerce/ledger/ledger.service.js';
import { CommerceMetrics } from '../../../src/modules/commerce/webhooks/commerce-metrics.js';
import { FakeMeter } from '../../support/fake-meter.js';
import { ALICE, fakeDataSource } from './support/commerce-fakes.js';

const PARENT = '10000000-2626-4626-8626-000000000001';
const CHARGEBACK = '10000000-2626-4626-8626-000000000002';
const REFUND = '10000000-2626-4626-8626-000000000003';
const SECOND = '10000000-2626-4626-8626-000000000004';

function row(overrides: Partial<Transaction> & { id: string }): Transaction {
  return {
    type: 'subscription',
    payerId: ALICE,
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
    providerRef: null,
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

class Store {
  readonly rows = new Map<string, Transaction>();
  readonly inserted: LedgerEntryInput[] = [];

  seed(...rows: Transaction[]): this {
    for (const item of rows) this.rows.set(item.id, item);
    return this;
  }
  async insert(entry: LedgerEntryInput): Promise<Transaction> {
    this.inserted.push(entry);
    return row({ ...(entry as Partial<Transaction>), id: 'new' });
  }
  async findById(id: string) {
    return this.rows.get(id) ?? null;
  }
  async findForUpdate(id: string) {
    return this.rows.get(id) ?? null;
  }
  async findByProviderRef(provider: string, ref: string) {
    return (
      [...this.rows.values()].find(
        (item) => item.provider === provider && item.providerRef === ref,
      ) ?? null
    );
  }
  async reversalsOf(parentId: string) {
    return [...this.rows.values()].filter((item) => item.parentTransactionId === parentId);
  }
  async setStatus(id: string, status: Transaction['status'], options: { providerRef?: string }) {
    const found = this.rows.get(id);
    if (found === undefined) return;
    this.rows.set(id, {
      ...found,
      status,
      ...(options.providerRef === undefined ? {} : { providerRef: options.providerRef }),
    });
  }
  async setRefunded(id: string, refundedAmount: number, status: Transaction['status']) {
    const found = this.rows.get(id);
    if (found !== undefined) this.rows.set(id, { ...found, refundedAmount, status });
  }
}

function build(options: { profileThrows?: unknown; planThrows?: unknown } = {}) {
  const store = new Store();
  const service = new LedgerService(
    store as never,
    fakeDataSource(),
    {
      resolveFee: vi.fn(async () => ({ feeAmount: 0, row: null })),
      partnerOf: vi.fn(async () => null),
    } as never,
    {
      planInForce: vi.fn(async () => {
        if (options.planThrows !== undefined) throw options.planThrows;
        return null;
      }),
    } as never,
    new CommerceMetrics(new FakeMeter() as never),
    {
      findProfile: vi.fn(async () => {
        if (options.profileThrows !== undefined) throw options.profileThrows;
        return null;
      }),
    } as never,
  );
  return { service, store };
}

const chargeback = (overrides: Partial<Transaction> = {}) =>
  row({
    id: CHARGEBACK,
    type: 'chargeback',
    amount: 400,
    status: 'pending',
    parentTransactionId: PARENT,
    ...overrides,
  });

describe('closeDispute', () => {
  it('ignores a row that is not a chargeback, or one with no parent', async () => {
    const { service, store } = build();
    store.seed(
      row({ id: REFUND, type: 'refund', parentTransactionId: PARENT }),
      chargeback({ id: SECOND, parentTransactionId: null }),
    );

    expect(await service.closeDispute(REFUND, true)).toBeNull();
    expect(await service.closeDispute(SECOND, true)).toBeNull();
    expect(await service.closeDispute('missing', true)).toBeNull();
  });

  it('answers null when the parent has gone', async () => {
    const { service, store } = build();
    store.seed(chargeback());

    expect(await service.closeDispute(CHARGEBACK, false)).toBeNull();
  });

  it('leaves a reversal already closed as it is', async () => {
    const { service, store } = build();
    store.seed(row({ id: PARENT, status: 'reversed' }), chargeback({ status: 'succeeded' }));

    expect((await service.closeDispute(CHARGEBACK, true))?.status).toBe('reversed');
    expect(store.rows.get(CHARGEBACK)?.status).toBe('succeeded');
  });

  it('reinstates a won dispute to succeeded, or partially refunded when a refund stands', async () => {
    const won = build();
    won.store.seed(row({ id: PARENT, status: 'disputed', refundedAmount: 400 }), chargeback());
    expect(await won.service.closeDispute(CHARGEBACK, true)).toMatchObject({
      status: 'succeeded',
      refundedAmount: 0,
    });
    expect(won.store.rows.get(CHARGEBACK)?.status).toBe('cancelled');

    const partial = build();
    partial.store.seed(
      row({ id: PARENT, status: 'disputed', refundedAmount: 600 }),
      chargeback(),
      row({
        id: REFUND,
        type: 'refund',
        amount: 200,
        status: 'succeeded',
        parentTransactionId: PARENT,
      }),
    );
    expect(await partial.service.closeDispute(CHARGEBACK, true)).toMatchObject({
      status: 'partially_refunded',
      refundedAmount: 200,
    });
  });

  it('reverses the charge when the dispute is lost', async () => {
    const { service, store } = build();
    store.seed(row({ id: PARENT, status: 'disputed' }), chargeback());

    expect(await service.closeDispute(CHARGEBACK, false)).toMatchObject({
      status: 'reversed',
      refundedAmount: 400,
    });
    expect(store.rows.get(CHARGEBACK)?.status).toBe('succeeded');
  });

  it('keeps the charge disputed while a second chargeback is still open', async () => {
    const { service, store } = build();
    store.seed(
      row({ id: PARENT, status: 'disputed' }),
      chargeback(),
      chargeback({ id: SECOND, amount: 100 }),
    );

    expect(await service.closeDispute(CHARGEBACK, true)).toMatchObject({
      status: 'disputed',
      refundedAmount: 100,
    });
  });
});

describe('reversedStatusFor', () => {
  it('marks a chargeback disputed, keeps a disputed parent disputed, and otherwise refunds', () => {
    expect(reversedStatusFor({ amount: 1_000, status: 'succeeded' }, 'chargeback', 400)).toBe(
      'disputed',
    );
    expect(reversedStatusFor({ amount: 1_000, status: 'disputed' }, 'refund', 400)).toBe(
      'disputed',
    );
    expect(reversedStatusFor({ amount: 1_000, status: 'succeeded' }, 'refund', 400)).toBe(
      'partially_refunded',
    );
    expect(reversedStatusFor({ amount: 1_000, status: 'succeeded' }, 'refund', 1_000)).toBe(
      'refunded',
    );
  });
});

describe('advance', () => {
  it('answers null for no row, leaves a row already there, and cites a provider ref', async () => {
    const { service, store } = build();
    store.seed(row({ id: PARENT, status: 'pending' }));

    expect(await service.advance('missing', 'succeeded')).toBeNull();
    expect((await service.advance(PARENT, 'pending'))?.status).toBe('pending');
    expect(await service.advance(PARENT, 'succeeded', 'pi_9')).toMatchObject({
      status: 'succeeded',
      providerRef: 'pi_9',
    });
  });
});

describe('attachProviderRef', () => {
  it('cites a reference once, and refuses to re-point it', async () => {
    const { service, store } = build();
    store.seed(row({ id: PARENT, status: 'pending' }));

    expect(await service.attachProviderRef('missing', 'pi_1')).toBeNull();
    expect((await service.attachProviderRef(PARENT, 'pi_1'))?.providerRef).toBe('pi_1');
    expect((await service.attachProviderRef(PARENT, 'pi_1'))?.status).toBe('pending');
    await expect(service.attachProviderRef(PARENT, 'pi_2')).rejects.toThrow(/already cites pi_1/u);
  });

  it('finds rows by id and by provider reference', async () => {
    const { service, store } = build();
    store.seed(row({ id: PARENT, providerRef: 'pi_7' }));

    expect((await service.findById(PARENT))?.id).toBe(PARENT);
    expect((await service.findByProviderRef('stripe', 'pi_7'))?.id).toBe(PARENT);
  });
});

describe('attribution that cannot be read', () => {
  const entry = {
    type: 'consumable',
    payerId: ALICE,
    amount: 500,
    feeAmount: 0,
    taxAmount: 0,
    currency: 'USD',
    stream: 'consumables',
    surface: 'checkout',
    provider: 'stripe',
    providerRef: 'pi_x',
    status: 'succeeded',
    metadata: {},
  } as unknown as LedgerEntryInput;

  it('records no region when the billing profile cannot be read', async () => {
    for (const failure of [new Error('db'), 'db string']) {
      const { service, store } = build({ profileThrows: failure });
      // oxlint-disable-next-line no-await-in-loop -- independent services
      await service.record(entry);
      expect(store.inserted[0]).not.toHaveProperty('region');
    }
  });

  it('records no plan when the plan in force cannot be read', async () => {
    for (const failure of [new Error('plans'), 42]) {
      const { service, store } = build({ planThrows: failure });
      // oxlint-disable-next-line no-await-in-loop -- independent services
      await service.record({
        ...entry,
        type: 'subscription',
        stream: 'subscription_consumer',
        region: 'US',
      } as LedgerEntryInput);
      expect(store.inserted[0]).not.toHaveProperty('planId');
    }
  });

  it('asks nothing for a row with no payer', async () => {
    const { service, store } = build({ profileThrows: new Error('never asked') });
    await service.record({ ...entry, payerId: null } as unknown as LedgerEntryInput);
    expect(store.inserted).toHaveLength(1);
  });
});
