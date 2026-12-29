/* oxlint-disable no-await-in-loop -- a sweep pays one charge at a time on
   purpose: each takes the charge FOR UPDATE and calls Stripe, and a parallel
   batch would hold every connection at once. */
/**
 * Paying the organizer — `RSVP-5` (P103a; feature map §14 row 7, §28 row 4
 * "payouts"; ADR-150 §5).
 *
 * ## One transfer per paid period
 *
 * Unlike a ticket payout (one per event, after the event — ADR-104 §7), dues
 * have no "after": a group renews for as long as it exists. So each collected
 * period is paid out on its own, `dues.payout_delay_hours` after it was paid —
 * three days by default, which is the organizer's refund window, because a
 * refund after the money has left would be JEIGER's money rather than theirs
 * (PRD §12 q1025).
 *
 * ## The payout is the dues, not the fee
 *
 * The member paid the dues plus the `dues_fee`. The organizer is paid the dues
 * (`amount_minor`); the fee is JEIGER's and is never part of a transfer.
 *
 * ## Never throws; the outcome is the row
 *
 * `TicketPayoutService`'s posture. A transfer that fails leaves
 * `payout_status: 'failed'` with a reason, retried by the sweep; the Stripe
 * idempotency key is the **charge**, so a retry can never pay twice. A disputed
 * charge is not `paid`, so the sweep never reaches it.
 */

import { Inject, Injectable, Logger, Optional } from '@nestjs/common';

import {
  PAYOUT_ACCOUNTS,
  type PayoutAccountsPort,
} from '../../commerce/connect/payout-accounts.port.js';
import { LEDGER, type LedgerPort } from '../../commerce/ledger/ledger.port.js';
import {
  PAYEE_RECOVERIES,
  type PayeeRecoveriesPort,
} from '../../commerce/recoveries/payee-recoveries.port.js';
import { STRIPE_GATEWAY, type StripeGatewayPort } from '../../commerce/stripe/stripe.gateway.js';
import { minorUnits } from '../tickets/ticket.store.js';
import { DuesNotifier } from './dues-notifier.service.js';
import { DuesStore } from './dues.store.js';
import type { DuesTimerJob } from './dues-timers.service.js';

@Injectable()
export class DuesPayoutService {
  private readonly logger = new Logger(DuesPayoutService.name);

  constructor(
    private readonly store: DuesStore,
    @Inject(PAYOUT_ACCOUNTS) private readonly payouts: PayoutAccountsPort,
    @Inject(LEDGER) private readonly ledger: LedgerPort,
    @Inject(STRIPE_GATEWAY) private readonly stripe: StripeGatewayPort,
    private readonly notifier: DuesNotifier,
    // TASK-340. Optional and last, so a hand-built service holds nothing back and needs no stub.
    @Optional() @Inject(PAYEE_RECOVERIES) private readonly recoveries?: PayeeRecoveriesPort,
  ) {}

  /** The delayed job. A job for an instant the row no longer says does nothing. */
  async payoutDue(job: DuesTimerJob, now: Date = new Date()): Promise<boolean> {
    const charge = await this.store.findCharge(job.id);
    if (charge?.payoutDueAt?.getTime() !== job.dueAt) return false;
    return this.execute(job.id, now);
  }

  /** Pay one collected period to its organizer. Idempotent on the row's payout status. */
  async execute(chargeId: string, now: Date = new Date()): Promise<boolean> {
    const claimed = await this.store.transaction(async (manager) => {
      const charge = await this.store.findChargeForUpdate(manager, chargeId);
      if (charge?.status !== 'paid') return null;
      if (charge.payoutStatus !== 'none' && charge.payoutStatus !== 'failed') return null;
      if (charge.payoutDueAt === null || charge.payoutDueAt.getTime() > now.getTime()) return null;
      await this.store.patchCharge(manager, chargeId, {
        payoutStatus: 'pending',
        payoutFailureReason: null,
      });
      return charge;
    });
    if (claimed === null) return false;

    const account =
      claimed.payeeUserId === null
        ? null
        : await this.payouts.payableAccount('user', claimed.payeeUserId);
    if (account === null) {
      await this.release(chargeId, claimed.payoutTransactionId, 'no_payout_account');
      return false;
    }
    const amount = minorUnits(claimed.amountMinor);

    /*
     * The ledger row before the provider, as everywhere. A `payout` has no
     * stream and no fee: the fee was taken on the member's charge, and the
     * transfer is the dues alone. A retry after a failure re-uses its row.
     */
    let transactionId = claimed.payoutTransactionId;
    if (transactionId === null) {
      try {
        const transaction = await this.ledger.record({
          type: 'payout',
          payeeId: claimed.payeeUserId ?? undefined,
          amount,
          feeAmount: 0,
          taxAmount: 0,
          currency: claimed.currency,
          surface: 'system',
          provider: 'stripe',
          status: 'pending',
          metadata: { kind: 'dues_payout', dues_charge_id: chargeId, group_id: claimed.groupId },
        });
        transactionId = transaction.id;
      } catch (error) {
        await this.release(chargeId, null, messageOf(error));
        return false;
      }
      const recorded = transactionId;
      await this.store.transaction((manager) =>
        this.store.patchCharge(manager, chargeId, { payoutTransactionId: recorded }),
      );
    }

    try {
      // TASK-340 · what this organizer still owes for an earlier lost charge is held back
      // from what they are sent now. Decided once per payout, so a retry sends the same.
      const owing =
        claimed.payeeUserId === null
          ? undefined
          : await this.recoveries?.deductFor(
              claimed.payeeUserId,
              claimed.currency,
              amount,
              transactionId,
            );
      const held = Math.min(amount, owing ?? 0);
      if (held > 0 && held >= amount) {
        // The debt took all of it: nothing to transfer.
        await this.ledger.advance(transactionId, 'succeeded');
      } else {
        const transfer = await this.stripe.createTransfer({
          destination: account.stripeAccountId,
          amount: amount - held,
          currency: claimed.currency,
          transferGroup: `group-dues:${claimed.groupId}`,
          idempotencyKey: `dues-payout:${chargeId}`,
          metadata: { jeiger_dues_charge_id: chargeId, jeiger_transaction_id: transactionId },
        });
        await this.ledger.advance(transactionId, 'succeeded', transfer.id);
      }
    } catch (error) {
      this.logger.error(`dues payout for charge ${chargeId} failed: ${messageOf(error)}`);
      await this.release(chargeId, transactionId, messageOf(error));
      return false;
    }

    await this.store.transaction((manager) =>
      this.store.patchCharge(manager, chargeId, {
        payoutStatus: 'paid',
        paidOutAt: now,
        payoutFailureReason: null,
      }),
    );
    // TASK-340 · this payout paid one charge, all of it: said once, so a dispute lost on
    // that charge later can be taken back from this transfer. Never throws.
    if (claimed.transactionId !== null) {
      await this.recoveries?.recordPaid(transactionId, [
        { chargeTransactionId: claimed.transactionId, paidMinor: amount },
      ]);
    }
    await this.notifier.payoutSent(claimed);
    return true;
  }

  /** Payouts nothing picked up — a job that never ran, or a failure worth another try. */
  async sweep(now: Date, limit: number): Promise<number> {
    const due = await this.store.duePayouts(now, limit);
    let paid = 0;
    for (const charge of due) {
      if (await this.execute(charge.id, now)) paid += 1;
    }
    return paid;
  }

  /** Back to retryable: `failed` needs a ledger row to point at, else `none`. */
  private async release(
    chargeId: string,
    transactionId: string | null,
    reason: string,
  ): Promise<void> {
    await this.store.transaction((manager) =>
      this.store.patchCharge(manager, chargeId, {
        payoutStatus: transactionId === null ? 'none' : 'failed',
        payoutFailureReason: reason.slice(0, 200),
      }),
    );
  }
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : 'unknown error';
}
