/**
 * `LedgerStore` and `SettlementStore` over the recording stand-in (P26, P77).
 *
 * The SQL, the append-only triggers and the unique indexes run against
 * PostgreSQL in the integration suites. What these hold is each store's own
 * logic: the `ON CONFLICT DO NOTHING` then read shape, `bigint` columns
 * written as strings and read as numbers, narrowed updates that name only the
 * columns they change (nothing written for an empty patch), the transition row
 * appended beside every move, and the filters a list and its totals add.
 */

import { describe, expect, it } from 'vitest';
import type { LedgerEntryInput } from '@jeiger/contracts';

import { LedgerStore, toContract } from '../../../../src/modules/commerce/ledger/ledger.store.js';
import type { TransactionRow } from '../../../../src/modules/commerce/entities/transaction.entity.js';
import { SettlementStore } from '../../../../src/modules/commerce/settlements/settlement.store.js';
import type {
  SettlementChargeRow,
  SettlementRow,
} from '../../../../src/modules/commerce/settlements/settlement.entity.js';
import { recorder } from './store-fakes.js';

const AT = new Date('2026-09-20T10:00:00.000Z');
const USER = 'aaaaaaaa-5555-4555-8555-555555555501';

function txRow(overrides: Partial<Record<string, unknown>> = {}): TransactionRow {
  return {
    id: 't1',
    type: 'subscription',
    payerId: USER,
    payeeId: null,
    eventId: null,
    giftId: null,
    amount: '1000',
    feeAmount: '50',
    taxAmount: '0',
    refundedAmount: '0',
    currency: 'USD',
    stream: 'subscription_consumer',
    surface: 'checkout',
    region: 'US',
    planId: null,
    provider: 'stripe',
    providerRef: 'pi_1',
    status: 'succeeded',
    parentTransactionId: null,
    feeScheduleId: null,
    partnerId: null,
    metadata: { k: 'v' },
    createdAt: AT,
    updatedAt: AT,
    ...overrides,
  } as unknown as TransactionRow;
}

const entry = (overrides: Partial<LedgerEntryInput> = {}): LedgerEntryInput =>
  ({
    type: 'subscription',
    amount: 1_000,
    feeAmount: 50,
    taxAmount: 0,
    currency: 'USD',
    surface: 'checkout',
    provider: 'stripe',
    providerRef: 'pi_1',
    status: 'succeeded',
    metadata: { a: 'b' },
    ...overrides,
  }) as LedgerEntryInput;

function ledger() {
  const { rec, db } = recorder();
  return { rec, store: new LedgerStore(db, db), db };
}

describe('LedgerStore.insert', () => {
  it('writes money as strings and optional ids as null, then reads the inserted row back', async () => {
    const { rec, store } = ledger();
    rec.answer('execute', { raw: [{ id: 't1' }] }).answer('findOne', txRow());

    const inserted = await store.insert(entry());

    const values = rec.ops('values')[0]?.[0] as Record<string, unknown>;
    expect(values).toMatchObject({
      amount: '1000',
      feeAmount: '50',
      taxAmount: '0',
      refundedAmount: '0',
      payerId: null,
      payeeId: null,
      eventId: null,
      giftId: null,
      stream: null,
      region: null,
      planId: null,
      parentTransactionId: null,
      feeScheduleId: null,
      partnerId: null,
      metadata: { a: 'b' },
    });
    expect(rec.ops('orIgnore')[0]).toEqual(['ON CONSTRAINT transactions_provider_ref_unique']);
    expect(inserted).toMatchObject({ id: 't1', amount: 1_000, feeAmount: 50 });
  });

  it('refuses when the inserted row cannot be read back', async () => {
    const { rec, store } = ledger();
    rec.answer('execute', { raw: [{ id: 't1' }] });

    await expect(store.insert(entry())).rejects.toThrow(/vanished/u);
  });

  it('returns the row already recorded under the provider reference, through a manager', async () => {
    const { rec, store, db } = ledger();
    rec.answer('findOne', txRow({ id: 'existing' }));

    const found = await store.insert(entry({ payerId: USER, region: 'GB' }), db);

    expect(found.id).toBe('existing');
    expect(rec.ops('findOne')[0]?.[0]).toEqual({
      where: { provider: 'stripe', providerRef: 'pi_1' },
    });
  });

  it('throws when the insert was ignored and nothing holds the reference', async () => {
    const { store } = ledger();
    await expect(store.insert(entry())).rejects.toThrow(/should be impossible/u);
    await expect(store.insert(entry({ providerRef: null }))).rejects.toThrow(
      /should be impossible/u,
    );
    await expect(store.insert(entry({ providerRef: undefined }))).rejects.toThrow();
  });
});

describe('LedgerStore reads and narrowed writes', () => {
  it('answers null for rows that are not there, and maps rows that are', async () => {
    const { rec, store, db } = ledger();

    expect(await store.findById('x')).toBeNull();
    expect(await store.metadataOf('x')).toBeNull();
    expect(await store.findForUpdate('x', db)).toBeNull();
    expect(await store.findByProviderRef('stripe', 'pi_x')).toBeNull();

    rec
      .answer('findOne', txRow(), { id: 't1', metadata: { sku: 's' } }, txRow(), txRow())
      .answer('getMany', [txRow({ id: 'r1', parentTransactionId: 't1' })]);
    expect((await store.findById('t1', db))?.amount).toBe(1_000);
    expect(await store.metadataOf('t1')).toEqual({ sku: 's' });
    expect((await store.findForUpdate('t1', db))?.id).toBe('t1');
    expect((await store.findByProviderRef('stripe', 'pi_1'))?.id).toBe('t1');
    expect((await store.reversalsOf('t1')).map((row) => row.id)).toEqual(['r1']);
    expect(rec.ops('findOne')[6]?.[1]).toMatchObject({ lock: { mode: 'pessimistic_write' } });
  });

  it('reads parity mismatches with their metadata', async () => {
    const { rec, store } = ledger();
    rec.answer('getMany', [txRow({ provider: 'apple', metadata: { price_parity: 'mismatch' } })]);

    const found = await store.storeParityMismatches(5);

    expect(found[0]?.metadata).toEqual({ price_parity: 'mismatch' });
    expect(rec.ops('take')[0]).toEqual([5]);
  });

  it('sets a status with or without a provider reference, and a refunded total as a string', async () => {
    const { rec, store, db } = ledger();

    await store.setStatus('t1', 'failed');
    await store.setStatus('t1', 'succeeded', { providerRef: 'pi_2', manager: db });
    await store.setRefunded('t1', 250, 'partially_refunded', db);

    expect(rec.ops('update')).toEqual([
      [{ id: 't1' }, { status: 'failed' }],
      [{ id: 't1' }, { status: 'succeeded', providerRef: 'pi_2' }],
      [{ id: 't1' }, { refundedAmount: '250', status: 'partially_refunded' }],
    ]);
  });

  it('narrows bigint strings to numbers and a missing amount to zero', () => {
    expect(toContract(txRow({ amount: null, feeAmount: 7, refundedAmount: '3' }))).toMatchObject({
      amount: 0,
      feeAmount: 7,
      refundedAmount: 3,
      createdAt: AT.toISOString(),
    });
    expect(
      toContract(txRow({ feeAmount: null, taxAmount: null, refundedAmount: null })),
    ).toMatchObject({ feeAmount: 0, taxAmount: 0, refundedAmount: 0 });
  });
});

/*
 * ---------------------------------------------------------------- settlements
 */

function settlements() {
  const { rec, db } = recorder();
  return { rec, store: new SettlementStore(db), db };
}

const settlementRow = (overrides: Partial<Record<string, unknown>> = {}) =>
  ({ id: 's1', status: 'scheduled', eventId: 'e1', ...overrides }) as unknown as SettlementRow;
const chargeRow = (overrides: Partial<Record<string, unknown>> = {}) =>
  ({
    id: 'c1',
    settlementId: 's1',
    status: 'scheduled',
    ...overrides,
  }) as unknown as SettlementChargeRow;

const newSettlement = (status = 'scheduled', closeReason: string | null = null) =>
  ({
    eventId: 'e1',
    totalAmount: 6_000,
    depositAmount: 1_000,
    status,
    closeReason,
  }) as never;

describe('SettlementStore.insert', () => {
  it('writes the settlement, its transition, each charge and its transition', async () => {
    const { rec, store, db } = settlements();
    rec
      .answer('execute', { raw: [{ id: 's1' }] })
      .answer(
        'insert',
        // The query builder's own `.insert()`, the settlement's transition, the charge.
        { identifiers: [] },
        { identifiers: [] },
        { identifiers: [{ id: 'c1' }] },
      )
      .answer('findOneBy', settlementRow());

    const result = await store.insert(
      db,
      newSettlement(),
      [
        {
          party: 'organizer',
          participantId: null,
          payerUserId: USER,
          sharePct: 100,
          amount: 6_000,
          feeAmount: 300,
          feeScheduleId: null,
        },
      ],
      { type: 'system', id: null },
    );

    expect(result).toEqual({ row: settlementRow(), inserted: true });
    const values = rec.ops('values')[0]?.[0] as Record<string, unknown>;
    expect(values).toMatchObject({
      totalAmount: '6000',
      depositAmount: '1000',
      retainedAmount: '0',
      payoutStatus: 'none',
      closedAt: null,
    });
    const inserts = rec.ops('insert').filter((args) => args.length > 0);
    expect(inserts[0]?.[0]).toMatchObject({
      subject: 'settlement',
      fromStatus: null,
      toStatus: 'scheduled',
      reason: 'event_confirmed',
    });
    expect(inserts[1]?.[0]).toMatchObject({
      amount: '6000',
      feeAmount: '300',
      status: 'scheduled',
    });
    expect(inserts[2]?.[0]).toMatchObject({ subject: 'charge', chargeId: 'c1' });
  });

  it('closes a not-required settlement at once, citing its reason', async () => {
    const { rec, store, db } = settlements();
    rec.answer('execute', { raw: [{ id: 's1' }] }).answer('findOneBy', settlementRow());

    await store.insert(db, newSettlement('not_required', 'free_event'), [], {
      type: 'system',
      id: null,
    });

    expect(
      (rec.ops('values')[0]?.[0] as { closedAt: unknown } | undefined)?.closedAt,
    ).toBeInstanceOf(Date);
    expect(rec.ops('insert').find((args) => args.length > 0)?.[0]).toMatchObject({
      reason: 'free_event',
    });
  });

  it('returns the row another delivery wrote, or throws when there is none', async () => {
    const { rec, store, db } = settlements();
    rec.answer('findOneBy', settlementRow());
    expect(await store.insert(db, newSettlement(), [], { type: 'system', id: null })).toEqual({
      row: settlementRow(),
      inserted: false,
    });

    await expect(
      store.insert(db, newSettlement(), [], { type: 'system', id: null }),
    ).rejects.toThrow(/ignored/u);
  });

  it('throws when the inserted settlement cannot be read back', async () => {
    const { rec, store, db } = settlements();
    rec.answer('execute', { raw: [{ id: 's1' }] });
    await expect(
      store.insert(db, newSettlement(), [], { type: 'system', id: null }),
    ).rejects.toThrow(/vanished/u);
  });
});

describe('SettlementStore moves and patches', () => {
  it('moves a settlement, writing bigint columns as strings and dropping undefined', async () => {
    const { rec, store, db } = settlements();

    await store.moveSettlement(
      db,
      settlementRow({ status: 'collected' }),
      'paid_out',
      { type: 'admin', id: USER },
      'x'.repeat(300),
      { retainedAmount: 500, holdReason: undefined, paidOutAt: AT },
    );

    expect(rec.ops('set')[0]?.[0]).toEqual({
      retainedAmount: '500',
      paidOutAt: AT,
      status: 'paid_out',
    });
    expect(rec.ops('insert')[0]?.[0]).toMatchObject({
      fromStatus: 'collected',
      toStatus: 'paid_out',
      actorType: 'admin',
      actorId: USER,
      reason: 'x'.repeat(200),
    });
  });

  it('moves a charge with its patch and appends a charge transition', async () => {
    const { rec, store, db } = settlements();

    await store.moveCharge(db, chargeRow(), 'paid', { type: 'system', id: null }, 'webhook', {
      refundedAmount: 0,
      paidAt: AT,
    });

    expect(rec.ops('set')[0]?.[0]).toEqual({ refundedAmount: '0', paidAt: AT, status: 'paid' });
    expect(rec.ops('insert')[0]?.[0]).toMatchObject({
      chargeId: 'c1',
      subject: 'charge',
      fromStatus: 'scheduled',
    });
  });

  it('writes nothing for an empty patch', async () => {
    const { rec, store, db } = settlements();

    await store.patchSettlement(db, 's1', { holdReason: undefined });
    await store.patchCharge(db, 'c1', {});

    expect(rec.ops('execute')).toHaveLength(0);
  });

  it('keeps a non-number in a bigint key as it is', async () => {
    const { rec, store, db } = settlements();
    await store.patchCharge(db, 'c1', { refundedAmount: '7' as never, attempts: 2 });
    expect(rec.ops('set')[0]?.[0]).toEqual({ refundedAmount: '7', attempts: 2 });
  });
});

describe('SettlementStore reads', () => {
  it('answers an empty list without asking for no ids', async () => {
    const { rec, store } = settlements();

    expect(await store.chargesOfMany([])).toEqual([]);
    expect(await store.findMany([])).toEqual([]);
    expect(rec.calls).toHaveLength(0);
  });

  it('reads through the default manager or the caller’s', async () => {
    const { rec, store, db } = settlements();
    rec.answer('findOneBy', settlementRow(), settlementRow(), chargeRow(), chargeRow());

    await store.findById('s1');
    await store.findByEvent('e1', db);
    await store.findCharge('c1');
    await store.findChargeByTokenHash('hash');
    await store.lockSettlement(db, 's1');
    await store.lockCharges(db, 's1');
    await store.chargesOf('s1');
    await store.chargesOf('s1', db);
    await store.chargesOfMany(['s1']);
    await store.transitionsOf('s1');
    await store.chargesForPayer(USER, 10);
    await store.findMany(['s1']);
    await store.forOrganizer(USER, 5);
    await store.dueForCharge(AT, 10);
    await store.dueForPayout(AT, 10);
    await store.heldForPayee(3);
    await store.chargesWithWorkDue(AT, 20);

    expect(rec.ops('findOneBy')).toEqual([
      [{ id: 's1' }],
      [{ eventId: 'e1' }],
      [{ id: 'c1' }],
      [{ payTokenHash: 'hash' }],
    ]);
    expect(rec.ops('setLock')).toEqual([['pessimistic_write'], ['pessimistic_write']]);
    expect(rec.ops('find').at(-1)?.[0]).toEqual({
      where: { status: 'on_hold', holdReason: 'venue_not_payable' },
      take: 3,
    });
  });

  it('lists with only the filters given', async () => {
    const { rec, store } = settlements();
    rec.answer('getManyAndCount', [[settlementRow()], 1]);

    expect(await store.list({ limit: 10, offset: 0 })).toEqual({
      items: [settlementRow()],
      total: 1,
    });
    expect(rec.ops('andWhere')).toHaveLength(0);

    await store.list({
      status: 'on_hold',
      eventId: 'e1',
      venueBusinessId: 'b1',
      limit: 5,
      offset: 10,
    });
    expect(rec.ops('andWhere')).toEqual([
      ['s.status = :status', { status: 'on_hold' }],
      ['s.event_id = :eventId', { eventId: 'e1' }],
      ['s.venue_business_id = :venue', { venue: 'b1' }],
    ]);
    expect(rec.ops('skip').at(-1)).toEqual([10]);
  });

  it('totals per currency, numbering the parameters in filter order', async () => {
    const { rec, store } = settlements();
    rec.on(/GROUP BY s.currency/u, [
      {
        currency: 'GBP',
        total: '6000',
        collected: '5000',
        paid_out: '4500',
        refunded: '100',
        count: '2',
      },
    ]);

    const unfiltered = await store.totals({});
    await store.totals({ status: 'collected', eventId: 'e1', venueBusinessId: 'b1' });
    await store.totals({ venueBusinessId: 'b1' });

    expect(unfiltered).toEqual([
      { currency: 'GBP', total: 6_000, collected: 5_000, paidOut: 4_500, refunded: 100, count: 2 },
    ]);
    const [first, second, third] = rec.ops('query');
    expect(String(first?.[0])).not.toMatch(/WHERE s\./u);
    expect(String(second?.[0])).toMatch(
      /WHERE s.status = \$1 AND s.event_id = \$2 AND s.venue_business_id = \$3/u,
    );
    expect(second?.[1]).toEqual(['collected', 'e1', 'b1']);
    expect(String(third?.[0])).toMatch(/WHERE s.venue_business_id = \$1/u);
  });

  it('lists collecting settlements with nothing open by id', async () => {
    const { rec, store } = settlements();
    rec.on(/NOT EXISTS/u, [{ id: 's1' }, { id: 's2' }]);

    expect(await store.collectingWithoutOpenCharges(50)).toEqual(['s1', 's2']);
    expect(rec.paramsOf(/NOT EXISTS/u)).toEqual([50]);
  });

  it('runs a unit of work in a transaction', async () => {
    const { store } = settlements();
    expect(await store.transaction(async () => 'done')).toBe('done');
  });
});

describe('SettlementStore.detach', () => {
  it('unlinks the payer, the organizer and the actor, counting what changed', async () => {
    const { rec, store } = settlements();
    rec.on(/UPDATE settlement_charges/u, [{ n: '3' }]).on(/UPDATE settlements SET/u, [{ n: '1' }]);

    expect(await store.detach(USER)).toEqual({ charges: 3, organized: 1 });
    expect(rec.sql().some((sql) => /settlement_transitions SET actor_id = NULL/u.test(sql))).toBe(
      true,
    );
  });

  it('counts zero when nothing answered', async () => {
    const { store } = settlements();
    expect(await store.detach(USER)).toEqual({ charges: 0, organized: 0 });
  });
});
