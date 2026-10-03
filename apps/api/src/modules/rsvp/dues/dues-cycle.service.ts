/* oxlint-disable no-await-in-loop -- a sweep acts on one member at a time on
   purpose: each takes that member's row FOR UPDATE and may call Stripe, and a
   parallel batch would hold every connection at once. */
/**
 * The dues cycle — `RSVP-5`'s "renewals, paid/unpaid, reminders, failed
 * payments" (P103a; feature map §14 row 7; ADR-150 §4).
 *
 * ## The cycle, one period at a time
 *
 * 1. **Renew.** When `next_charge_at` falls due (a trial's end, or the end of
 *    the period paid for) the next period is **opened** as a charge — at the
 *    plan's price *now*, so a price change applies from the next renewal — and
 *    attempted at once.
 * 2. **Attempt.** Off-session on the member's saved card through
 *    `DUES_BILLING`. A new ledger row and a new intent every time (the P77
 *    rule); the attempt is "in flight" while `transaction_id` is set.
 * 3. **Settle.** Paid: the member is `active` through the period, the renewal
 *    after it is scheduled and the organizer's payout is due
 *    `dues.payout_delay_hours` later. Declined: `past_due`, and the period is
 *    tried again at `duesRetryAt` — offsets from the instant it fell due — until
 *    `dues.retry_schedule_hours` is spent, when it **lapses unpaid**.
 *
 * ## Decide, commit, then move money
 *
 * Every transition locks the member's dues and then the charge (`DuesStore`'s
 * one lock order), asks the contracts table, writes the move and its
 * transition row, commits — and only then calls Stripe, sends a notice or
 * schedules a job (the P60 rule). Money never moves inside a transaction that
 * could still roll back.
 *
 * ## Idempotent at every door
 *
 * The renewal job, the retry job, the sweep, `dues.payment.updated` and the
 * member's own read all end here, and any of them may arrive twice:
 *
 * - opening a period is `INSERT … ON CONFLICT (dues_id, period_start) DO
 *   NOTHING` — two workers cannot open one period twice;
 * - an attempt is claimed under the charge's lock and only while nothing is in
 *   flight, so two workers cannot charge one period at once;
 * - a failure is recorded only for the attempt still in flight
 *   (`transaction_id` matches) — a redelivered decline is a no-op;
 * - a success on a period already paid by another attempt, or one that is no
 *   longer owed, is **refunded** rather than kept: money for nothing.
 *
 * ## No plan or region in code
 *
 * Every number is a `dues.*` row resolved for the member's region; the fee is
 * `FEE_ENGINE`'s `dues_fee`; whether the member pays it was asked of them while
 * they were there (`fee.exempt`, PRD §12 q1028).
 */

import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  canTransitionDuesCharge,
  canTransitionMemberDues,
  duesChargeTotal,
  duesNextReminderAt,
  duesPeriodEnd,
  duesRetryAt,
  type ConfigContext,
  type DuesTransitionActor,
  type MemberDuesStatus,
} from '@jeiger/contracts';
import type { EntityManager } from 'typeorm';

import { ConfigStore } from '../../config/config-store.service.js';
import {
  DUES_BILLING,
  DuesBillingRejectedError,
  type DuesBillingPort,
} from '../../commerce/dues/dues-billing.port.js';
import { LEDGER, type LedgerPort } from '../../commerce/ledger/ledger.port.js';
import { ORGANIZER_GROUPS, type OrganizerGroupsPort } from '../../group/organizer-groups.port.js';
import {
  FEE_ENGINE,
  FeeCurrencyMismatchError,
  type FeeEnginePort,
} from '../../monetization/fees/fee.port.js';
import { minorUnits } from '../tickets/ticket.store.js';
import type { DuesChargeRow, GroupDuesPlanRow, MemberDuesRow } from './dues.entity.js';
import { DuesNotifier } from './dues-notifier.service.js';
import { DuesPayoutService } from './dues-payout.service.js';
import { DuesStore, type DuesPatch } from './dues.store.js';
import { DUES_SETTLE_AFTER_MS, DuesTimers } from './dues-timers.service.js';

/** What a period costs, priced once and written on the charge. */
export interface DuesPrice {
  readonly amountMinor: number;
  readonly feeMinor: number;
  readonly feeScheduleId: string | null;
}

/** The fee could not be priced in the plan's currency for this region. */
export class DuesFeeCurrencyError extends Error {
  constructor() {
    super('The dues fee for this region is set in another currency.');
    this.name = 'DuesFeeCurrencyError';
  }
}

/** What one sweep pass did. */
export interface DuesSweepResult {
  readonly acted: number;
  readonly more: boolean;
}

@Injectable()
export class DuesCycleService {
  private readonly logger = new Logger(DuesCycleService.name);

  constructor(
    private readonly store: DuesStore,
    private readonly timers: DuesTimers,
    private readonly notifier: DuesNotifier,
    private readonly payouts: DuesPayoutService,
    @Inject(DUES_BILLING) private readonly billing: DuesBillingPort,
    @Inject(LEDGER) private readonly ledger: LedgerPort,
    @Inject(FEE_ENGINE) private readonly fees: FeeEnginePort,
    @Inject(ORGANIZER_GROUPS) private readonly organizers: OrganizerGroupsPort,
    private readonly config: ConfigStore,
  ) {}

  /*
   * ---------------------------------------------------------------- renewal
   */

  /**
   * One member's renewal has fallen due: end the cycle, waive the period, or
   * open it and charge it. Returns whether anything moved.
   */
  async renew(duesId: string, now: Date = new Date()): Promise<boolean> {
    // The payee and the price need reads of their own; take them before the
    // lock, and re-check everything that matters under it.
    const peek = await this.store.findDues(duesId);
    if (peek === null || !isRenewable(peek, now)) return false;
    const plan = await this.store.findPlan(peek.groupId);
    const payee = await this.organizers.primaryOrganizerOf(peek.groupId).catch(() => null);
    let price: DuesPrice | null = null;
    if (plan !== null && plan.status === 'active' && !peek.waiveNextPeriod) {
      price = await this.price(peek, plan, { strict: false });
    }

    const outcome = await this.store.transaction(async (manager) => {
      const dues = await this.store.findDuesForUpdate(manager, duesId);
      if (dues === null || !isRenewable(dues, now) || dues.currentPeriodEnd === null) return null;

      if (dues.cancelAtPeriodEnd) {
        await this.end(manager, dues, 'system', null, 'cancelled_at_period_end', now);
        return { kind: 'ended' as const };
      }
      if (plan === null || plan.status !== 'active') {
        await this.end(manager, dues, 'system', null, 'plan_retired', now);
        return { kind: 'ended' as const };
      }
      if (plan.currency !== dues.currency || payee === null) {
        // A plan cannot change currency under a live cycle and a group always
        // has a primary organizer while it exists, so either is the group (or
        // its owner) going away: nobody is charged for a payee that is not there.
        await this.end(
          manager,
          dues,
          'system',
          null,
          payee === null ? 'no_organizer' : 'currency_changed',
          now,
        );
        return { kind: 'ended' as const };
      }

      const start = dues.currentPeriodEnd;
      const end = duesPeriodEnd(start, plan.interval, dues.anchorDay);
      const amount = minorUnits(plan.amountMinor);

      if (dues.waiveNextPeriod) {
        const charge = await this.store.insertCharge(manager, {
          duesId: dues.id,
          groupId: dues.groupId,
          payerUserId: dues.userId,
          payeeUserId: payee,
          periodStart: start,
          periodEnd: end,
          currency: dues.currency,
          region: dues.region,
          amountMinor: String(amount),
          feeMinor: '0',
          totalMinor: String(amount),
          feeScheduleId: null,
          feeExempt: dues.feeExempt,
        });
        if (charge === null) return null;
        await this.store.transitionCharge(
          manager,
          charge,
          'waived',
          'system',
          null,
          'waived_in_advance',
          {
            waiveNote: 'Waived in advance by an organizer.',
          },
        );
        const patch: DuesPatch = {
          interval: plan.interval,
          currentPeriodStart: start,
          currentPeriodEnd: end,
          nextChargeAt: end,
          nextReminderAt: await this.nextReminder(dues, end, now),
          waiveNextPeriod: false,
        };
        await this.moveDues(manager, dues, 'active', 'system', null, 'period_waived', patch);
        return { kind: 'waived' as const, dues, end, chargeId: charge.id };
      }

      if (price === null) return null;
      const charge = await this.store.insertCharge(manager, {
        duesId: dues.id,
        groupId: dues.groupId,
        payerUserId: dues.userId,
        payeeUserId: payee,
        periodStart: start,
        periodEnd: end,
        currency: dues.currency,
        region: dues.region,
        amountMinor: String(price.amountMinor),
        feeMinor: String(price.feeMinor),
        totalMinor: String(duesChargeTotal(price.amountMinor, price.feeMinor)),
        feeScheduleId: price.feeScheduleId,
        feeExempt: dues.feeExempt,
      });
      // Somebody else opened this period first: their attempt is the one.
      if (charge === null) return null;
      // Due now — so a crash between this commit and the attempt below is
      // picked up by the sweep's retry half rather than lost.
      await this.store.patchCharge(manager, charge.id, { nextRetryAt: now });
      await this.store.patchDues(manager, dues.id, {
        interval: plan.interval,
        nextChargeAt: null,
        nextReminderAt: null,
      });
      return { kind: 'charge' as const, chargeId: charge.id };
    });

    if (outcome === null) return false;
    if (outcome.kind === 'waived') {
      await this.notifier.waived(outcome.dues, outcome.end, outcome.chargeId);
      await this.scheduleCycle(duesId, now);
      return true;
    }
    if (outcome.kind === 'charge') await this.attempt(outcome.chargeId, now);
    return true;
  }

  /*
   * ---------------------------------------------------------------- attempt
   */

  /**
   * Charge one open period off-session, if an attempt is due and none is in
   * flight. The renewal's first attempt and every retry come through here.
   */
  async attempt(chargeId: string, now: Date = new Date()): Promise<boolean> {
    const claimed = await this.store.transaction(async (manager) => {
      const peek = await this.store.findCharge(chargeId, manager);
      if (peek === null) return null;
      const dues = await this.store.findDuesForUpdate(manager, peek.duesId);
      const charge = await this.store.findChargeForUpdate(manager, chargeId);
      if (dues === null || charge === null || charge.status !== 'open') return null;
      if (charge.transactionId !== null) return null; // in flight
      if (charge.nextRetryAt === null || charge.nextRetryAt.getTime() > now.getTime()) return null;
      // A lapsed or pending member is not charged without being there.
      if (dues.status !== 'trialing' && dues.status !== 'active' && dues.status !== 'past_due') {
        await this.store.patchCharge(manager, chargeId, { nextRetryAt: null });
        return null;
      }
      const attempts = charge.attempts + 1;
      await this.store.patchCharge(manager, chargeId, {
        attempts,
        lastAttemptAt: now,
        nextRetryAt: null,
      });
      return { ...charge, attempts };
    });
    if (claimed === null) return false;
    if (claimed.payerUserId === null) {
      await this.recordFailure(chargeId, null, 'no_payer', now);
      return true;
    }

    const outcome = await this.billing.chargeSaved({
      payerUserId: claimed.payerUserId,
      payeeUserId: claimed.payeeUserId,
      amount: minorUnits(claimed.totalMinor),
      feeAmount: minorUnits(claimed.feeMinor),
      feeScheduleId: claimed.feeScheduleId,
      currency: claimed.currency,
      region: claimed.region,
      reference: chargeId,
      idempotencyKey: `dues-charge:${chargeId}:${claimed.attempts}`,
      metadata: { group_id: claimed.groupId, dues_id: claimed.duesId },
    });

    const transactionId = outcome.transactionId;
    if (transactionId !== null) {
      await this.store.transaction((manager) =>
        this.store.patchCharge(manager, chargeId, { transactionId }),
      );
    }
    if (outcome.status === 'succeeded' && transactionId !== null) {
      await this.markPaid(chargeId, transactionId, now);
    } else if (outcome.status === 'pending') {
      await this.timers.scheduleSettle(chargeId, now, now);
    } else {
      await this.recordFailure(chargeId, transactionId, outcome.code ?? outcome.status, now);
    }
    return true;
  }

  /**
   * On-session: the member is on the page, paying an open period on their
   * default card. Answers the client secret when the card wants them (3-D
   * Secure). Used for the first period and for a period paid by hand.
   *
   * @throws DuesBillingRejectedError
   */
  async checkout(
    chargeId: string,
    now: Date = new Date(),
  ): Promise<{ readonly transactionId: string | null; readonly clientSecret: string | null }> {
    const claimed = await this.store.transaction(async (manager) => {
      const charge = await this.store.findChargeForUpdate(manager, chargeId);
      if (charge === null || charge.status !== 'open' || charge.transactionId !== null) return null;
      const attempts = charge.attempts + 1;
      await this.store.patchCharge(manager, chargeId, {
        attempts,
        lastAttemptAt: now,
        nextRetryAt: null,
      });
      return { ...charge, attempts };
    });
    if (claimed === null || claimed.payerUserId === null) {
      return { transactionId: null, clientSecret: null };
    }

    let result;
    try {
      result = await this.billing.checkout({
        payerUserId: claimed.payerUserId,
        payeeUserId: claimed.payeeUserId,
        amount: minorUnits(claimed.totalMinor),
        feeAmount: minorUnits(claimed.feeMinor),
        feeScheduleId: claimed.feeScheduleId,
        currency: claimed.currency,
        region: claimed.region,
        reference: chargeId,
        idempotencyKey: `dues-charge:${chargeId}:${claimed.attempts}`,
        metadata: { group_id: claimed.groupId, dues_id: claimed.duesId },
      });
    } catch (error) {
      if (error instanceof DuesBillingRejectedError) throw error;
      this.logger.error(
        `dues charge ${chargeId}: the provider did not answer: ` +
          (error instanceof Error ? error.message : String(error)),
      );
      throw error;
    }

    await this.store.transaction((manager) =>
      this.store.patchCharge(manager, chargeId, { transactionId: result.transactionId }),
    );
    if (result.status === 'succeeded') {
      await this.markPaid(chargeId, result.transactionId, now);
    } else if (result.status === 'cancelled') {
      await this.recordFailure(chargeId, result.transactionId, 'payment_cancelled', now);
    } else {
      await this.timers.scheduleSettle(chargeId, now, now);
    }
    return {
      transactionId: result.transactionId,
      clientSecret: result.status === 'requires_action' ? result.clientSecret : null,
    };
  }

  /*
   * ----------------------------------------------------------------- settle
   */

  /**
   * Bring a charge into line with what the ledger says about one of its
   * attempts. The one entry point for a payment outcome, whichever door it came
   * through — the webhook announcement, the settle job, the sweep, a read.
   */
  async settle(
    chargeId: string,
    transactionId: string | null,
    now: Date = new Date(),
  ): Promise<boolean> {
    const charge = await this.store.findCharge(chargeId);
    if (charge === null) return false;
    const txId = transactionId ?? charge.transactionId;
    if (txId === null) return false;
    const row = await this.ledger.findById(txId).catch(() => null);
    if (row === null) return false;

    switch (row.status) {
      case 'succeeded':
      case 'partially_refunded': {
        if (charge.status === 'disputed' && charge.paidTransactionId === txId) {
          return this.disputeClosed(chargeId, true, now);
        }
        return this.markPaid(chargeId, txId, now);
      }
      case 'failed':
      case 'cancelled': {
        return this.recordFailure(chargeId, txId, `payment_${row.status}`, now);
      }
      case 'disputed': {
        return charge.paidTransactionId === txId ? this.disputeOpened(chargeId, now) : false;
      }
      case 'reversed': {
        return charge.paidTransactionId === txId ? this.disputeClosed(chargeId, false, now) : false;
      }
      default: {
        // `pending` or `requires_action`: still deciding. `refunded`: our own
        // refund, recorded where it was made.
        return false;
      }
    }
  }

  /** The money arrived. The member is paid through the period; the organizer's payout is due. */
  async markPaid(
    chargeId: string,
    transactionId: string,
    now: Date = new Date(),
  ): Promise<boolean> {
    const peek = await this.store.findCharge(chargeId);
    if (peek === null) return false;
    const delayHours = await this.config.get('dues.payout_delay_hours', regionOf(peek.region));
    const reminderHours = await this.reminderHours(peek.region);

    const settled = await this.store.transaction(async (manager) => {
      const dues = await this.store.findDuesForUpdate(manager, peek.duesId);
      const charge = await this.store.findChargeForUpdate(manager, chargeId);
      if (dues === null || charge === null) return null;
      if (!canTransitionDuesCharge(charge.status, 'paid') || charge.status === 'disputed') {
        // Paid already by this attempt: a redelivery. Paid by another attempt,
        // or no longer owed: money for nothing, given back after commit.
        const stray =
          charge.status === 'void' ||
          charge.status === 'waived' ||
          charge.status === 'refunded' ||
          (charge.paidTransactionId !== null && charge.paidTransactionId !== transactionId);
        return stray ? { kind: 'stray' as const, charge } : null;
      }

      const payoutDueAt = new Date(now.getTime() + delayHours * 3_600_000);
      await this.store.transitionCharge(
        manager,
        charge,
        'paid',
        'provider',
        null,
        'payment_succeeded',
        {
          paidTransactionId: transactionId,
          transactionId,
          paidAt: now,
          nextRetryAt: null,
          payoutStatus: 'none',
          payoutDueAt,
        },
      );

      if (dues.status === 'cancelled') {
        // Unreachable while a cancel voids the open charge, kept so a future
        // path cannot revive a cancelled cycle by accident.
        return { kind: 'paid' as const, dues, charge, payoutDueAt, nextChargeAt: null };
      }
      const advance =
        dues.currentPeriodEnd === null ||
        charge.periodEnd.getTime() > dues.currentPeriodEnd.getTime();
      const paidThrough = advance ? charge.periodEnd : (dues.currentPeriodEnd ?? charge.periodEnd);
      const patch: DuesPatch = {
        ...(advance
          ? { currentPeriodStart: charge.periodStart, currentPeriodEnd: charge.periodEnd }
          : {}),
        nextChargeAt: paidThrough,
        nextReminderAt: duesNextReminderAt(paidThrough, reminderHours, now),
      };
      await this.moveDues(manager, dues, 'active', 'provider', null, 'payment_succeeded', patch);
      return { kind: 'paid' as const, dues, charge, payoutDueAt, nextChargeAt: paidThrough };
    });

    if (settled === null) return false;
    if (settled.kind === 'stray') {
      await this.refundStray(settled.charge, transactionId);
      return true;
    }
    await this.notifier.paid(settled.dues, {
      ...settled.charge,
      periodEnd: settled.charge.periodEnd,
    });
    await this.timers.schedulePayout(chargeId, settled.payoutDueAt, now);
    if (settled.nextChargeAt !== null) await this.scheduleCycle(settled.dues.id, now);
    return true;
  }

  /**
   * An attempt failed. Recorded only for the attempt still in flight, so a
   * redelivered decline — or the webhook's echo of a decline `attempt` already
   * recorded — is a no-op.
   */
  async recordFailure(
    chargeId: string,
    transactionId: string | null,
    code: string,
    now: Date = new Date(),
  ): Promise<boolean> {
    const peek = await this.store.findCharge(chargeId);
    if (peek === null) return false;
    const schedule = await this.config.get('dues.retry_schedule_hours', regionOf(peek.region));

    const recorded = await this.store.transaction(async (manager) => {
      const dues = await this.store.findDuesForUpdate(manager, peek.duesId);
      const charge = await this.store.findChargeForUpdate(manager, chargeId);
      if (dues === null || charge === null || charge.status !== 'open') return null;
      if (charge.transactionId !== transactionId) return null;
      await this.store.patchCharge(manager, chargeId, { transactionId: null });

      // A first payment or a period paid by hand: the member is on the page and
      // is told there. Nothing is retried without them.
      if (dues.status === 'pending' || dues.status === 'lapsed') {
        return { kind: 'quiet' as const, charge };
      }

      const nextRetryAt = duesRetryAt(charge.periodStart, charge.attempts, schedule);
      if (nextRetryAt !== null) {
        await this.store.patchCharge(manager, chargeId, { nextRetryAt });
        await this.moveDues(
          manager,
          dues,
          'past_due',
          'provider',
          null,
          `declined:${code}`.slice(0, 200),
        );
        return { kind: 'retry' as const, charge, nextRetryAt };
      }
      await this.moveDues(
        manager,
        dues,
        'past_due',
        'provider',
        null,
        `declined:${code}`.slice(0, 200),
      );
      const pastDue = { ...dues, status: 'past_due' as MemberDuesStatus };
      await this.moveDues(manager, pastDue, 'lapsed', 'system', null, 'retries_exhausted', {
        nextChargeAt: null,
        nextReminderAt: null,
      });
      return { kind: 'lapsed' as const, charge };
    });

    if (recorded === null) return false;
    this.logger.log(
      `dues charge ${chargeId}: attempt ${recorded.charge.attempts} failed (${code})`,
    );
    if (recorded.kind === 'retry') {
      await this.notifier.paymentFailed(recorded.charge, recorded.nextRetryAt);
      await this.timers.scheduleRetry(chargeId, recorded.nextRetryAt, now);
    } else if (recorded.kind === 'lapsed') {
      await this.notifier.lapsed(recorded.charge);
    }
    return true;
  }

  /** `charge.dispute.created`: hold the charge, and with it the organizer's payout. */
  async disputeOpened(chargeId: string, now: Date = new Date()): Promise<boolean> {
    return this.moveCharge(chargeId, 'disputed', 'dispute_opened', now);
  }

  /** A won dispute leaves the charge standing; a lost one is money gone. */
  async disputeClosed(chargeId: string, won: boolean, now: Date = new Date()): Promise<boolean> {
    return won
      ? this.moveCharge(chargeId, 'paid', 'dispute_won', now)
      : this.moveCharge(chargeId, 'charged_back', 'dispute_lost', now);
  }

  /*
   * -------------------------------------------------------------- reminders
   */

  /** Tell the member a renewal is coming, and set the next reminder. */
  async remind(duesId: string, now: Date = new Date()): Promise<boolean> {
    const peek = await this.store.findDues(duesId);
    if (peek === null) return false;
    const plan = await this.store.findPlan(peek.groupId);
    const price =
      plan === null || plan.status !== 'active'
        ? null
        : await this.price(peek, plan, { strict: false });
    const reminderHours = await this.reminderHours(peek.region);

    const due = await this.store.transaction(async (manager) => {
      const dues = await this.store.findDuesForUpdate(manager, duesId);
      if (dues?.nextReminderAt == null || dues.nextReminderAt.getTime() > now.getTime())
        return null;
      const sent = dues.nextReminderAt;
      const next =
        dues.nextChargeAt === null
          ? null
          : duesNextReminderAt(dues.nextChargeAt, reminderHours, sent);
      await this.store.patchDues(manager, duesId, { nextReminderAt: next });
      const renews =
        (dues.status === 'active' || dues.status === 'trialing') &&
        !dues.cancelAtPeriodEnd &&
        !dues.waiveNextPeriod &&
        dues.nextChargeAt !== null &&
        price !== null;
      return renews ? { dues, dueAt: dues.nextChargeAt, next } : { dues: null, dueAt: null, next };
    });
    if (due === null) return false;
    if (due.dues !== null && due.dueAt !== null && price !== null) {
      await this.notifier.renewalUpcoming(
        due.dues,
        duesChargeTotal(price.amountMinor, price.feeMinor),
        due.dueAt,
      );
    }
    if (due.next !== null) await this.timers.scheduleReminder(duesId, due.next, now);
    return true;
  }

  /*
   * ------------------------------------------------------------------- sweep
   */

  /** A first payment the member never finished: void it and end the cycle. */
  async expirePending(duesId: string, now: Date = new Date()): Promise<boolean> {
    const peek = await this.store.findDues(duesId);
    if (peek?.status !== 'pending') return false;
    const open = await this.store.openChargeFor(duesId);
    // Money that arrived while nobody was looking settles first.
    if (open?.transactionId != null) {
      await this.settle(open.id, open.transactionId, now);
    }
    return this.store.transaction(async (manager) => {
      const dues = await this.store.findDuesForUpdate(manager, duesId);
      if (dues?.status !== 'pending') return false;
      await this.end(manager, dues, 'system', null, 'checkout_expired', now);
      return true;
    });
  }

  /**
   * One pass over everything that is due. Each half is bookkeeping for a job
   * that should already have run; together they are the guarantee.
   */
  async sweep(now: Date, limit: number): Promise<DuesSweepResult> {
    let acted = 0;
    let more = false;

    const renewals = await this.store.dueRenewals(now, limit);
    for (const dues of renewals) if (await this.renew(dues.id, now)) acted += 1;
    more ||= renewals.length === limit;

    const retries = await this.store.dueRetries(now, limit);
    for (const charge of retries) if (await this.attempt(charge.id, now)) acted += 1;
    more ||= retries.length === limit;

    const reminders = await this.store.dueReminders(now, limit);
    for (const dues of reminders) if (await this.remind(dues.id, now)) acted += 1;
    more ||= reminders.length === limit;

    const inFlight = await this.store.inFlight(
      new Date(now.getTime() - DUES_SETTLE_AFTER_MS),
      limit,
    );
    for (const charge of inFlight)
      if (await this.settle(charge.id, charge.transactionId, now)) acted += 1;
    more ||= inFlight.length === limit;

    const expiryMinutes = await this.config.get('dues.checkout_expiry_minutes');
    const stale = await this.store.stalePending(
      new Date(now.getTime() - expiryMinutes * 60_000),
      limit,
    );
    for (const dues of stale) if (await this.expirePending(dues.id, now)) acted += 1;
    more ||= stale.length === limit;

    const paid = await this.payouts.sweep(now, limit);
    acted += paid;
    more ||= paid === limit;

    return { acted, more };
  }

  /*
   * ----------------------------------------------------------------- shared
   */

  /**
   * End a cycle now: void the open period, clear every schedule. Used by a
   * cancellation, a member leaving, a retired plan and an expired checkout.
   * Runs inside the caller's transaction, with the dues row already locked.
   */
  async end(
    manager: EntityManager,
    dues: MemberDuesRow,
    actorType: DuesTransitionActor,
    actorId: string | null,
    reason: string,
    now: Date,
  ): Promise<void> {
    const open = await this.store.openChargeFor(dues.id, manager);
    if (open !== null) {
      const charge = await this.store.findChargeForUpdate(manager, open.id);
      if (charge !== null && canTransitionDuesCharge(charge.status, 'void')) {
        await this.store.transitionCharge(manager, charge, 'void', actorType, actorId, reason, {
          nextRetryAt: null,
        });
      }
    }
    await this.moveDues(manager, dues, 'cancelled', actorType, actorId, reason, {
      nextChargeAt: null,
      nextReminderAt: null,
      cancelAtPeriodEnd: false,
      waiveNextPeriod: false,
      cancelledAt: now,
    });
  }

  /** Price one period of a plan for this member, as it would be charged now. */
  async price(
    dues: Pick<MemberDuesRow, 'region' | 'feeExempt'>,
    plan: GroupDuesPlanRow,
    options: { readonly strict: boolean },
  ): Promise<DuesPrice> {
    const amountMinor = minorUnits(plan.amountMinor);
    if (dues.feeExempt) return { amountMinor, feeMinor: 0, feeScheduleId: null };
    try {
      const resolved = await this.fees.resolveFee(
        { stream: 'dues_fee', ...(dues.region === null ? {} : { region: dues.region }) },
        amountMinor,
        plan.currency,
      );
      return { amountMinor, feeMinor: resolved.feeAmount, feeScheduleId: resolved.row?.id ?? null };
    } catch (error) {
      if (error instanceof FeeCurrencyMismatchError) {
        if (options.strict) throw new DuesFeeCurrencyError();
        // Off-session there is nobody to refuse: the renewal goes through
        // without a fee and the misconfiguration is loud.
        this.logger.error(
          `dues_fee for ${dues.region ?? 'the global region'} is not in ${plan.currency}; charged no fee`,
        );
        return { amountMinor, feeMinor: 0, feeScheduleId: null };
      }
      throw error;
    }
  }

  /** The next renewal and reminder jobs, from what the row says now. */
  async scheduleCycle(duesId: string, now: Date): Promise<void> {
    const dues = await this.store.findDues(duesId);
    if (dues === null) return;
    if (dues.nextChargeAt !== null && (dues.status === 'active' || dues.status === 'trialing')) {
      await this.timers.scheduleRenewal(duesId, dues.nextChargeAt, now);
    }
    if (dues.nextReminderAt !== null) {
      await this.timers.scheduleReminder(duesId, dues.nextReminderAt, now);
    }
  }

  async nextReminder(
    dues: Pick<MemberDuesRow, 'region'>,
    dueAt: Date,
    now: Date,
  ): Promise<Date | null> {
    return duesNextReminderAt(dueAt, await this.reminderHours(dues.region), now);
  }

  private async reminderHours(region: string | null): Promise<readonly number[]> {
    return this.config.get('dues.renewal_reminder_hours', regionOf(region));
  }

  /** A status move when it is one; a plain patch when the status is already there. */
  private async moveDues(
    manager: EntityManager,
    dues: MemberDuesRow,
    to: MemberDuesStatus,
    actorType: DuesTransitionActor,
    actorId: string | null,
    reason: string,
    patch: DuesPatch = {},
  ): Promise<void> {
    if (dues.status !== to && canTransitionMemberDues(dues.status, to)) {
      await this.store.transitionDues(manager, dues, to, actorType, actorId, reason, patch);
      return;
    }
    await this.store.patchDues(manager, dues.id, patch);
  }

  private async moveCharge(
    chargeId: string,
    to: 'disputed' | 'paid' | 'charged_back',
    reason: string,
    now: Date,
  ): Promise<boolean> {
    const moved = await this.store.transaction(async (manager) => {
      const charge = await this.store.findChargeForUpdate(manager, chargeId);
      if (charge === null || !canTransitionDuesCharge(charge.status, to)) return false;
      if (to === 'paid' && charge.status !== 'disputed') return false;
      await this.store.transitionCharge(manager, charge, to, 'provider', null, reason);
      return true;
    });
    if (moved && to === 'paid') {
      // A won dispute: the payout it blocked can go now.
      const charge = await this.store.findCharge(chargeId);
      if (charge?.payoutDueAt != null)
        await this.timers.schedulePayout(chargeId, charge.payoutDueAt, now);
    }
    return moved;
  }

  /** Money for a period already paid, or no longer owed, goes straight back. */
  private async refundStray(charge: DuesChargeRow, transactionId: string): Promise<void> {
    const row = await this.ledger.findById(transactionId).catch(() => null);
    if (row === null || row.status !== 'succeeded') return;
    this.logger.warn(
      `dues charge ${charge.id} (${charge.status}): payment ${transactionId} is not owed; refunding it`,
    );
    try {
      await this.billing.refund(transactionId, row.amount - row.refundedAmount, null);
    } catch (error) {
      this.logger.error(
        `could not refund stray dues payment ${transactionId}: ` +
          (error instanceof Error ? error.message : String(error)),
      );
    }
  }
}

/** A renewal is due for a cycle that renews, and has come round. */
function isRenewable(dues: MemberDuesRow, now: Date): boolean {
  return (
    (dues.status === 'trialing' || dues.status === 'active') &&
    dues.nextChargeAt !== null &&
    dues.nextChargeAt.getTime() <= now.getTime()
  );
}

function regionOf(region: string | null): ConfigContext {
  return region === null ? {} : { region };
}
