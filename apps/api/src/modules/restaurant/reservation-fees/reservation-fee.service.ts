/**
 * Charging a no-show or late-cancellation fee (TASK-330 · `RST-8`; PRD §12
 * q1518, answering q537).
 *
 * A reservation has recorded what its policy says is owed since TASK-081a, and
 * nothing moved money. Here a staff member who may manage reservations decides
 * once, with a reason: charge all of it, part of it, or waive it.
 *
 * - **Never automatic.** The only caller is a signed-in person at the venue;
 *   their id is on the row and in the audit log.
 * - **Never more than the policy fixed**, and never after the window
 *   (`reservation.fee_charge_rules`, which has no default: unset, nothing can
 *   be decided).
 * - **Never without a price and a payee.** The platform's share is a
 *   `fee_schedule` row on `reservation_fee`; with no row, or with a venue that
 *   cannot be paid, a charge is refused before any card is touched. A waiver
 *   needs neither.
 * - **The decision commits before money moves** (the gift rule): lock the
 *   reservation → re-judge → write the decision `pending` → commit → charge the
 *   card the guest held the table with → record the answer → pay the venue its
 *   share. Each money call is keyed by the decision, so a retried press reuses
 *   the recorded attempt. A declined card leaves a `failed` row and the fee
 *   open to another decision.
 * - **A charged fee can be given back, whole** (`refund`), by the same people,
 *   with a reason, in the same order: the refund is written `pending` and
 *   audited under the lock, committed, and only then asked of commerce, whose
 *   `RefundService` records the `refund` row, asks the provider and takes the
 *   venue's share back (TASK-340). Never in part: how a part refund divides
 *   between the venue and the platform is undecided (PRD §12 q1523). A refund
 *   that could not be made is kept `failed` and may be asked again; one whose
 *   answer never came is asked again, with the same key, on the next read.
 */

import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  RESERVATION_FEE_SETTLED_STATUSES,
  reservationFeeDeadline,
  reservationFeeRefundRefusal,
  reservationFeeRefusal,
  reservationFeeSettled,
  type ConfigContext,
  type CurrencyCode,
  type ReservationFeeDecision,
  type ReservationFeeDecisionWrite,
  type ReservationFeeRefundRefusal,
  type ReservationFeeRefundWrite,
  type ReservationFeeRefusal,
  type ReservationFeeRules,
  type ReservationFeeView,
} from '@jeiger/contracts';

import { AuditService } from '../../config/audit.service.js';
import { ConfigStore } from '../../config/config-store.service.js';
import {
  RESERVATION_FEE_BILLING,
  type ReservationFeeBillingPort,
} from '../../commerce/reservation-fees/reservation-fee-billing.port.js';
import { FEE_ENGINE, type FeeEnginePort } from '../../monetization/fees/fee.port.js';
import type { ReservationRow } from '../entities/restaurant.entities.js';
import { RestaurantCapabilities } from '../restaurant-capabilities.service.js';
import { RestaurantRejectedError } from '../restaurant.errors.js';
import { RestaurantStore } from '../restaurant.store.js';
import {
  ReservationFeeStore,
  type ReservationFeeChargeRow,
  type ReservationFeeRefundRow,
} from './reservation-fee.store.js';

const SENTENCES: Readonly<Record<ReservationFeeRefusal, string>> = {
  nothing_due: 'This reservation has no fee to charge.',
  not_open: 'Reservation fees cannot be charged here yet.',
  window_closed: 'The time to charge or waive this fee has passed.',
  already_decided: 'This fee has already been decided.',
  too_much: 'That is more than the reservation’s policy allows.',
  no_card: 'The guest did not hold this table with a card, so there is nothing to charge.',
  not_priced: 'Reservation fees cannot be charged here yet.',
  venue_not_payable: 'Set up payouts for this business before charging a fee.',
};

function refused(refusal: ReservationFeeRefusal): RestaurantRejectedError {
  return new RestaurantRejectedError('invalid_transition', SENTENCES[refusal], { refusal });
}

const REFUND_SENTENCES: Readonly<Record<ReservationFeeRefundRefusal, string>> = {
  not_charged: 'This fee was not charged, so there is nothing to refund.',
  waived: 'This fee was waived, so there is nothing to refund.',
  not_settled: 'The bank has not answered the charge yet. It can be refunded once it has.',
  already_refunded: 'This fee has already been refunded.',
};

function refundRefused(refusal: ReservationFeeRefundRefusal): RestaurantRejectedError {
  return new RestaurantRejectedError('invalid_transition', REFUND_SENTENCES[refusal], { refusal });
}

/** The decision that is the reservation's answer, if one stands. At most one does. */
function standingOf(decisions: readonly ReservationFeeChargeRow[]): ReservationFeeChargeRow | null {
  return (
    decisions.find((row) =>
      (RESERVATION_FEE_SETTLED_STATUSES as readonly string[]).includes(row.status),
    ) ?? null
  );
}

/** The newest refund asked for a charge; the rows arrive newest first. */
function refundOf(
  refunds: readonly ReservationFeeRefundRow[],
  chargeId: string,
): ReservationFeeRefundRow | null {
  return refunds.find((row) => row.chargeId === chargeId) ?? null;
}

@Injectable()
export class ReservationFeeService {
  private readonly logger = new Logger(ReservationFeeService.name);

  constructor(
    private readonly reservations: RestaurantStore,
    private readonly store: ReservationFeeStore,
    private readonly capabilities: RestaurantCapabilities,
    private readonly config: ConfigStore,
    private readonly audit: AuditService,
    @Inject(RESERVATION_FEE_BILLING) private readonly billing: ReservationFeeBillingPort,
    @Inject(FEE_ENGINE) private readonly fees: FeeEnginePort,
  ) {}

  /** What is owed, whether it can be decided now, and every decision so far. */
  async view(
    businessId: string,
    reservationId: string,
    now = new Date(),
  ): Promise<ReservationFeeView> {
    const row = await this.own(businessId, reservationId);
    await this.reconcile(reservationId);
    const [decisions, refunds, region] = await Promise.all([
      this.store.listFor(reservationId),
      this.store.listRefundsFor(reservationId),
      this.regionOf(businessId),
    ]);
    const rules = await this.rules(region);
    return {
      dueMinor: row.feeDueMinor,
      currency: (row.feeCurrency as CurrencyCode | null) ?? null,
      hasCard: this.hasCard(row),
      decideBy: reservationFeeDeadline(row.closedAt, rules)?.toISOString() ?? null,
      refusal: reservationFeeRefusal({
        feeDueMinor: row.feeDueMinor,
        closedAt: row.closedAt,
        now,
        rules,
        settled: reservationFeeSettled(decisions.map((decision) => decision.status)),
        hasCard: this.hasCard(row),
      }),
      decisions: decisions.map((decision) => toDecision(decision, refundOf(refunds, decision.id))),
    };
  }

  async decide(
    businessId: string,
    reservationId: string,
    input: ReservationFeeDecisionWrite,
    actorId: string,
    now = new Date(),
  ): Promise<ReservationFeeView> {
    // Everything that reads another module happens before the row lock (P60).
    const seen = await this.own(businessId, reservationId);
    const region = await this.regionOf(businessId);
    const rules = await this.rules(region);
    const amount = input.decision === 'waive' ? 0 : (input.amountMinor ?? seen.feeDueMinor);
    const currency = seen.feeCurrency as CurrencyCode | null;

    let price = { feeMinor: 0, feeScheduleId: null as string | null };
    if (input.decision === 'charge') {
      if (currency === null || seen.feeDueMinor <= 0) throw refused('nothing_due');
      if (amount > seen.feeDueMinor) throw refused('too_much');
      price = await this.price(amount, currency, region);
      if (!(await this.billing.payable(businessId))) throw refused('venue_not_payable');
    }

    const decision = await this.reservations.transaction(async (manager) => {
      const locked = await this.reservations.lockReservation(reservationId, manager);
      if (locked === null || locked.businessId !== businessId) {
        throw new RestaurantRejectedError('not_found', 'Not found.');
      }
      const existing = await this.store.listFor(reservationId, manager);
      const refusal = reservationFeeRefusal({
        feeDueMinor: locked.feeDueMinor,
        closedAt: locked.closedAt,
        now,
        rules,
        settled: reservationFeeSettled(existing.map((row) => row.status)),
        hasCard: this.hasCard(locked),
        decision: input.decision,
        amountMinor: input.decision === 'charge' ? amount : undefined,
      });
      if (refusal !== null) throw refused(refusal);

      const row = await this.store.insert(
        {
          reservationId,
          businessId,
          decidedBy: actorId,
          decision: input.decision,
          status: input.decision === 'waive' ? 'waived' : 'pending',
          amountMinor: amount,
          platformFeeMinor: price.feeMinor,
          feeScheduleId: price.feeScheduleId,
          currency: locked.feeCurrency ?? 'USD',
          reason: input.reason,
        },
        manager,
      );
      await this.audit.record(
        {
          actorId,
          action: input.decision === 'waive' ? 'reservation.fee_waive' : 'reservation.fee_charge',
          entityType: 'reservation',
          entityId: reservationId,
          before: { feeDueMinor: locked.feeDueMinor },
          after: {
            decisionId: row.id,
            decision: input.decision,
            amountMinor: amount,
            platformFeeMinor: price.feeMinor,
            reason: input.reason,
          },
        },
        manager,
      );
      return { row, locked };
    });

    if (input.decision === 'charge') await this.charge(decision.row, decision.locked, region);
    return this.view(businessId, reservationId, now);
  }

  /**
   * Give a charged fee back to the guest, whole. Refused, with the reason, for a
   * fee that was never charged, was waived, has not settled, or already has a
   * refund standing — judged again under the reservation's lock, so two presses
   * make one refund.
   */
  async refund(
    businessId: string,
    reservationId: string,
    input: ReservationFeeRefundWrite,
    actorId: string,
    now = new Date(),
  ): Promise<ReservationFeeView> {
    await this.own(businessId, reservationId);

    const asked = await this.reservations.transaction(async (manager) => {
      const locked = await this.reservations.lockReservation(reservationId, manager);
      if (locked === null || locked.businessId !== businessId) {
        throw new RestaurantRejectedError('not_found', 'Not found.');
      }
      const [decisions, refunds] = await Promise.all([
        this.store.listFor(reservationId, manager),
        this.store.listRefundsFor(reservationId, manager),
      ]);
      const charge = standingOf(decisions);
      const refusal = reservationFeeRefundRefusal(
        charge === null
          ? null
          : {
              decision: charge.decision,
              status: charge.status,
              refund: refundOf(refunds, charge.id),
            },
      );
      if (refusal !== null) throw refundRefused(refusal);
      // A succeeded charge always cites its ledger row; one that does not moved no money.
      if (charge === null || charge.transactionId === null) throw refundRefused('not_charged');

      const row = await this.store.insertRefund(
        {
          chargeId: charge.id,
          reservationId,
          businessId,
          refundedBy: actorId,
          amountMinor: Number(charge.amountMinor),
          currency: charge.currency,
          reason: input.reason,
        },
        manager,
      );
      await this.audit.record(
        {
          actorId,
          action: 'reservation.fee_refund',
          entityType: 'reservation',
          entityId: reservationId,
          before: { decisionId: charge.id, status: charge.status },
          after: {
            refundId: row.id,
            decisionId: charge.id,
            amountMinor: Number(charge.amountMinor),
            reason: input.reason,
          },
        },
        manager,
      );
      return { row, transactionId: charge.transactionId };
    });

    await this.giveBack(asked.row, asked.transactionId);
    return this.view(businessId, reservationId, now);
  }

  /* ----------------------------------------------------------------- money */

  /**
   * After the commit: commerce's refund, and its answer. Never throws. A fault
   * nobody named leaves the refund `pending`, and the next read asks again with
   * the same key, so the guest is refunded once however often this runs.
   */
  private async giveBack(refund: ReservationFeeRefundRow, transactionId: string): Promise<void> {
    try {
      const outcome = await this.billing.refund({
        transactionId,
        actorId: refund.refundedBy,
        reservationId: refund.reservationId,
        chargeId: refund.chargeId,
        idempotencyKey: `reservation-fee-refund:${refund.id}`,
      });
      await this.store.settleRefund(
        refund.id,
        outcome.status === 'refunded'
          ? {
              status: 'succeeded',
              refundTransactionId: outcome.refundTransactionId,
              failureCode: null,
            }
          : { status: 'failed', refundTransactionId: null, failureCode: outcome.code },
      );
    } catch (error) {
      this.logger.error(
        `reservation fee refund ${refund.id}: it could not be completed and will be asked again: ` +
          (error instanceof Error ? error.message : 'unknown error'),
      );
    }
  }

  /** After the commit: the card, the answer, and the venue's share. Never throws. */
  private async charge(
    decision: ReservationFeeChargeRow,
    reservation: ReservationRow,
    region: string | null,
  ): Promise<void> {
    try {
      const outcome = await this.billing.charge({
        reservationId: reservation.id,
        businessId: reservation.businessId,
        payerUserId: reservation.userId ?? '',
        cardMethodId: reservation.cardMethodId ?? '',
        amount: decision.amountMinor,
        feeAmount: decision.platformFeeMinor,
        feeScheduleId: decision.feeScheduleId,
        currency: decision.currency as CurrencyCode,
        region,
        idempotencyKey: `reservation-fee:${decision.id}`,
      });
      const settled = await this.store.settle(decision.id, {
        status:
          outcome.status === 'succeeded'
            ? 'succeeded'
            : outcome.status === 'pending'
              ? 'pending'
              : 'failed',
        transactionId: outcome.transactionId,
        failureCode:
          outcome.status === 'no_method'
            ? 'no_method'
            : outcome.status === 'failed'
              ? (outcome.code ?? 'failed')
              : null,
      });
      if (settled?.status === 'succeeded') await this.payOut(settled, region);
    } catch (error) {
      // The decision stays `pending`; the next read asks the provider where it stands.
      this.logger.error(
        `reservation fee ${decision.id}: the charge could not be completed: ` +
          (error instanceof Error ? error.message : 'unknown error'),
      );
    }
  }

  private async payOut(decision: ReservationFeeChargeRow, region: string | null): Promise<void> {
    const outcome = await this.billing.payOut({
      chargeId: decision.id,
      // TASK-340 · so the payout can say which charge it paid.
      chargeTransactionId: decision.transactionId,
      reservationId: decision.reservationId,
      businessId: decision.businessId,
      amount: decision.amountMinor,
      feeAmount: decision.platformFeeMinor,
      feeScheduleId: decision.feeScheduleId,
      currency: decision.currency as CurrencyCode,
      region,
      payoutTransactionId: decision.payoutTransactionId,
    });
    await this.store.recordPayout(decision.id, outcome.payoutTransactionId, outcome.paid);
  }

  /**
   * Settle on touch: a charge the bank had not answered is asked about, and a
   * share that could not be sent is tried again. A failure is logged; the read
   * still answers what is stored.
   */
  private async reconcile(reservationId: string): Promise<void> {
    try {
      const [decisions, refunds] = await Promise.all([
        this.store.listFor(reservationId),
        this.store.listRefundsFor(reservationId),
      ]);
      // A refund whose answer never came is asked again, with the key it was first asked with.
      const waiting = refunds.find((entry) => entry.status === 'pending');
      const refunded = decisions.find((entry) => entry.id === waiting?.chargeId);
      if (waiting !== undefined && refunded !== undefined && refunded.transactionId !== null) {
        await this.giveBack(waiting, refunded.transactionId);
      }
      // At most one decision is open: the index admits one standing answer, and
      // only a standing charge is pending or awaiting its payout. A charge with a
      // refund standing pays nobody: the money has gone back, or is about to.
      const row = decisions.find(
        (entry) =>
          entry.decision === 'charge' &&
          (entry.status === 'pending' ||
            (entry.status === 'succeeded' && entry.paidOutAt === null)) &&
          !refunds.some((refund) => refund.chargeId === entry.id && refund.status !== 'failed'),
      );
      if (row === undefined) return;
      const region = await this.regionOf(row.businessId);
      let current: ReservationFeeChargeRow | null = row;
      if (row.status === 'pending' && row.transactionId !== null) {
        const status = await this.billing.settle(row.transactionId);
        if (status !== 'pending') {
          current = await this.store.settle(row.id, {
            status,
            transactionId: null,
            failureCode: status === 'failed' ? 'declined' : null,
          });
        }
      }
      if (current?.status === 'succeeded' && current.paidOutAt === null) {
        await this.payOut(current, region);
      }
    } catch (error) {
      this.logger.warn(
        `reservation ${reservationId}: its fee could not be reconciled: ` +
          (error instanceof Error ? error.message : 'unknown error'),
      );
    }
  }

  /* ----------------------------------------------------------------- facts */

  private async own(businessId: string, reservationId: string): Promise<ReservationRow> {
    const row = await this.reservations.findReservation(reservationId);
    if (row === null || row.businessId !== businessId) {
      throw new RestaurantRejectedError('not_found', 'Not found.');
    }
    return row;
  }

  /** A charge needs an account and the card it held the table with. */
  private hasCard(row: ReservationRow): boolean {
    return row.userId !== null && row.cardMethodId !== null;
  }

  private async regionOf(businessId: string): Promise<string | null> {
    return (await this.capabilities.facts(businessId))?.country ?? null;
  }

  /** The window where the venue is, or `null` while nobody has set one. */
  private async rules(region: string | null): Promise<ReservationFeeRules | null> {
    const context: ConfigContext = region === null ? {} : { region };
    try {
      return await this.config.get('reservation.fee_charge_rules', context);
    } catch {
      return null;
    }
  }

  /**
   * The platform's share. **No row, no charge**: the rate is the owner's to
   * set, and a fee taken before one exists would be priced by nobody.
   */
  private async price(
    amount: number,
    currency: CurrencyCode,
    region: string | null,
  ): Promise<{ feeMinor: number; feeScheduleId: string | null }> {
    try {
      const resolved = await this.fees.resolveFee(
        { stream: 'reservation_fee', ...(region === null ? {} : { region }) },
        amount,
        currency,
      );
      if (resolved.row === null || resolved.row === undefined) throw refused('not_priced');
      return { feeMinor: Math.min(resolved.feeAmount, amount), feeScheduleId: resolved.row.id };
    } catch (error) {
      if (error instanceof RestaurantRejectedError) throw error;
      this.logger.warn(
        `reservation fee could not be priced: ${error instanceof Error ? error.message : 'unknown'}`,
      );
      throw refused('not_priced');
    }
  }
}

function toDecision(
  row: ReservationFeeChargeRow,
  refund: ReservationFeeRefundRow | null,
): ReservationFeeDecision {
  return {
    id: row.id,
    decision: row.decision,
    status: row.status,
    amountMinor: Number(row.amountMinor),
    platformFeeMinor: Number(row.platformFeeMinor),
    currency: row.currency as CurrencyCode,
    reason: row.reason,
    decidedBy: row.decidedBy,
    paidOut: row.paidOutAt !== null,
    failureCode: row.failureCode,
    createdAt: new Date(row.createdAt).toISOString(),
    refund:
      refund === null
        ? null
        : {
            id: refund.id,
            status: refund.status,
            amountMinor: Number(refund.amountMinor),
            reason: refund.reason,
            refundedBy: refund.refundedBy,
            failureCode: refund.failureCode,
            createdAt: new Date(refund.createdAt).toISOString(),
          },
  };
}
