/* oxlint-disable no-await-in-loop -- a sweep pays one event at a time on
   purpose: each takes that event's payout row FOR UPDATE and calls Stripe, and
   a parallel batch would hold every connection at once. */
/**
 * Paying the organizer — `RSVP-4` (P86b; feature map §14 row 5 "payouts";
 * ADR-104).
 *
 * ## One transfer per event, not one per ticket
 *
 * `event_ticket_payouts` is keyed on the event. An organizer is paid once, for
 * everything that settled, `ticket.payout_delay_hours` after the event ends —
 * which is `settlementPayoutDueAt`'s shape for a venue (ADR-085), and for the
 * same reason: a Connect transfer per ticket sold would be noise in two
 * dashboards and a fee in one.
 *
 * ## There is no ticket commission
 *
 * Feature map §39 prices only the buyer-side `ticket_fee` for this stream, so
 * the organizer is paid the **face value after discounts and refunds** and
 * JEIGER takes nothing out of it (`ticketOrderProceeds`). A commission added
 * later is a new `FEE_STREAMS` entry and exactly one place in this file (PRD §12
 * q646) — writing it down is what stops somebody assuming there already is one.
 *
 * ## Never throws; the outcome is the row
 *
 * `SettlementPayoutService`'s posture. A transfer that fails leaves
 * `status: 'failed'` with a reason on it, retryable from the console, rather
 * than a job that keeps dying. The idempotency key is the **event**, so a retry
 * can never pay twice.
 *
 * ## What is not paid out
 *
 * A `disputed` order's money is counted as collected — the card network has not
 * decided — but its *event* is not paid while a dispute is open, because paying
 * out money that may be taken back is how a platform ends up chasing an
 * organizer. `charged_back` money has already gone and is simply not collected.
 */

import { Inject, Injectable, Logger, Optional } from '@nestjs/common';

import { ConfigStore } from '../../config/config-store.service.js';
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
import { EVENT_RSVPS, type EventRsvpsPort } from '../../event/rsvps/event-rsvps.port.js';
import { RsvpNotifier } from '../notifications/rsvp-notifier.service.js';
import { TicketStore } from './ticket.store.js';
import { TicketTimers, type TicketPayoutJob } from './ticket-timers.service.js';

/** Why an event's takings are not going anywhere yet. */
export type PayoutBlock = 'no_payout_account' | 'payouts_disabled' | 'nothing_owed' | null;

@Injectable()
export class TicketPayoutService {
  private readonly logger = new Logger(TicketPayoutService.name);

  constructor(
    private readonly store: TicketStore,
    private readonly timers: TicketTimers,
    @Inject(EVENT_RSVPS) private readonly events: EventRsvpsPort,
    @Inject(PAYOUT_ACCOUNTS) private readonly payouts: PayoutAccountsPort,
    @Inject(LEDGER) private readonly ledger: LedgerPort,
    @Inject(STRIPE_GATEWAY) private readonly stripe: StripeGatewayPort,
    private readonly config: ConfigStore,
    private readonly notifier: RsvpNotifier,
    // TASK-340. Optional and last, so a hand-built service holds nothing back and needs no stub.
    @Optional() @Inject(PAYEE_RECOVERIES) private readonly recoveries?: PayeeRecoveriesPort,
  ) {}

  /** The delayed job. Re-checks the instant it was scheduled for, under the lock. */
  async payoutDue(job: TicketPayoutJob, now: Date = new Date()): Promise<boolean> {
    const row = await this.store.findPayout(job.eventId);
    if (row === null) return false;
    // The P82a rule: a job left behind by a rescheduled event does nothing.
    if (row.payoutDueAt.getTime() !== job.dueAt) return false;
    return this.execute(job.eventId, now);
  }

  /**
   * Pay one event's organizer.
   *
   * Idempotent on the row's status: a second call while a transfer is in flight
   * finds `pending` and does nothing, and a retry after a failure re-uses the
   * same Stripe idempotency key.
   */
  async execute(eventId: string, now: Date = new Date()): Promise<boolean> {
    const claimed = await this.store.transaction(async (manager) => {
      const row = await this.store.findPayoutForUpdate(manager, eventId);
      if (row === null || (row.status !== 'none' && row.status !== 'failed')) return null;
      if (row.payoutDueAt.getTime() > now.getTime()) return null;
      await this.store.patchPayout(manager, eventId, { status: 'pending', failureReason: null });
      return row;
    });
    if (claimed === null) return false;

    const blocked = await this.blockedReason(eventId);
    if (blocked !== null) {
      await this.store.transaction((manager) =>
        this.store.patchPayout(manager, eventId, {
          status: claimed.transactionId === null ? 'none' : 'failed',
          failureReason: blocked,
        }),
      );
      return false;
    }

    const { proceeds, currency } = await this.store.proceedsFor(eventId);
    const facts = await this.events.factsFor(eventId);
    const organizerId = facts?.organizerUserId ?? null;
    const account =
      organizerId === null ? null : await this.payouts.payableAccount('user', organizerId);
    if (account === null || proceeds <= 0 || currency === null) {
      await this.store.transaction((manager) =>
        this.store.patchPayout(manager, eventId, {
          status: claimed.transactionId === null ? 'none' : 'failed',
          failureReason: account === null ? 'no_payout_account' : 'nothing_owed',
        }),
      );
      return false;
    }

    /*
     * The ledger row before the provider, as everywhere. A `payout` has no
     * stream and no fee: §39 prices no commission on this movement, so the
     * gross and the transfer are the same number.
     */
    let transaction;
    try {
      transaction = await this.ledger.record({
        type: 'payout',
        payeeId: organizerId,
        eventId,
        amount: proceeds,
        feeAmount: 0,
        taxAmount: 0,
        currency,
        surface: 'system',
        provider: 'stripe',
        status: 'pending',
        metadata: { kind: 'ticket_payout' },
      });
    } catch (error) {
      await this.fail(eventId, error);
      return false;
    }
    await this.store.transaction((manager) =>
      this.store.patchPayout(manager, eventId, {
        transactionId: transaction.id,
        amountMinor: String(proceeds),
      }),
    );

    try {
      /*
       * TASK-340 · what this organizer still owes for an earlier lost charge is
       * held back from what they are sent now. Decided once per payout — and an
       * event's payout is the **event**, as its Stripe key is: a retry records a
       * new ledger row, so the row's id would be asked a second, different time.
       */
      const owing =
        organizerId === null
          ? undefined
          : await this.recoveries?.deductFor(organizerId, currency, proceeds, eventId);
      const held = Math.min(proceeds, owing ?? 0);
      if (held > 0 && held >= proceeds) {
        // The debt took all of it: nothing to transfer.
        await this.ledger.advance(transaction.id, 'succeeded');
      } else {
        const transfer = await this.stripe.createTransfer({
          destination: account.stripeAccountId,
          amount: proceeds - held,
          currency,
          transferGroup: `event-tickets:${eventId}`,
          idempotencyKey: `ticket-payout:${eventId}`,
          metadata: { jeiger_event_id: eventId, jeiger_transaction_id: transaction.id },
        });
        await this.ledger.advance(transaction.id, 'succeeded', transfer.id);
      }
    } catch (error) {
      await this.fail(eventId, error);
      return false;
    }

    await this.store.transaction((manager) =>
      this.store.patchPayout(manager, eventId, {
        status: 'paid',
        paidOutAt: now,
        failureReason: null,
      }),
    );
    await this.sayPaid(transaction.id, eventId);
    if (facts !== undefined && organizerId !== null) {
      await this.notifier.ticketPayoutSent(facts, organizerId, proceeds, currency);
    }
    return true;
  }

  /**
   * TASK-340 · which orders this payout paid, and how much of it was for each:
   * every collected order's face value after discounts and refunds, as
   * `proceedsFor` summed them. Said once and kept only when the lines add up to
   * exactly what was sent, so an order that moved between the two reads leaves
   * the payout untraced rather than wrongly divided. Never throws.
   */
  private async sayPaid(payoutTransactionId: string, eventId: string): Promise<void> {
    if (this.recoveries === undefined) return;
    try {
      const lines = await this.store.proceedsLinesFor(eventId);
      await this.recoveries.recordPaid(payoutTransactionId, lines);
    } catch (error) {
      this.logger.warn(
        `ticket payout for event ${eventId}: its orders could not be listed; it is not traced: ` +
          (error instanceof Error ? error.message : 'unknown error'),
      );
    }
  }

  /**
   * Why this event's takings are not moving. Shown on the organizer's Money
   * page — a figure nobody will ever be paid must say so rather than sit at
   * "pending" for ever (the P85e rule).
   */
  async blockedReason(eventId: string): Promise<PayoutBlock> {
    const facts = await this.events.factsFor(eventId);
    const organizerId = facts?.organizerUserId ?? null;
    if (organizerId === null) return 'no_payout_account';
    if ((await this.payouts.payableAccount('user', organizerId)) === null) {
      return 'no_payout_account';
    }
    const orders = await this.store.ordersFor(eventId, 500);
    if (orders.some((order) => order.status === 'disputed')) return 'payouts_disabled';
    const { proceeds } = await this.store.proceedsFor(eventId);
    return proceeds > 0 ? null : 'nothing_owed';
  }

  /** Payouts nothing picked up — a job that never ran, or a failure worth another try. */
  async sweep(now: Date, limit: number): Promise<number> {
    const due = await this.store.duePayouts(now, limit);
    let paid = 0;
    for (const row of due) {
      if (await this.execute(row.eventId, now)) paid += 1;
    }
    return paid;
  }

  /** An event moved: the payout follows it, and so does its job. */
  async reschedule(eventId: string, now: Date = new Date()): Promise<void> {
    const row = await this.store.findPayout(eventId);
    if (row === null || row.status === 'paid' || row.status === 'pending') return;
    const facts = await this.events.factsFor(eventId);
    if (facts === undefined) return;
    const delayHours = await this.config.get('ticket.payout_delay_hours');
    const ends =
      facts.startsAt === null
        ? now
        : new Date(facts.startsAt.getTime() + (facts.durationMin ?? 0) * 60_000);
    const dueAt = new Date(ends.getTime() + delayHours * 3_600_000);
    if (dueAt.getTime() === row.payoutDueAt.getTime()) return;
    await this.store.transaction((manager) =>
      this.store.patchPayout(manager, eventId, { payoutDueAt: dueAt }),
    );
    await this.timers.schedulePayout(eventId, dueAt, now);
  }

  private async fail(eventId: string, error: unknown): Promise<void> {
    const message = error instanceof Error ? error.message : 'unknown error';
    this.logger.error(`ticket payout for event ${eventId} failed: ${message}`);
    await this.store.transaction(async (manager) => {
      const row = await this.store.findPayoutForUpdate(manager, eventId);
      await this.store.patchPayout(manager, eventId, {
        // `failed` needs a row to point at; without one the state is still `none`.
        status: row?.transactionId === null ? 'none' : 'failed',
        failureReason: message.slice(0, 200),
      });
    });
  }
}
