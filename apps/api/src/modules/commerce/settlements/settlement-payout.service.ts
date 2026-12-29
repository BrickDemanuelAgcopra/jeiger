/**
 * A settlement's money going out (P77 · `CS-8`, `PAY-3`; PDD §13 "venue payout
 * uses Stripe Connect transfers minus commission", §20 "venue refund rules";
 * ADR-085): the venue paid after its event, a cancellation's refunds and the
 * deposit it keeps, and finance's refund, cancel and retry.
 *
 * ## The payout
 *
 * At `payout_due_at` (the event's end), a `collected` settlement pays its venue
 * **only for a booking the venue accepted** (`VENUE_BOOKING_FACTS`) and **only
 * to a payouts-enabled Connect account**; either missing puts it `on_hold` for
 * finance, and nothing is transferred. The `payout` ledger row is recorded
 * `pending` before Stripe is asked and is **gross** (q470): its amount is what
 * was collected less the charges' settlement commission, its fee the
 * `commission_venue_booking` resolved for the venue's country, and the transfer
 * the difference (`settlementPayoutFor`). The transfer carries
 * `settlement-payout:<id>`, so a retry cannot pay twice.
 *
 * ## A cancellation
 *
 * Unpaid shares are cancelled and their open intents cancelled at Stripe.
 * Paid shares are refunded in full, **except** that when the venue had
 * accepted the booking and `settlement.deposit_retained_on_cancel` holds, the
 * venue's deposit (`depositPct` of the total, never more than was collected)
 * is kept — taken from the payers in proportion to what they paid
 * (`cancellationRefunds`) — and paid to the venue.
 *
 * Decide, commit, then move money: every refund is keyed on its charge and
 * amount, so a retry of a refund that failed half way cannot refund twice.
 */

import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import {
  cancellationRefunds,
  canTransitionSettlement,
  OPEN_SETTLEMENT_STATUSES,
  PAID_SETTLEMENT_CHARGE_STATUSES,
  settlementPayoutFor,
  type SettlementCloseReason,
} from '@jeiger/contracts';

import { AuditService } from '../../config/audit.service.js';
import { ConfigStore } from '../../config/config-store.service.js';
import {
  FEE_ENGINE,
  FeeCurrencyMismatchError,
  type FeeEnginePort,
} from '../../monetization/fees/fee.port.js';
import {
  VENUE_BOOKING_FACTS,
  type VenueBookingFactsPort,
} from '../../restaurant/venue-booking-facts.port.js';
import { ConnectService } from '../connect/connect.service.js';
import { LedgerService } from '../ledger/ledger.service.js';
import { PayeeRecoveryService } from '../recoveries/payee-recovery.service.js';
import { RefundService } from '../refunds/refund.service.js';
import { STRIPE_GATEWAY, type StripeGatewayPort } from '../stripe/stripe.gateway.js';
import { CommerceMetrics } from '../webhooks/commerce-metrics.js';
import { SettlementAnnouncer } from './settlement-announcer.js';
import {
  settlementPayee,
  type SettlementChargeRow,
  type SettlementRow,
} from './settlement.entity.js';
import {
  SettlementRejectedError,
  SettlementService,
  chargeMoney,
  contextOf,
  settlementMoney,
} from './settlement.service.js';
import { SettlementStore, type SettlementActor } from './settlement.store.js';

const SYSTEM: SettlementActor = { type: 'system', id: null };

/** What a closing decision leaves to do once it has committed. */
interface Closing {
  readonly settlement: SettlementRow;
  readonly cancelledTransactions: readonly string[];
  readonly refunds: readonly { readonly chargeId: string; readonly amount: number }[];
  readonly retained: number;
}

@Injectable()
export class SettlementPayoutService {
  private readonly logger = new Logger(SettlementPayoutService.name);

  constructor(
    private readonly store: SettlementStore,
    private readonly settlements: SettlementService,
    private readonly config: ConfigStore,
    private readonly ledger: LedgerService,
    private readonly refunds: RefundService,
    private readonly connect: ConnectService,
    private readonly announcer: SettlementAnnouncer,
    private readonly audit: AuditService,
    private readonly metrics: CommerceMetrics,
    @Inject(FEE_ENGINE) private readonly fees: FeeEnginePort,
    @Inject(STRIPE_GATEWAY) private readonly stripe: StripeGatewayPort,
    @Inject(VENUE_BOOKING_FACTS) private readonly bookings: VenueBookingFactsPort,
    // TASK-340. Optional and last, so a hand-built service holds nothing back and needs no stub.
    @Optional() private readonly recoveries?: PayeeRecoveryService,
  ) {}

  /*
   * -------------------------------------------------------------------- payout
   */

  /**
   * The payout time arrived. `dueAt` is the instant the job carried (`null`
   * from the sweep); a job for an instant the settlement no longer has does
   * nothing.
   */
  async payoutDue(settlementId: string, dueAt: number | null, now = new Date()): Promise<void> {
    const pre = await this.store.findById(settlementId);
    if (pre?.status !== 'collected' || pre.payoutStatus !== 'none') return;
    if (dueAt !== null && pre.payoutDueAt.getTime() !== dueAt) return;
    if (pre.payoutDueAt.getTime() > now.getTime()) return;

    const [booking, payable] = await Promise.all([
      this.bookings.bookingFor(pre.eventId),
      this.settlements.payeePayable(pre),
    ]);
    const decided = await this.store.transaction(async (manager) => {
      const settlement = await this.store.lockSettlement(manager, settlementId);
      if (settlement?.status !== 'collected' || settlement.payoutStatus !== 'none') return null;
      // TASK-222: an organizer's settlement has no venue booking to wait for.
      const organizerPaid = settlementPayee(settlement)?.ownerType === 'user';
      if (
        !organizerPaid &&
        (booking?.status !== 'accepted' || booking.businessId !== settlement.venueBusinessId)
      ) {
        await this.settlements.hold(manager, settlement, 'venue_booking_not_accepted');
        return { settlement, go: false };
      }
      if (!payable) {
        await this.settlements.hold(manager, settlement, 'venue_not_payable');
        return { settlement, go: false };
      }
      await this.store.patchSettlement(manager, settlement.id, { payoutStatus: 'pending' });
      return { settlement, go: true };
    });
    if (decided === null) return;
    if (!decided.go) {
      await this.announcer.changed(decided.settlement, 'held');
      this.metrics.recordSettlementPayout('held');
      return;
    }
    await this.execute(settlementId, null, now);
  }

  /**
   * Record the payout row, transfer, and mark the settlement paid out. Never
   * throws; the outcome is `payout_status`.
   *
   * @param gross A cancellation's retained deposit; `null` computes it from the charges.
   */
  async execute(settlementId: string, gross: number | null, now = new Date()): Promise<void> {
    const settlement = await this.store.findById(settlementId);
    const payee = settlement === null ? null : settlementPayee(settlement);
    if (settlement === null || settlement.payoutStatus === 'paid' || payee === null) {
      return;
    }
    // TASK-222 (q1342): an organizer is paid what was collected less the
    // `commission_costshare` fee already taken on each share — no venue commission.
    const payoutStream =
      payee.ownerType === 'business' ? 'commission_venue_booking' : settlement.stream;
    const charges = await this.store.chargesOf(settlementId);
    const held = charges.filter((charge) =>
      PAID_SETTLEMENT_CHARGE_STATUSES.includes(charge.status),
    );
    const collected = held.reduce((total, charge) => {
      const money = chargeMoney(charge);
      return total + money.amount - money.refunded;
    }, 0);
    const chargeFees = held.reduce((total, charge) => total + chargeMoney(charge).fee, 0);

    try {
      let base = gross ?? settlementPayoutFor({ collected, chargeFees, venueCommission: 0 }).gross;
      base = Math.max(0, base);
      let commission = 0;
      let feeScheduleId: string | null = null;
      // An organizer's payout (TASK-222) carries no venue commission.
      if (payee.ownerType === 'business') {
        try {
          const resolved = await this.fees.resolveFee(
            { stream: 'commission_venue_booking', ...contextOf(settlement) },
            base,
            settlement.currency,
          );
          commission = resolved.feeAmount;
          feeScheduleId = resolved.row?.id ?? null;
        } catch (error) {
          if (!(error instanceof FeeCurrencyMismatchError)) throw error;
          this.logger.error(
            `venue commission not priced in ${settlement.currency}: ${error.message}`,
          );
        }
      }
      const payout = settlementPayoutFor({
        collected: base,
        chargeFees: 0,
        venueCommission: commission,
      });

      let transactionId = settlement.payoutTransactionId;
      if (transactionId === null) {
        const row = await this.ledger.record({
          type: 'payout',
          payerId: null,
          payeeId: payee.id,
          eventId: settlement.eventId,
          amount: payout.gross,
          feeAmount: payout.fee,
          taxAmount: 0,
          currency: settlement.currency,
          stream: payoutStream,
          surface: 'system',
          region: settlement.region,
          provider: 'stripe',
          status: 'pending',
          ...(feeScheduleId === null ? {} : { feeScheduleId }),
          metadata: {
            settlement_id: settlement.id,
            transfer_amount: String(payout.transfer),
            kind: gross === null ? 'settlement' : 'retained_deposit',
          },
        });
        transactionId = row.id;
        const id = row.id;
        await this.store.transaction((manager) =>
          this.store.patchSettlement(manager, settlement.id, {
            payoutTransactionId: id,
            payoutStatus: 'pending',
          }),
        );
      }

      let transferId: string | undefined;
      if (payout.transfer > 0) {
        const account = await this.connect.accountFor(payee.ownerType, payee.id);
        if (account === null || !account.payoutsEnabled || !this.stripe.isConfigured()) {
          throw new Error('the payee cannot be paid out now');
        }
        // TASK-340 (q484) · what this payee still owes for an earlier lost charge is held
        // back from what it is sent now. Decided once per payout, so a retry sends the same.
        const owedBack = Math.min(
          payout.transfer,
          (await this.recoveries?.deductFor(
            payee.id,
            settlement.currency,
            payout.transfer,
            transactionId,
          )) ?? 0,
        );
        // When the debt took all of it there is nothing to transfer.
        if (owedBack < payout.transfer) {
          const transfer = await this.stripe.createTransfer({
            destination: account.stripeAccountId,
            amount: payout.transfer - owedBack,
            currency: settlement.currency,
            transferGroup: `settlement:${settlement.id}`,
            idempotencyKey: `settlement-payout:${settlement.id}`,
            metadata: { jeiger_settlement_id: settlement.id, jeiger_transaction_id: transactionId },
          });
          transferId = transfer.id;
        }
      }
      await this.ledger.advance(transactionId, 'succeeded', transferId);
      /*
       * TASK-340 (q484) · which shares this payout paid, and how much of it was
       * for each: what the share collected less its refunds and its own
       * commission. Said only for an event's payout from which no venue
       * commission came out — the commission is priced on the pooled sum, and no
       * document says how it divides between shares (PRD §12 q1523) — and never
       * for a cancellation's retained deposit. Said once; never throws.
       */
      if (gross === null && payout.fee === 0) {
        await this.recoveries?.recordPaid(
          transactionId,
          held.flatMap((charge) => {
            const money = chargeMoney(charge);
            const paidMinor = money.amount - money.refunded - money.fee;
            return charge.transactionId === null || paidMinor <= 0
              ? []
              : [{ chargeTransactionId: charge.transactionId, paidMinor }];
          }),
        );
      }

      const paid = await this.store.transaction(async (manager) => {
        const locked = await this.store.lockSettlement(manager, settlement.id);
        if (locked === null) return null;
        if (canTransitionSettlement(locked.status, 'paid_out')) {
          await this.store.moveSettlement(manager, locked, 'paid_out', SYSTEM, 'venue_paid', {
            payoutStatus: 'paid',
            paidOutAt: now,
            closedAt: now,
            holdReason: null,
            heldFrom: null,
          });
        } else {
          // A cancellation's retained deposit: the settlement stays `refunded`.
          await this.store.patchSettlement(manager, locked.id, {
            payoutStatus: 'paid',
            paidOutAt: now,
          });
        }
        return locked;
      });
      this.metrics.recordSettlementPayout('paid');
      this.metrics.recordSettlementLag(
        'paid_out',
        (now.getTime() - settlement.confirmedAt.getTime()) / 1_000,
      );
      if (paid !== null) await this.announcer.changed(paid, 'paid_out');
    } catch (error) {
      this.logger.error(
        `settlement ${settlementId}: the payout failed and can be retried: ` +
          (error instanceof Error ? error.message : 'unknown error'),
      );
      this.metrics.recordSettlementPayout('failed');
      await this.store
        .transaction(async (manager) => {
          const locked = await this.store.lockSettlement(manager, settlementId);
          if (locked === null) return;
          await this.store.patchSettlement(manager, settlementId, {
            // `failed` needs a row to point at; without one nothing was attempted.
            payoutStatus: locked.payoutTransactionId === null ? 'none' : 'failed',
          });
        })
        .catch(() => undefined);
    }
  }

  /**
   * Finance's "retry payout": a payout that failed, or a settlement held because
   * the venue never accepted the booking, paid on an administrator's word.
   * Audited in the decision's transaction.
   */
  async retryPayout(
    settlementId: string,
    adminId: string,
    now = new Date(),
  ): Promise<SettlementRow> {
    const decided = await this.store.transaction(async (manager) => {
      const settlement = await this.store.lockSettlement(manager, settlementId);
      if (settlement === null)
        throw new SettlementRejectedError('not_found', 'No such settlement.');
      const failed = settlement.status === 'collected' && settlement.payoutStatus === 'failed';
      const heldForBooking =
        settlement.status === 'on_hold' && settlement.holdReason === 'venue_booking_not_accepted';
      if (!failed && !heldForBooking) {
        throw new SettlementRejectedError('not_allowed', 'That settlement has no payout to retry.');
      }
      if (heldForBooking) {
        await this.store.moveSettlement(
          manager,
          settlement,
          'collected',
          { type: 'admin', id: adminId },
          'payout_approved',
          { holdReason: null, heldFrom: null, payoutStatus: 'pending' },
        );
      }
      await this.audit.record(
        {
          actorId: adminId,
          action: 'settlement.payout_retry',
          entityType: 'settlement',
          entityId: settlementId,
          before: { status: settlement.status, payoutStatus: settlement.payoutStatus },
          after: { status: 'collected', payoutStatus: 'pending' },
        },
        manager,
      );
      return settlement;
    });
    await this.execute(decided.id, null, now);
    return (await this.store.findById(settlementId)) ?? decided;
  }

  /** The sweep's half: collected settlements whose payout time passed with no job to show for it. */
  async sweep(now: Date, limit: number): Promise<number> {
    const due = await this.store.dueForPayout(now, limit);
    for (const settlement of due) {
      try {
        // oxlint-disable-next-line no-await-in-loop -- one settlement at a time, each under its own lock.
        await this.payoutDue(settlement.id, null, now);
      } catch (error) {
        this.logger.error(
          `settlement sweep: payout ${settlement.id} failed: ` +
            (error instanceof Error ? error.message : 'unknown error'),
        );
      }
    }
    return due.length;
  }

  /*
   * ------------------------------------------------------------- cancellation
   */

  /**
   * `event.cancelled`: the organizer cancelled a confirmed event. Idempotent — a
   * closed settlement is left alone.
   */
  async eventCancelled(eventId: string, now = new Date()): Promise<void> {
    const pre = await this.store.findByEvent(eventId);
    if (pre === null || !OPEN_SETTLEMENT_STATUSES.includes(pre.status)) return;
    const [booking, retainRule] = await Promise.all([
      this.bookings.bookingFor(eventId),
      this.config.get('settlement.deposit_retained_on_cancel', contextOf(pre)),
    ]);
    const retain =
      retainRule && booking?.status === 'accepted' && booking.businessId === pre.venueBusinessId;
    const closing = await this.close(pre.id, 'event_cancelled', retain, SYSTEM, now, null);
    if (closing !== null) await this.carryOut(closing, now);
  }

  /** Finance refunds every paid share in full and closes the settlement. */
  async refundByAdmin(
    settlementId: string,
    adminId: string,
    now = new Date(),
  ): Promise<SettlementRow> {
    const closing = await this.close(
      settlementId,
      'admin_refunded',
      false,
      { type: 'admin', id: adminId },
      now,
      'refund',
    );
    if (closing === null)
      throw new SettlementRejectedError('not_allowed', 'That settlement cannot be refunded.');
    await this.carryOut(closing, now);
    return (await this.store.findById(settlementId)) ?? closing.settlement;
  }

  /** Finance closes a settlement nobody has paid into. */
  async cancelByAdmin(
    settlementId: string,
    adminId: string,
    now = new Date(),
  ): Promise<SettlementRow> {
    const closing = await this.close(
      settlementId,
      'admin_cancelled',
      false,
      { type: 'admin', id: adminId },
      now,
      'cancel',
    );
    if (closing === null)
      throw new SettlementRejectedError('not_allowed', 'That settlement cannot be cancelled.');
    await this.carryOut(closing, now);
    return (await this.store.findById(settlementId)) ?? closing.settlement;
  }

  /**
   * The decision half of every close: open charges cancelled, the refunds and
   * the retained deposit worked out, the settlement moved — one transaction.
   * `adminAction` narrows what finance may do (`refund` needs a paid share and
   * no open dispute; `cancel` needs no paid share) and audits it.
   */
  private async close(
    settlementId: string,
    reason: SettlementCloseReason,
    retainDeposit: boolean,
    actor: SettlementActor,
    now: Date,
    adminAction: 'refund' | 'cancel' | null,
  ): Promise<Closing | null> {
    return this.store.transaction(async (manager) => {
      const settlement = await this.store.lockSettlement(manager, settlementId);
      if (settlement === null) {
        if (adminAction !== null)
          throw new SettlementRejectedError('not_found', 'No such settlement.');
        return null;
      }
      if (!OPEN_SETTLEMENT_STATUSES.includes(settlement.status)) return null;
      const charges = await this.store.lockCharges(manager, settlementId);
      const paid = charges.filter(
        (charge) => charge.status === 'paid' || charge.status === 'partially_refunded',
      );
      const disputed = charges.some((charge) => charge.status === 'disputed');
      if (adminAction === 'refund' && (paid.length === 0 || disputed)) return null;
      if (adminAction === 'cancel' && (paid.length > 0 || disputed)) return null;

      const cancelledTransactions: string[] = [];
      for (const charge of charges) {
        if (!['scheduled', 'processing', 'action_required'].includes(charge.status)) continue;
        if (charge.transactionId !== null) cancelledTransactions.push(charge.transactionId);
        // oxlint-disable-next-line no-await-in-loop -- one transaction, one connection.
        await this.store.moveCharge(manager, charge, 'cancelled', actor, reason, {
          nextRetryAt: null,
          nextReminderAt: null,
        });
      }

      const refundable = paid.map((charge) => {
        const money = chargeMoney(charge);
        return money.amount - money.refunded;
      });
      const { refunds, retained } = cancellationRefunds(
        refundable,
        settlementMoney(settlement).deposit,
        retainDeposit,
      );
      const to = paid.length === 0 ? 'cancelled' : 'refunded';
      await this.store.moveSettlement(manager, settlement, to, actor, reason, {
        closeReason: reason,
        closedAt: now,
        holdReason: null,
        heldFrom: null,
        retainedAmount: retained,
        ...(retained > 0 ? { payoutStatus: 'pending' as const } : {}),
      });
      if (adminAction !== null && actor.id !== null) {
        await this.audit.record(
          {
            actorId: actor.id,
            action: `settlement.${adminAction}`,
            entityType: 'settlement',
            entityId: settlementId,
            before: { status: settlement.status },
            after: { status: to, refunds: refunds.reduce((a, b) => a + b, 0) },
          },
          manager,
        );
      }
      return {
        settlement: { ...settlement, status: to },
        cancelledTransactions,
        refunds: paid.map((charge, index) => ({
          chargeId: charge.id,
          amount: refunds[index] ?? 0,
        })),
        retained,
      };
    });
  }

  /** What a close leaves to do after it committed: intents cancelled, refunds, the deposit paid. */
  private async carryOut(closing: Closing, now: Date): Promise<void> {
    for (const transactionId of closing.cancelledTransactions) {
      // oxlint-disable-next-line no-await-in-loop -- one intent at a time.
      await this.settlements.cancelOpenIntent(transactionId);
    }
    const title = await this.settlements.titleOf(closing.settlement.eventId);
    for (const refund of closing.refunds) {
      // oxlint-disable-next-line no-await-in-loop -- one refund at a time, each keyed.
      await this.refundCharge(
        closing.settlement,
        refund.chargeId,
        refund.amount,
        closing.retained > 0,
        title,
      );
    }
    if (closing.retained > 0) await this.execute(closing.settlement.id, closing.retained, now);
    await this.announcer.changed(
      closing.settlement,
      closing.settlement.status === 'refunded' ? 'refunded' : 'cancelled',
    );
  }

  /**
   * Refund one paid share. A failure leaves the charge as it was (the console
   * shows it and finance's refund retries it).
   */
  private async refundCharge(
    settlement: SettlementRow,
    chargeId: string,
    amount: number,
    retained: boolean,
    title: string | null,
  ): Promise<void> {
    if (amount <= 0) return;
    const charge = await this.store.findCharge(chargeId);
    if (charge?.transactionId == null) return;
    try {
      await this.refunds.refund({
        transactionId: charge.transactionId,
        actorId: null,
        amount,
        reason: 'requested_by_customer',
        surface: 'system',
        idempotencyKey: `settlement-refund:${charge.id}:${amount}`,
        enforceWindow: false,
      });
    } catch (error) {
      this.logger.error(
        `charge ${chargeId}: the refund of ${amount} was not issued and can be retried: ` +
          (error instanceof Error ? error.message : 'unknown error'),
      );
      return;
    }
    const moved = await this.store.transaction(async (manager) => {
      await this.store.lockSettlement(manager, settlement.id);
      const locked = (await this.store.lockCharges(manager, settlement.id)).find(
        (row) => row.id === chargeId,
      );
      if (locked === undefined) return null;
      const money = chargeMoney(locked);
      const refunded = Math.min(money.amount, money.refunded + amount);
      await this.store.moveCharge(
        manager,
        locked,
        refunded >= money.amount ? 'refunded' : 'partially_refunded',
        SYSTEM,
        'settlement_refunded',
        { refundedAmount: refunded },
      );
      return locked;
    });
    if (moved !== null) {
      await this.announcer.refunded({
        settlement,
        charge: moved as SettlementChargeRow,
        eventTitle: title,
        amount,
        retained,
      });
    }
  }
}
