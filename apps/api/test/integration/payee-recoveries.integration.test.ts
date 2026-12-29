/**
 * Taking money back from a payee who was already paid (TASK-340 · `MON-6`),
 * against PostgreSQL.
 *
 * TASK-340's acceptance — **a dispute lost after payout leaves the platform
 * whole once the payee's next payout is made** — on the real tables: a
 * recovery opens for what the payee was sent, the transfer is reversed when
 * the provider allows it, and otherwise the debt is taken from later payouts
 * until nothing is owed, each payout being decided once.
 *
 * The service reads `transactions` for the payouts that paid a charge. This
 * suite gives it a table of that name with the columns it reads, so the test
 * is about the recovery's own statements and not the ledger's triggers.
 */

import { DataSource } from 'typeorm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { dataSourceOptionsFrom } from '../../src/infra/database/data-source.options.js';
import { PayeeRecoveries1789020100000 } from '../../src/migrations/1789020100000-PayeeRecoveries.js';
import { PayeeRecoveryService } from '../../src/modules/commerce/recoveries/payee-recovery.service.js';

const env = {
  DATABASE_URL: process.env['DATABASE_URL'] ?? '',
  DATABASE_POOL_MAX: 10,
  OTEL_SERVICE_NAME: 'jeiger-api-integration',
};

const id = (n: number) => `10c10c10-0000-4000-8000-${String(n).padStart(12, '0')}`;
const BUSINESS = id(1);
const GIFT = id(10);
const CHARGE = id(20);
const PAID = id(30);

let dataSource: DataSource;
let reversals: { transferId: string; amount: number; idempotencyKey?: string | undefined }[];
let reversalWorks: boolean;

function service(): PayeeRecoveryService {
  return new PayeeRecoveryService(dataSource, {
    isConfigured: () => true,
    reverseTransfer: async (args: {
      transferId: string;
      amount: number;
      idempotencyKey?: string;
    }) => {
      if (!reversalWorks) throw new Error('Insufficient funds in the account.');
      reversals.push(args);
      return { id: `trr_${String(reversals.length)}`, amount: args.amount };
    },
  } as never);
}

/** A succeeded payout of `net` to the business for the gift. */
async function payout(
  payoutId: string,
  net: number,
  transferId: string | null = 'tr_1',
): Promise<void> {
  await dataSource.query(
    `INSERT INTO transactions (id, type, status, payee_id, provider_ref, amount, fee_amount, gift_id, metadata)
     VALUES ($1, 'payout', 'succeeded', $2, $3, $4, $5, $6, '{}'::jsonb)`,
    [payoutId, BUSINESS, transferId, net + 500, 500, GIFT],
  );
}

const lostGift = { id: CHARGE, type: 'gift', amount: 5000, currency: 'USD', giftId: GIFT };
const row = async () =>
  (await dataSource.query(
    `SELECT amount_minor, recovered_minor, status FROM payee_recoveries ORDER BY created_at`,
  )) as { amount_minor: string; recovered_minor: string; status: string }[];

beforeAll(async () => {
  dataSource = new DataSource(dataSourceOptionsFrom(env));
  await dataSource.initialize();
  await dataSource.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public');
  await dataSource.query(`
    CREATE TABLE transactions (
      id uuid PRIMARY KEY, type text NOT NULL, status text NOT NULL, payee_id uuid,
      provider_ref text, amount bigint NOT NULL, fee_amount bigint NOT NULL DEFAULT 0,
      gift_id uuid, metadata jsonb, created_at timestamptz NOT NULL DEFAULT now()
    )
  `);
  const runner = dataSource.createQueryRunner();
  try {
    await new PayeeRecoveries1789020100000().up(runner);
  } finally {
    await runner.release();
  }
});

beforeEach(async () => {
  await dataSource.query(
    'TRUNCATE payee_recovery_decisions, payee_recovery_entries, payee_recoveries, transactions',
  );
  reversals = [];
  reversalWorks = true;
});

afterAll(async () => {
  await dataSource.destroy();
});

describe('a dispute lost after the payee was paid', () => {
  it('reverses the transfer for what the payee was sent, once however often it is delivered', async () => {
    await payout(PAID, 4500);
    const recoveries = service();
    expect(await recoveries.onChargeLost(lostGift)).toBe(1);
    // Redelivered: nothing more is opened and nothing more is reversed.
    expect(await recoveries.onChargeLost(lostGift)).toBe(0);

    expect(reversals).toEqual([expect.objectContaining({ transferId: 'tr_1', amount: 4500 })]);
    expect(await row()).toEqual([
      { amount_minor: '4500', recovered_minor: '4500', status: 'recovered' },
    ]);
  });

  it('opens nothing when the payee was never paid, or for a charge it cannot trace', async () => {
    expect(await service().onChargeLost(lostGift)).toBe(0);
    await payout(PAID, 4500);
    expect(await service().onChargeLost({ ...lostGift, type: 'ticket' })).toBe(0);
    expect(await row()).toEqual([]);
  });

  it('leaves the platform whole once the payee’s next payouts are made, when the reversal is refused', async () => {
    await payout(PAID, 4500);
    reversalWorks = false;
    const recoveries = service();
    expect(await recoveries.onChargeLost(lostGift)).toBe(1);
    expect(await row()).toEqual([{ amount_minor: '4500', recovered_minor: '0', status: 'open' }]);

    // The business's next payout is 3 000: all of it is held back.
    expect(await recoveries.deductFor(BUSINESS, 'USD', 3000, id(31))).toBe(3000);
    // Retried, it is told the same — whatever has moved since.
    expect(await recoveries.deductFor(BUSINESS, 'USD', 3000, id(31))).toBe(3000);
    expect(await row()).toEqual([
      { amount_minor: '4500', recovered_minor: '3000', status: 'open' },
    ]);

    // The one after is 2 000: the last 1 500 of the debt is held, 500 goes out.
    expect(await recoveries.deductFor(BUSINESS, 'USD', 2000, id(32))).toBe(1500);
    expect(await row()).toEqual([
      { amount_minor: '4500', recovered_minor: '4500', status: 'recovered' },
    ]);
    // Nothing is owed: later payouts go out whole, and stay whole on a retry.
    expect(await recoveries.deductFor(BUSINESS, 'USD', 2000, id(33))).toBe(0);
    expect(await recoveries.deductFor(BUSINESS, 'USD', 2000, id(33))).toBe(0);

    const list = await recoveries.list({});
    expect(list.outstanding).toEqual([]);
    expect(list.items[0]).toMatchObject({
      payeeId: BUSINESS,
      amountMinor: 4500,
      status: 'recovered',
    });
  });

  it('holds back only debts in the payout’s currency, and only that payee’s', async () => {
    await payout(PAID, 4500);
    reversalWorks = false;
    const recoveries = service();
    await recoveries.onChargeLost(lostGift);
    expect(await recoveries.deductFor(BUSINESS, 'CAD', 3000, id(41))).toBe(0);
    expect(await recoveries.deductFor(id(2), 'USD', 3000, id(42))).toBe(0);
    expect((await recoveries.list({ status: 'open' })).outstanding).toEqual([
      { currency: 'USD', amountMinor: 4500 },
    ]);
  });

  it('decides a payout once when its attempts race', async () => {
    await payout(PAID, 4500);
    reversalWorks = false;
    const recoveries = service();
    await recoveries.onChargeLost(lostGift);
    const answers = await Promise.all(
      Array.from({ length: 6 }, () => recoveries.deductFor(BUSINESS, 'USD', 1000, id(51))),
    );
    expect(new Set(answers)).toEqual(new Set([1000]));
    expect(await row()).toEqual([
      { amount_minor: '4500', recovered_minor: '1000', status: 'open' },
    ]);
  });

  it('never records more as recovered than was owed', async () => {
    await payout(PAID, 4500);
    reversalWorks = false;
    await service().onChargeLost(lostGift);
    await expect(
      dataSource.query(`UPDATE payee_recoveries SET recovered_minor = 4501`),
    ).rejects.toThrow(/payee_recoveries_amount_check/u);
    await expect(
      dataSource.query(`UPDATE payee_recoveries SET status = 'recovered'`),
    ).rejects.toThrow(/payee_recoveries_done_check/u);
  });
});
