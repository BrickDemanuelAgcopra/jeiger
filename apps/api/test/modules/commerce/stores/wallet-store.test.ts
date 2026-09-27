/**
 * `WalletStore` (P68 · TASK-068; TASK-092g) over the recording stand-in.
 *
 * The CHECKs, triggers and unique keys run against PostgreSQL in
 * `wallet.integration.test.ts`. Here: what each statement is bound with
 * (a missing optional as `null`), the update-then-insert of the snapshot, the
 * "no row came back" failures, and how lots and ledger rows are mapped.
 */

import { describe, expect, it } from 'vitest';

import { WalletStore } from '../../../../src/modules/commerce/wallet/wallet.store.js';
import { recorder } from './store-fakes.js';

const USER = 'aaaaaaaa-6666-4666-8666-666666666601';
const AT = new Date('2026-09-20T10:00:00.000Z');

const lotRecord = (overrides: Record<string, unknown> = {}) => ({
  id: 'lot-1',
  user_id: USER,
  kind: 'superswipe',
  source: 'purchase',
  quantity: 5,
  remaining: 3,
  expires_at: AT,
  created_at: AT,
  ...overrides,
});

const ledgerRecord = (overrides: Record<string, unknown> = {}) => ({
  id: '9',
  user_id: USER,
  kind: 'superswipe',
  lot_id: 'lot-1',
  reason: 'spend',
  delta: -1,
  balance_after: 2,
  reference: null,
  idempotency_key: 'k',
  created_at: AT,
  ...overrides,
});

function wallet() {
  const { rec, db } = recorder();
  return { rec, store: new WalletStore(db), db };
}

describe('WalletStore — lots', () => {
  it('locks the account and reads lots with credit, every kind or one', async () => {
    const { rec, store, db } = wallet();
    rec.on(/remaining > 0 AND/u, [lotRecord(), lotRecord({ id: 'lot-2', expires_at: null })]);

    await store.lock(db, USER);
    const lots = await store.lotsWithCredit(db, USER);
    await store.lotsWithCredit(db, USER, 'spotlight');

    expect(rec.paramsOf(/pg_advisory_xact_lock/u)).toEqual([USER]);
    expect(lots).toEqual([
      {
        id: 'lot-1',
        userId: USER,
        kind: 'superswipe',
        source: 'purchase',
        quantity: 5,
        remaining: 3,
        expiresAt: AT.toISOString(),
        createdAt: AT.toISOString(),
      },
      expect.objectContaining({ id: 'lot-2', expiresAt: null }),
    ]);
    const params = rec.ops('query').filter((args) => /remaining > 0 AND/u.test(String(args[0])));
    expect(params.map((args) => args[1])).toEqual([
      [USER, null],
      [USER, 'spotlight'],
    ]);
  });

  it('reads every lot through the data source or a manager, and lots for export', async () => {
    const { rec, store, db } = wallet();
    rec.on(/kind = \$2 ORDER BY/u, [lotRecord()]).on(/DESC LIMIT/u, [lotRecord()]);

    expect(await store.allLots(USER, 'superswipe')).toHaveLength(1);
    expect(await store.allLots(USER, 'superswipe', db)).toHaveLength(1);
    expect(await store.lotsForExport(USER, 10)).toHaveLength(1);
    expect(rec.paramsOf(/DESC LIMIT/u)).toEqual([USER, 10]);
  });

  it('opens a lot, binding an absent grant key, transaction and SKU as null', async () => {
    const { rec, store, db } = wallet();

    expect(
      await store.insertLot(db, {
        userId: USER,
        kind: 'superswipe',
        source: 'grant',
        quantity: 2,
        expiresAt: null,
        at: AT,
      }),
    ).toBeNull();
    rec.on(/INSERT INTO wallet_lots/u, [{ id: 'lot-9' }]);
    expect(
      await store.insertLot(db, {
        userId: USER,
        kind: 'superswipe',
        source: 'purchase',
        quantity: 5,
        expiresAt: AT,
        grantKey: 'g',
        transactionId: 't',
        skuId: 's',
        at: AT,
      }),
    ).toBe('lot-9');

    const binds = rec.ops('query').map((args) => args[1]);
    expect(binds[0]).toEqual([USER, 'superswipe', 'grant', 2, null, null, null, null, AT]);
    expect(binds[1]).toEqual([USER, 'superswipe', 'purchase', 5, AT, 'g', 't', 's', AT]);
  });

  it('finds the lot a transaction credited, its source and its boost terms', async () => {
    const { rec, store, db } = wallet();

    expect(await store.lotByTransaction(db, 't')).toBeNull();
    expect(await store.lotSource(db, 'lot-1')).toBeNull();
    expect(await store.boostOfLot(db, 'lot-1')).toBeNull();

    rec
      .on(/WHERE transaction_id/u, [lotRecord()])
      .on(/SELECT source/u, [{ source: 'grant' }])
      .on(/boost_json/u, [{ boost_json: { minutes: 30 } }]);
    expect((await store.lotByTransaction(db, 't'))?.id).toBe('lot-1');
    expect(await store.lotSource(db, 'lot-1')).toBe('grant');
    expect(await store.boostOfLot(db, 'lot-1')).toEqual({ minutes: 30 });
  });

  it('moves a lot, and refuses a lot that does not exist', async () => {
    const { rec, store, db } = wallet();
    await expect(store.moveLot(db, 'lot-x', -1)).rejects.toThrow(/does not exist/u);

    rec.on(/UPDATE wallet_lots SET remaining/u, [{ remaining: 4 }]);
    expect(await store.moveLot(db, 'lot-1', 1)).toBe(4);
  });
});

describe('WalletStore — the snapshot', () => {
  it('updates the balance when the row exists', async () => {
    const { rec, store, db } = wallet();
    rec.on(/UPDATE wallet_balances/u, [{ balance: 7 }]);

    expect(await store.moveBalance(db, USER, 'superswipe', 2, AT)).toBe(7);
    expect(rec.sql().some((sql) => /INSERT INTO wallet_balances/u.test(sql))).toBe(false);
  });

  it('inserts the row when there was none, and refuses an insert that returns nothing', async () => {
    const { rec, store, db } = wallet();
    await expect(store.moveBalance(db, USER, 'superswipe', 1, AT)).rejects.toThrow(
      /returned no row/u,
    );

    rec.on(/INSERT INTO wallet_balances/u, [{ balance: 1 }]);
    expect(await store.moveBalance(db, USER, 'superswipe', 1, AT)).toBe(1);
    expect(rec.paramsOf(/INSERT INTO wallet_balances/u)).toEqual([USER, 'superswipe', 1, AT]);
  });

  it('reads balances as a map by kind', async () => {
    const { rec, store, db } = wallet();
    rec.on(/SELECT kind, balance/u, [{ kind: 'superswipe', balance: 3 }]);

    expect(await store.balances(USER)).toEqual(new Map([['superswipe', 3]]));
    expect((await store.balances(USER, db)).get('superswipe')).toBe(3);
  });
});

describe('WalletStore — the ledger', () => {
  const row = {
    userId: USER,
    kind: 'superswipe' as const,
    lotId: 'lot-1',
    reason: 'spend' as const,
    delta: -1,
    balanceAfter: 2,
    reference: null,
    idempotencyKey: 'k',
    at: AT,
  };

  it('appends a row and maps what came back, refusing an insert that returned nothing', async () => {
    const { rec, store, db } = wallet();
    await expect(store.appendLedger(db, row)).rejects.toThrow(/returned no row/u);

    rec.on(/INSERT INTO wallet_ledger/u, [ledgerRecord()]);
    expect(await store.appendLedger(db, row)).toEqual({
      id: '9',
      userId: USER,
      kind: 'superswipe',
      lotId: 'lot-1',
      reason: 'spend',
      delta: -1,
      balanceAfter: 2,
      reference: null,
      idempotencyKey: 'k',
      createdAt: AT,
    });
  });

  it('finds a row by idempotency key, or none', async () => {
    const { rec, store, db } = wallet();
    expect(await store.ledgerByKey(db, 'k')).toBeNull();
    rec.on(/WHERE idempotency_key/u, [ledgerRecord()]);
    expect((await store.ledgerByKey(db, 'k'))?.id).toBe('9');
  });

  it('reads an account’s ledger oldest first and its recent rows newest first', async () => {
    const { rec, store } = wallet();
    rec.on(/ORDER BY id$/u, [ledgerRecord()]).on(/ORDER BY id DESC/u, [ledgerRecord()]);

    expect(await store.ledgerOf(USER, 'superswipe')).toHaveLength(1);
    expect(await store.recentLedger(USER, 5)).toHaveLength(1);
    expect(rec.paramsOf(/ORDER BY id DESC/u)).toEqual([USER, 5]);
  });

  it('lists wallets with lapsed credit', async () => {
    const { rec, store } = wallet();
    rec.on(/SELECT DISTINCT user_id/u, [{ user_id: USER }]);
    expect(await store.walletsDue(AT, 100)).toEqual([USER]);
  });
});

describe('WalletStore — erasure', () => {
  it('detaches the ledger and lots and deletes the snapshot, under the wallet lock', async () => {
    const { rec, store } = wallet();
    rec
      .on(/UPDATE wallet_ledger SET user_id/u, [{ n: '4' }])
      .on(/UPDATE wallet_lots SET user_id/u, [{ n: '2' }])
      .on(/DELETE FROM wallet_balances/u, [{ n: '1' }]);

    expect(await store.detach(USER)).toEqual({ ledger: 4, lots: 2, balances: 1 });
    expect(rec.sql()[0]).toMatch(/pg_advisory_xact_lock/u);
  });

  it('counts zero when nothing answered, and runs a unit of work in a transaction', async () => {
    const { store } = wallet();
    expect(await store.detach(USER)).toEqual({ ledger: 0, lots: 0, balances: 0 });
    expect(await store.transaction(async () => 1)).toBe(1);
  });
});
