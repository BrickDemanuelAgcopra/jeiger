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
import { PayoutChargeLines1789020410000 } from '../../src/migrations/1789020410000-PayoutChargeLines.js';
import { BusinessEarningsController } from '../../src/modules/commerce/recoveries/business-earnings.controller.js';
import { PayeeRecoveryService } from '../../src/modules/commerce/recoveries/payee-recovery.service.js';
import { ReservationFeeBillingService } from '../../src/modules/commerce/reservation-fees/reservation-fee-billing.service.js';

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
const ORGANIZER = id(3);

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
      gift_id uuid, metadata jsonb, currency char(3) NOT NULL DEFAULT 'USD', stream text,
      created_at timestamptz NOT NULL DEFAULT now()
    )
  `);
  const runner = dataSource.createQueryRunner();
  try {
    await new PayeeRecoveries1789020100000().up(runner);
    await new PayoutChargeLines1789020410000().up(runner);
  } finally {
    await runner.release();
  }
});

beforeEach(async () => {
  await dataSource.query(
    'TRUNCATE payee_recovery_decisions, payee_recovery_entries, payee_recoveries, payout_charge_lines, transactions',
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

/** A succeeded payout of `net` to the organizer that names no gift: a seller's pooled transfer. */
async function pooledPayout(payoutId: string, net: number, transferId = 'tr_7'): Promise<void> {
  await dataSource.query(
    `INSERT INTO transactions (id, type, status, payee_id, provider_ref, amount, fee_amount, metadata)
     VALUES ($1, 'payout', 'succeeded', $2, $3, $4, 0, '{}'::jsonb)`,
    [payoutId, ORGANIZER, transferId, net],
  );
}

/** A charge on the ledger, as `chargeReturned` reads it. */
async function chargeOf(chargeId: string, type: string, amount: number): Promise<void> {
  await dataSource.query(
    `INSERT INTO transactions (id, type, status, provider_ref, amount, fee_amount, metadata)
     VALUES ($1, $2, 'refunded', 'pi_1', $3, 0, '{}'::jsonb)`,
    [chargeId, type, amount],
  );
}

const linesOf = async (payoutId: string) =>
  (await dataSource.query(
    `SELECT charge_transaction_id AS charge, paid_minor AS paid FROM payout_charge_lines
      WHERE payout_transaction_id = $1 ORDER BY paid_minor`,
    [payoutId],
  )) as { charge: string; paid: string }[];

describe('a payout a seller says paid several charges', () => {
  it('keeps the lines only when they add up to exactly what the payout sent, and once', async () => {
    await pooledPayout(id(70), 9000);
    const recoveries = service();
    const lines = [
      { chargeTransactionId: id(71), paidMinor: 4000 },
      { chargeTransactionId: id(72), paidMinor: 5000 },
    ];
    // Short of what was sent, over it, a line worth nothing, one charge twice, no lines.
    expect(await recoveries.recordPaid(id(70), lines.slice(0, 1))).toBe(false);
    expect(
      await recoveries.recordPaid(id(70), [
        ...lines,
        { chargeTransactionId: id(73), paidMinor: 1 },
      ]),
    ).toBe(false);
    expect(
      await recoveries.recordPaid(id(70), [
        { chargeTransactionId: id(71), paidMinor: 9000 },
        { chargeTransactionId: id(72), paidMinor: 0 },
      ]),
    ).toBe(false);
    expect(
      await recoveries.recordPaid(id(70), [
        { chargeTransactionId: id(71), paidMinor: 4000 },
        { chargeTransactionId: id(71), paidMinor: 5000 },
      ]),
    ).toBe(false);
    expect(await recoveries.recordPaid(id(70), [])).toBe(false);
    // A payout the ledger does not hold.
    expect(await recoveries.recordPaid(id(79), lines)).toBe(false);
    expect(await linesOf(id(70))).toEqual([]);

    expect(await recoveries.recordPaid(id(70), lines)).toBe(true);
    // Said once: a second, different account of the same payout changes nothing.
    expect(
      await recoveries.recordPaid(id(70), [{ chargeTransactionId: id(73), paidMinor: 9000 }]),
    ).toBe(false);
    expect(await linesOf(id(70))).toEqual([
      { charge: id(71), paid: '4000' },
      { charge: id(72), paid: '5000' },
    ]);
  });

  it('takes back only what the payout sent for the lost charge, by a part reversal', async () => {
    await pooledPayout(id(70), 9000);
    const recoveries = service();
    await recoveries.recordPaid(id(70), [
      { chargeTransactionId: id(71), paidMinor: 4000 },
      { chargeTransactionId: id(72), paidMinor: 5000 },
    ]);
    // The buyer paid 4 300: the organizer's 4 000 and a 300 fee that was never theirs.
    const lost = { id: id(71), type: 'ticket', amount: 4300, currency: 'USD' };
    expect(await recoveries.onChargeLost(lost)).toBe(1);
    // Redelivered: nothing more.
    expect(await recoveries.onChargeLost(lost)).toBe(0);
    expect(reversals).toEqual([expect.objectContaining({ transferId: 'tr_7', amount: 4000 })]);
    expect(await row()).toEqual([
      { amount_minor: '4000', recovered_minor: '4000', status: 'recovered' },
    ]);
    expect((await recoveries.list({})).items[0]).toMatchObject({
      payeeId: ORGANIZER,
      reason: 'dispute',
      chargeTransactionId: id(71),
      payoutTransactionId: id(70),
    });
  });

  it('opens nothing for a charge of a payout nobody said anything about', async () => {
    await pooledPayout(id(70), 9000);
    expect(
      await service().onChargeLost({ id: id(71), type: 'donation', amount: 4000, currency: 'USD' }),
    ).toBe(0);
    expect(await row()).toEqual([]);
  });

  it('holds a refused reversal back from the organizer’s later payouts', async () => {
    await pooledPayout(id(70), 9000);
    reversalWorks = false;
    const recoveries = service();
    await recoveries.recordPaid(id(70), [
      { chargeTransactionId: id(71), paidMinor: 4000 },
      { chargeTransactionId: id(72), paidMinor: 5000 },
    ]);
    await recoveries.onChargeLost({
      id: id(72),
      type: 'settlement',
      amount: 5600,
      currency: 'USD',
    });
    expect(await recoveries.deductFor(ORGANIZER, 'USD', 3500, id(74))).toBe(3500);
    expect(await recoveries.deductFor(ORGANIZER, 'USD', 3500, id(75))).toBe(1500);
    expect(await recoveries.deductFor(ORGANIZER, 'USD', 3500, id(76))).toBe(0);
    expect((await recoveries.list({ payeeId: ORGANIZER })).outstanding).toEqual([]);
  });
});

describe('a refund after the payee was paid', () => {
  it('opens the same recovery for the reason refund, once, and a later lost dispute adds nothing', async () => {
    await pooledPayout(id(80), 2000, 'tr_8');
    await chargeOf(id(81), 'dues', 2500);
    reversalWorks = false;
    const recoveries = service();
    await recoveries.recordPaid(id(80), [{ chargeTransactionId: id(81), paidMinor: 2000 }]);

    expect(await recoveries.chargeReturned(id(81))).toBe(1);
    expect(await recoveries.chargeReturned(id(81))).toBe(0);
    expect(
      await recoveries.onChargeLost({ id: id(81), type: 'dues', amount: 2500, currency: 'USD' }),
    ).toBe(0);
    expect(
      (await dataSource.query(
        `SELECT reason, amount_minor, status FROM payee_recoveries`,
      )) as unknown[],
    ).toEqual([{ reason: 'refund', amount_minor: '2000', status: 'open' }]);
    expect(await recoveries.deductFor(ORGANIZER, 'USD', 1500, id(82))).toBe(1500);
  });

  it('opens nothing for a charge the ledger does not hold, or one no payout paid', async () => {
    await chargeOf(id(81), 'dues', 2500);
    const recoveries = service();
    expect(await recoveries.chargeReturned(id(89))).toBe(0);
    expect(await recoveries.chargeReturned(id(81))).toBe(0);
    expect(await row()).toEqual([]);
  });
});

/**
 * The real fee billing over this suite's ledger table: `record`, `advance` and
 * `findById` are the three ledger calls its payout makes, written here as the
 * statements they come to, so the payout's own line is judged by the real
 * `recordPaid` ("adds up to exactly what the payout sent").
 */
function feeBilling(recoveries: PayeeRecoveryService, transfers: { amount: number }[]) {
  const ledger = {
    record: async (entry: {
      payeeId: string;
      amount: number;
      feeAmount: number;
      currency: string;
      metadata: Record<string, string>;
    }) => {
      await dataSource.query(
        `INSERT INTO transactions (id, type, status, payee_id, amount, fee_amount, currency, metadata)
         VALUES ($1, 'payout', 'pending', $2, $3, $4, $5, $6::jsonb)`,
        [
          id(91),
          entry.payeeId,
          entry.amount,
          entry.feeAmount,
          entry.currency,
          JSON.stringify(entry.metadata),
        ],
      );
      return { id: id(91) };
    },
    advance: async (transactionId: string, status: string, providerRef?: string) => {
      await dataSource.query(
        `UPDATE transactions SET status = $2, provider_ref = COALESCE($3, provider_ref) WHERE id = $1`,
        [transactionId, status, providerRef ?? null],
      );
    },
    findById: async (transactionId: string) =>
      (
        (await dataSource.query(`SELECT id, type, status FROM transactions WHERE id = $1`, [
          transactionId,
        ])) as { id: string; type: string; status: string }[]
      )[0] ?? null,
  };
  const stripe = {
    isConfigured: () => true,
    createTransfer: async (args: { amount: number }) => {
      transfers.push({ amount: args.amount });
      return { id: 'tr_fee' };
    },
  };
  const accounts = { payableAccount: async () => ({ stripeAccountId: 'acct_venue' }) };
  return new ReservationFeeBillingService(
    {} as never,
    ledger as never,
    stripe as never,
    accounts as never,
    {} as never,
    recoveries,
  );
}

describe('a reservation fee refunded after the venue was paid (TASK-330)', () => {
  const feePayout = {
    chargeId: id(92),
    chargeTransactionId: id(90),
    reservationId: id(93),
    businessId: BUSINESS,
    amount: 2500,
    feeAmount: 250,
    feeScheduleId: null,
    currency: 'USD' as const,
    region: null,
    payoutTransactionId: null,
  };

  /** The guest's charge on the ledger, as the fee's own charge records it. */
  async function feeCharge(status: string): Promise<void> {
    await dataSource.query(
      `INSERT INTO transactions (id, type, status, provider_ref, amount, fee_amount, metadata)
       VALUES ($1, 'reservation_fee', $2, 'pi_fee', 2500, 250, '{}'::jsonb)`,
      [id(90), status],
    );
  }

  it('says which charge its payout paid, and the whole refund takes the venue’s share back', async () => {
    await feeCharge('succeeded');
    const recoveries = service();
    const transfers: { amount: number }[] = [];
    expect(await feeBilling(recoveries, transfers).payOut(feePayout)).toEqual({
      payoutTransactionId: id(91),
      paid: true,
    });
    // Nothing was owed: the venue is sent the fee less the platform's share, as before.
    expect(transfers).toEqual([{ amount: 2250 }]);
    // The line was kept, so it added up to exactly what the payout sent.
    expect(await linesOf(id(91))).toEqual([{ charge: id(90), paid: '2250' }]);

    // The finance desk's refund returns the whole charge, then says so (`RefundService`).
    await dataSource.query(`UPDATE transactions SET status = 'refunded' WHERE id = $1`, [id(90)]);
    expect(await recoveries.chargeReturned(id(90))).toBe(1);
    expect(await recoveries.chargeReturned(id(90))).toBe(0);
    expect(reversals).toEqual([expect.objectContaining({ transferId: 'tr_fee', amount: 2250 })]);
    expect(
      (await dataSource.query(
        `SELECT reason, amount_minor, status, payee_id FROM payee_recoveries`,
      )) as unknown[],
    ).toEqual([
      { reason: 'refund', amount_minor: '2250', status: 'recovered', payee_id: BUSINESS },
    ]);
  });

  it('holds a refused reversal back from the venue’s next fee payout', async () => {
    await feeCharge('refunded');
    // An earlier fee: paid out, then refunded, and the venue's account could not give it back.
    await dataSource.query(
      `INSERT INTO transactions (id, type, status, payee_id, provider_ref, amount, fee_amount, metadata)
       VALUES ($1, 'payout', 'succeeded', $2, 'tr_old', 2500, 250, '{}'::jsonb)`,
      [id(94), BUSINESS],
    );
    reversalWorks = false;
    const recoveries = service();
    await recoveries.recordPaid(id(94), [{ chargeTransactionId: id(90), paidMinor: 2250 }]);
    expect(await recoveries.chargeReturned(id(90))).toBe(1);

    // The next fee: 4 000 less 400 for the platform is 3 600, of which 2 250 is held back.
    await dataSource.query(
      `INSERT INTO transactions (id, type, status, provider_ref, amount, fee_amount, metadata)
       VALUES ($1, 'reservation_fee', 'succeeded', 'pi_next', 4000, 400, '{}'::jsonb)`,
      [id(95)],
    );
    const transfers: { amount: number }[] = [];
    const next = { ...feePayout, chargeTransactionId: id(95), amount: 4000, feeAmount: 400 };
    const billing = feeBilling(recoveries, transfers);
    expect(await billing.payOut(next)).toMatchObject({ paid: true });
    expect(transfers).toEqual([{ amount: 1350 }]);
    // The line is still the venue's whole share of that fee, so it is kept.
    expect(await linesOf(id(91))).toEqual([{ charge: id(95), paid: '3600' }]);
    expect((await recoveries.list({ payeeId: BUSINESS })).outstanding).toEqual([]);
  });

  it('pays nobody for a fee the guest was given back before the transfer', async () => {
    await feeCharge('refunded');
    const transfers: { amount: number }[] = [];
    expect(await feeBilling(service(), transfers).payOut(feePayout)).toEqual({
      payoutTransactionId: null,
      paid: false,
    });
    expect(transfers).toEqual([]);
    expect(
      (await dataSource.query(`SELECT 1 FROM transactions WHERE type = 'payout'`)) as unknown[],
    ).toEqual([]);
  });
});

describe('a business’s earnings statement', () => {
  it('lists its payouts with what was held back, totals them, and says what is still owed', async () => {
    await payout(PAID, 4500);
    reversalWorks = false;
    const recoveries = service();
    await recoveries.onChargeLost(lostGift);
    // A later voucher payout of 2 000 net, from which 2 000 of the debt is held back.
    await dataSource.query(
      `INSERT INTO transactions (id, type, status, payee_id, provider_ref, amount, fee_amount, metadata)
       VALUES ($1, 'payout', 'succeeded', $2, NULL, 2200, 200, '{"kind":"voucher_payout"}'::jsonb),
              ($3, 'payout', 'pending', $2, NULL, 1000, 100, '{"kind":"voucher_payout"}'::jsonb),
              ($4, 'payout', 'succeeded', $5, 'tr_9', 9000, 0, '{}'::jsonb)`,
      [id(61), BUSINESS, id(62), id(63), id(2)],
    );
    expect(await recoveries.deductFor(BUSINESS, 'USD', 2000, id(61))).toBe(2000);

    const statement = await new BusinessEarningsController(dataSource, recoveries).statement(
      BUSINESS,
      {},
    );
    expect(
      statement.lines
        .map((line) => [line.kind, line.status, line.sentMinor, line.heldBackMinor])
        .toSorted(),
    ).toEqual(
      [
        ['gift', 'succeeded', 4500, 0],
        ['voucher_payout', 'pending', 0, 0],
        ['voucher_payout', 'succeeded', 0, 2000],
      ].toSorted(),
    );
    expect(statement.totals).toEqual([
      {
        currency: 'USD',
        grossMinor: 7200,
        feeMinor: 700,
        sentMinor: 4500,
        heldBackMinor: 2000,
        pendingMinor: 900,
      },
    ]);
    // 4 500 was owed, 2 000 has come back: 2 500 is still held against later payouts.
    expect(statement.owedBack).toEqual([{ currency: 'USD', amountMinor: 2500 }]);
    // Another business's payout is not on it.
    expect(statement.lines.some((line) => line.grossMinor === 9000)).toBe(false);
  });
});
