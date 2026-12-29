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
 */

import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  reservationFeeDeadline,
  reservationFeeRefusal,
  reservationFeeSettled,
  type ConfigContext,
  type CurrencyCode,
  type ReservationFeeDecision,
  type ReservationFeeDecisionWrite,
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
import { ReservationFeeStore, type ReservationFeeChargeRow } from './reservation-fee.store.js';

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
    const [decisions, region] = await Promise.all([
      this.store.listFor(reservationId),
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
      decisions: decisions.map((decision) => toDecision(decision)),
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

  /* ----------------------------------------------------------------- money */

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
      // At most one decision is open: the index admits one standing answer, and
      // only a standing charge is pending or awaiting its payout.
      const row = (await this.store.listFor(reservationId)).find(
        (entry) =>
          entry.decision === 'charge' &&
          (entry.status === 'pending' ||
            (entry.status === 'succeeded' && entry.paidOutAt === null)),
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

function toDecision(row: ReservationFeeChargeRow): ReservationFeeDecision {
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
  };
}
