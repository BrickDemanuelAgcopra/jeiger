/**
 * Taking money back from a payee who was already paid (TASK-340 · `MON-6`,
 * PRD §12 q467, q484).
 *
 * **When a recovery opens.** A dispute is lost on a charge whose payee's share
 * had been transferred. Which payout paid for a charge is read from the
 * ledger's own rows: a gift's payout carries the gift's id, a voucher's
 * carries the voucher's in its metadata.
 *
 * **Every other seller says so itself.** A settlement, an event's tickets and
 * a campaign's donations pay several charges with one transfer, and dues, a
 * tournament entry and a court payment are paid by modules whose rows this one
 * may not read. Each tells `recordPaid`, once its transfer has gone, which
 * charges the payout paid and how much of it was for each. Those lines are
 * kept only when they add up to exactly what the payout sent, so a recovery
 * never rests on an apportionment somebody guessed; a payout with no lines is
 * not recovered from (PRD §12 q1523).
 *
 * **A refund after payout** opens the same recovery (`chargeReturned`) when the
 * whole of what the payee was owed for the charge went back to the payer.
 *
 * **How it is settled.** First the transfer is reversed at the provider, keyed
 * by the recovery so a retry is the same reversal. If the provider refuses —
 * the account has spent the money — the debt stays `open` and is taken from
 * the payee's later payouts by `deductFor`, oldest first.
 *
 * **`deductFor` is idempotent per payout.** A payout that is retried must send
 * the same amount under the same transfer key, so what was deducted for a
 * payout is recorded against that payout's ledger id and answered again
 * unchanged, however the debts have moved since.
 *
 * Nothing here throws into a payout or a webhook: a recovery that cannot be
 * opened or offset is logged and leaves the payout as it would have been.
 */

import { Inject, Injectable, Logger } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import {
  offsetRecoveries,
  recoveryOwedMinor,
  type PayeeRecovery,
  type PayeeRecoveryList,
  type PayeeRecoveryReason,
  type PayeeRecoveryStatus,
} from '@jeiger/contracts';
import { DataSource, type EntityManager } from 'typeorm';

import { STRIPE_GATEWAY, type StripeGatewayPort } from '../stripe/stripe.gateway.js';
import type { PaidChargeLine, PayeeRecoveriesPort } from './payee-recoveries.port.js';

interface RecoveryRow {
  readonly id: string;
  readonly payeeId: string;
  readonly currency: string;
  readonly reason: PayeeRecoveryReason;
  readonly amountMinor: string;
  readonly recoveredMinor: string;
  readonly status: PayeeRecoveryStatus;
  readonly chargeTransactionId: string;
  readonly payoutTransactionId: string;
  readonly createdAt: Date;
}

const COLUMNS = `
  id, payee_id AS "payeeId", currency, reason, amount_minor AS "amountMinor",
  recovered_minor AS "recoveredMinor", status,
  charge_transaction_id AS "chargeTransactionId",
  payout_transaction_id AS "payoutTransactionId", created_at AS "createdAt"`;

/** A lost charge, as the ledger holds it. */
export interface LostCharge {
  readonly id: string;
  readonly type: string;
  readonly amount: number;
  readonly currency: string;
  readonly giftId?: string | null | undefined;
  readonly metadata?: Readonly<Record<string, unknown>> | null | undefined;
}

interface PaidPayout {
  readonly id: string;
  readonly payeeId: string;
  readonly transferId: string | null;
  readonly transferredMinor: number;
  /** How much of it was for the lost charge: all of it, unless the seller's lines say less. */
  readonly paidMinor: number;
}

interface PayoutRow {
  readonly id: string;
  readonly payeeId: string;
  readonly providerRef: string | null;
  readonly net: string;
  readonly paid?: string | null;
}

@Injectable()
export class PayeeRecoveryService implements PayeeRecoveriesPort {
  private readonly logger = new Logger(PayeeRecoveryService.name);

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(STRIPE_GATEWAY) private readonly stripe: StripeGatewayPort,
  ) {}

  /* ---------------------------------------------------------------- open */

  /**
   * A charge was lost to a dispute. Open a recovery against each payout that
   * had paid its payee, and try to reverse the transfer. Answers how many
   * recoveries it opened; never throws.
   */
  async onChargeLost(charge: LostCharge, reason: PayeeRecoveryReason = 'dispute'): Promise<number> {
    try {
      let lost = charge.amount;
      let opened = 0;
      for (const payout of await this.payoutsFor(charge)) {
        if (lost <= 0) break;
        // Sequential: each payout's claim reduces what is left to ask of the next.
        // eslint-disable-next-line no-await-in-loop
        const recovery = await this.open(charge, payout, lost, reason);
        if (recovery === null) continue;
        lost -= Number(recovery.amountMinor);
        opened += 1;
        // eslint-disable-next-line no-await-in-loop
        await this.reverse(recovery, payout.transferId);
      }
      return opened;
    } catch (error) {
      this.logger.error(
        `charge ${charge.id}: a recovery could not be opened; the payee keeps what they were sent: ` +
          (error instanceof Error ? error.message : 'unknown error'),
      );
      return 0;
    }
  }

  /**
   * The whole of what the payee was owed for a charge went back to the payer
   * after the payee was paid — a refund after payout. The same recovery a lost
   * dispute opens, for the reason `refund`; opens nothing when no payout paid
   * the charge. Answers how many recoveries it opened; never throws.
   */
  async chargeReturned(chargeTransactionId: string): Promise<number> {
    try {
      const rows = (await this.dataSource.query(
        `SELECT id, type, amount, currency, gift_id AS "giftId", metadata
           FROM transactions WHERE id = $1`,
        [chargeTransactionId],
      )) as {
        id: string;
        type: string;
        amount: string;
        currency: string;
        giftId: string | null;
        metadata: Record<string, unknown> | null;
      }[];
      const charge = rows[0];
      if (charge === undefined) return 0;
      return await this.onChargeLost(
        {
          id: charge.id,
          type: charge.type,
          amount: Number(charge.amount),
          currency: charge.currency,
          giftId: charge.giftId,
          metadata: charge.metadata,
        },
        'refund',
      );
    } catch (error) {
      this.logger.error(
        `charge ${chargeTransactionId}: a returned charge could not be read; nothing is recovered: ` +
          (error instanceof Error ? error.message : 'unknown error'),
      );
      return 0;
    }
  }

  /** The succeeded payouts that paid this charge's payee, oldest first. */
  private async payoutsFor(charge: LostCharge): Promise<PaidPayout[]> {
    const voucherId = charge.metadata?.['voucher_id'];
    const by =
      charge.type === 'gift' && typeof charge.giftId === 'string'
        ? { where: `gift_id = $1`, value: charge.giftId }
        : charge.type === 'voucher' && typeof voucherId === 'string'
          ? { where: `metadata ->> 'voucher_id' = $1`, value: voucherId }
          : null;
    // A gift and a voucher are traced by the ledger's own columns, as before.
    if (charge.type === 'gift' || charge.type === 'voucher') {
      if (by === null) return [];
      const rows = (await this.dataSource.query(
        `SELECT id, payee_id AS "payeeId", provider_ref AS "providerRef",
                (amount - fee_amount)::bigint AS net
           FROM transactions
          WHERE type = 'payout' AND status = 'succeeded' AND payee_id IS NOT NULL AND ${by.where}
          ORDER BY created_at, id`,
        [by.value],
      )) as PayoutRow[];
      return rows.map((row) => paidPayoutOf(row));
    }
    // Every other seller: the lines it recorded when its transfer went.
    const rows = (await this.dataSource.query(
      `SELECT t.id, t.payee_id AS "payeeId", t.provider_ref AS "providerRef",
              (t.amount - t.fee_amount)::bigint AS net, l.paid_minor AS paid
         FROM payout_charge_lines l
         JOIN transactions t ON t.id = l.payout_transaction_id
        WHERE l.charge_transaction_id = $1
          AND t.type = 'payout' AND t.status = 'succeeded' AND t.payee_id IS NOT NULL
        ORDER BY t.created_at, t.id`,
      [charge.id],
    )) as PayoutRow[];
    return rows.map((row) => paidPayoutOf(row));
  }

  private async open(
    charge: LostCharge,
    payout: PaidPayout,
    lostMinor: number,
    reason: PayeeRecoveryReason,
  ): Promise<RecoveryRow | null> {
    return this.dataSource.transaction(async (manager) => {
      await this.lock(manager, payout.payeeId);
      const claimed = (await manager.query(
        `SELECT COALESCE(sum(amount_minor), 0)::bigint AS n FROM payee_recoveries
          WHERE payout_transaction_id = $1`,
        [payout.id],
      )) as { n: string }[];
      const owed = Math.min(
        recoveryOwedMinor({
          lostMinor,
          transferredMinor: payout.transferredMinor,
          alreadyClaimedMinor: Number(claimed[0]?.n ?? 0),
        }),
        // Never more than this payout sent the payee for this charge.
        Math.max(0, payout.paidMinor),
      );
      if (owed === 0) return null;
      const rows = (await manager.query(
        `INSERT INTO payee_recoveries
           (payee_id, currency, reason, amount_minor, charge_transaction_id, payout_transaction_id)
         VALUES ($1, $2, $3, $4, $5, $6)
         ON CONFLICT ON CONSTRAINT payee_recoveries_once DO NOTHING
         RETURNING ${COLUMNS}`,
        [payout.payeeId, charge.currency, reason, owed, charge.id, payout.id],
      )) as RecoveryRow[];
      // A redelivered dispute finds the recovery already open and opens nothing more.
      return rows[0] ?? null;
    });
  }

  /** Try the provider's reversal for the whole of a recovery. A refusal leaves it open. */
  private async reverse(recovery: RecoveryRow, transferId: string | null): Promise<void> {
    if (transferId === null || !this.stripe.isConfigured()) return;
    const amount = Number(recovery.amountMinor);
    let reversalId: string;
    try {
      const reversal = await this.stripe.reverseTransfer({
        transferId,
        amount,
        idempotencyKey: `recovery-reversal:${recovery.id}`,
        metadata: { jeiger_recovery_id: recovery.id },
      });
      reversalId = reversal.id;
    } catch (error) {
      this.logger.warn(
        `recovery ${recovery.id}: the transfer could not be reversed; it will be offset against later payouts: ` +
          (error instanceof Error ? error.message : 'unknown error'),
      );
      return;
    }
    await this.dataSource.transaction(async (manager) => {
      await this.lock(manager, recovery.payeeId);
      await this.credit(manager, recovery.id, 'reversal', amount, reversalId);
    });
  }

  /* --------------------------------------------------------------- lines */

  /**
   * A seller says which charges a payout paid, and how much of it was for each.
   * Kept only when the payout is on the ledger, nothing was said about it
   * before, every line is a positive whole amount for a different charge, and
   * the lines add up to exactly what the payout sent (`amount − fee`). Answers
   * whether the lines were kept; never throws.
   */
  async recordPaid(
    payoutTransactionId: string,
    lines: readonly PaidChargeLine[],
  ): Promise<boolean> {
    try {
      const charges = new Set(lines.map((line) => line.chargeTransactionId));
      const sound =
        lines.length > 0 &&
        charges.size === lines.length &&
        lines.every((line) => Number.isSafeInteger(line.paidMinor) && line.paidMinor > 0);
      if (!sound) {
        this.logger.warn(
          `payout ${payoutTransactionId}: its charge lines are not usable; it is not traced`,
        );
        return false;
      }
      const total = lines.reduce((sum, line) => sum + line.paidMinor, 0);
      return await this.dataSource.transaction(async (manager) => {
        await manager.query(
          `SELECT pg_advisory_xact_lock(hashtextextended('payout-lines:' || $1, 0))`,
          [payoutTransactionId],
        );
        const payouts = (await manager.query(
          `SELECT (amount - fee_amount)::bigint AS net FROM transactions
            WHERE id = $1 AND type = 'payout'`,
          [payoutTransactionId],
        )) as { net: string }[];
        const payout = payouts[0];
        if (payout === undefined || Number(payout.net) !== total) {
          this.logger.warn(
            `payout ${payoutTransactionId}: its charge lines add up to ${String(total)}, ` +
              `not to what it sent; it is not traced`,
          );
          return false;
        }
        const said = (await manager.query(
          `SELECT 1 FROM payout_charge_lines WHERE payout_transaction_id = $1 LIMIT 1`,
          [payoutTransactionId],
        )) as unknown[];
        // Said once: a later, different account of the same payout changes nothing.
        if (said.length > 0) return false;
        await manager.query(
          `INSERT INTO payout_charge_lines (payout_transaction_id, charge_transaction_id, paid_minor)
           SELECT $1::uuid, line.charge, line.paid
             FROM unnest($2::uuid[], $3::bigint[]) AS line(charge, paid)`,
          [
            payoutTransactionId,
            lines.map((line) => line.chargeTransactionId),
            lines.map((line) => line.paidMinor),
          ],
        );
        return true;
      });
    } catch (error) {
      this.logger.error(
        `payout ${payoutTransactionId}: its charge lines could not be kept; it is not traced: ` +
          (error instanceof Error ? error.message : 'unknown error'),
      );
      return false;
    }
  }

  /* -------------------------------------------------------------- offset */

  /**
   * What to hold back from a payout of `netMinor` to this payee, for the debts
   * they still owe in this currency. Recorded against the payout, so asking
   * again for the same payout answers the same amount. Never throws: a failure
   * answers 0 and the payout goes out whole.
   */
  async deductFor(
    payeeId: string,
    currency: string,
    netMinor: number,
    payoutTransactionId: string,
  ): Promise<number> {
    if (netMinor <= 0) return 0;
    try {
      return await this.dataSource.transaction(async (manager) => {
        await this.lock(manager, payeeId);
        const already = (await manager.query(
          `SELECT COALESCE(sum(amount_minor), 0)::bigint AS n FROM payee_recovery_entries
            WHERE kind = 'offset' AND reference = $1`,
          [payoutTransactionId],
        )) as { n: string }[];
        const recorded = Number(already[0]?.n ?? 0);
        // Decided once per payout: a retry sends what the first attempt was going to.
        if (recorded > 0) return recorded;
        const marked = (await manager.query(
          `SELECT 1 FROM payee_recovery_decisions WHERE payout_transaction_id = $1`,
          [payoutTransactionId],
        )) as unknown[];
        if (marked.length > 0) return 0;

        const open = (await manager.query(
          `SELECT id, (amount_minor - recovered_minor)::bigint AS outstanding
             FROM payee_recoveries
            WHERE payee_id = $1 AND currency = $2 AND status = 'open'
              -- A payout is never docked for the debt it created itself.
              AND payout_transaction_id <> $3
            ORDER BY created_at, id
            FOR UPDATE`,
          [payeeId, currency, payoutTransactionId],
        )) as { id: string; outstanding: string }[];
        const plan = offsetRecoveries(
          open.map((row) => ({ id: row.id, outstandingMinor: Number(row.outstanding) })),
          netMinor,
        );
        await manager.query(
          `INSERT INTO payee_recovery_decisions (payout_transaction_id, deducted_minor)
           VALUES ($1, $2)`,
          [payoutTransactionId, plan.deductMinor],
        );
        for (const line of plan.lines) {
          // eslint-disable-next-line no-await-in-loop -- a handful of debts, in order.
          await this.credit(
            manager,
            line.recoveryId,
            'offset',
            line.amountMinor,
            payoutTransactionId,
          );
        }
        return plan.deductMinor;
      });
    } catch (error) {
      this.logger.error(
        `payout ${payoutTransactionId}: debts could not be offset; it goes out whole: ` +
          (error instanceof Error ? error.message : 'unknown error'),
      );
      return 0;
    }
  }

  /* --------------------------------------------------------------- reads */

  async list(filter: {
    readonly status?: PayeeRecoveryStatus | undefined;
    readonly payeeId?: string | undefined;
  }): Promise<PayeeRecoveryList> {
    const [rows, outstanding] = await Promise.all([
      this.dataSource.query(
        `SELECT ${COLUMNS} FROM payee_recoveries
          WHERE ($1::text IS NULL OR status = $1) AND ($2::uuid IS NULL OR payee_id = $2)
          ORDER BY created_at DESC, id
          LIMIT 200`,
        [filter.status ?? null, filter.payeeId ?? null],
      ) as Promise<RecoveryRow[]>,
      this.dataSource.query(
        `SELECT currency, sum(amount_minor - recovered_minor)::bigint AS amount
           FROM payee_recoveries
          WHERE status = 'open' AND ($1::uuid IS NULL OR payee_id = $1)
          GROUP BY currency
          ORDER BY currency`,
        [filter.payeeId ?? null],
      ) as Promise<{ currency: string; amount: string }[]>,
    ]);
    return {
      items: rows.map((row) => toRecovery(row)),
      outstanding: outstanding.map((row) => ({
        currency: row.currency,
        amountMinor: Number(row.amount),
      })),
    };
  }

  /* -------------------------------------------------------------- inside */

  /** One lock per payee, so an offset and a new debt never interleave. */
  private async lock(manager: EntityManager, payeeId: string): Promise<void> {
    await manager.query(
      `SELECT pg_advisory_xact_lock(hashtextextended('payee-recovery:' || $1, 0))`,
      [payeeId],
    );
  }

  /** Record a part that came back, once per (recovery, kind, reference), and move the total. */
  private async credit(
    manager: EntityManager,
    recoveryId: string,
    kind: 'reversal' | 'offset',
    amountMinor: number,
    reference: string,
  ): Promise<void> {
    const written = (await manager.query(
      `WITH entry AS (
         INSERT INTO payee_recovery_entries (recovery_id, kind, amount_minor, reference)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT ON CONSTRAINT payee_recovery_entries_once DO NOTHING
         RETURNING id
       )
       SELECT id FROM entry`,
      [recoveryId, kind, amountMinor, reference],
    )) as unknown[];
    if (written.length === 0) return;
    await manager.query(
      `UPDATE payee_recoveries
          SET recovered_minor = recovered_minor + $2,
              status = CASE WHEN recovered_minor + $2 = amount_minor THEN 'recovered' ELSE status END,
              updated_at = now()
        WHERE id = $1`,
      [recoveryId, amountMinor],
    );
  }
}

function paidPayoutOf(row: PayoutRow): PaidPayout {
  const net = Number(row.net);
  return {
    id: row.id,
    payeeId: row.payeeId,
    // A payout whose net was zero recorded no transfer: its reference is not a transfer id.
    transferId:
      row.providerRef !== null && row.providerRef.startsWith('tr_') ? row.providerRef : null,
    transferredMinor: net,
    paidMinor: row.paid === undefined || row.paid === null ? net : Number(row.paid),
  };
}

function toRecovery(row: RecoveryRow): PayeeRecovery {
  return {
    id: row.id,
    payeeId: row.payeeId,
    currency: row.currency,
    reason: row.reason,
    amountMinor: Number(row.amountMinor),
    recoveredMinor: Number(row.recoveredMinor),
    status: row.status,
    chargeTransactionId: row.chargeTransactionId,
    payoutTransactionId: row.payoutTransactionId,
    createdAt: new Date(row.createdAt).toISOString(),
  };
}
