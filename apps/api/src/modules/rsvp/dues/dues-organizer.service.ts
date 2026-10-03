/* oxlint-disable no-await-in-loop -- retiring a plan ends each member's cycle
   one row lock at a time, inside one transaction, on purpose. */
/**
 * The organizer's side of dues — "Configure" in feature map §14 row 7, and the
 * dues half of §28 row 4's Money page (P103a; ADR-150 §2, §6).
 *
 * Every route here is `@Requires('group.dues')` **and**
 * `permission.group.dues` at the group, which only the Primary Organizer holds:
 * the dues are paid into that person's Connect account, so the price, a waiver
 * and a refund are decisions about their money (PRD §12 q1027). Every write is
 * audited.
 *
 * ## The plan
 *
 * One per group. A price or interval change applies from each member's **next
 * renewal** — the charge for a period is priced when the period opens — so
 * nobody's current period moves under them (q1026). The **currency** cannot
 * change while anybody is paying, because a cycle's money is in one currency
 * from start to end. Retiring the plan stops new members and ends every cycle
 * at the end of the period paid for; a cycle that owes ends now.
 *
 * ## Waive
 *
 * The open period, if there is one: it becomes `waived` and the member is paid
 * up through it. Otherwise the **next** period, before it is charged.
 *
 * ## Refund
 *
 * A paid period, while it has **not been paid out** (`dues.payout_delay_hours`
 * is the window, q1025): after that the money is the organizer's, and handing
 * it back would be JEIGER's money. The payout is held first (its due instant
 * cleared under the lock), Stripe is asked, and only then does the row say
 * `refunded` — so a refusal leaves a paid period that pays out as before. The
 * fee goes back too unless `dues.fee_refundable` says otherwise. A refund does
 * not change where the member's dues stand.
 */

import { Inject, Injectable } from '@nestjs/common';
import {
  canTransitionDuesCharge,
  canTransitionMemberDues,
  LIVE_MEMBER_DUES_STATUSES,
  MEMBER_DUES_STATUSES,
  type DuesPlanRules,
  type GroupDuesPlan,
  type GroupDuesPlanInput,
  type GroupDuesSummary,
  type MemberDuesStatus,
} from '@jeiger/contracts';

import { AuditService } from '../../config/audit.service.js';
import { ConfigStore } from '../../config/config-store.service.js';
import {
  DUES_BILLING,
  DuesBillingRejectedError,
  type DuesBillingPort,
} from '../../commerce/dues/dues-billing.port.js';
import {
  PAYOUT_ACCOUNTS,
  type PayoutAccountsPort,
} from '../../commerce/connect/payout-accounts.port.js';
import { GROUP_EVENTS, type GroupEventsPort } from '../../group/group-events.port.js';
import { ORGANIZER_GROUPS, type OrganizerGroupsPort } from '../../group/organizer-groups.port.js';
import {
  PROFILE_NAMES,
  type ProfileNameLookup,
} from '../../profile/directory/profile-names.port.js';
import { RsvpRejectedError } from '../rsvp-errors.js';
import { configContextOf, type RsvpActor } from '../rsvp.types.js';
import { minorUnits } from '../tickets/ticket.store.js';
import { DuesCycleService } from './dues-cycle.service.js';
import { DuesNotifier } from './dues-notifier.service.js';
import { DuesStore } from './dues.store.js';
import { DuesTimers } from './dues-timers.service.js';
import { toChargeView, toPlanView } from './dues-views.mapper.js';

/** How many members and charges the organizer's page lists. */
export const DUES_SUMMARY_LIMIT = 500;

@Injectable()
export class DuesOrganizerService {
  constructor(
    private readonly store: DuesStore,
    private readonly cycle: DuesCycleService,
    private readonly timers: DuesTimers,
    private readonly notifier: DuesNotifier,
    @Inject(DUES_BILLING) private readonly billing: DuesBillingPort,
    @Inject(GROUP_EVENTS) private readonly groups: GroupEventsPort,
    @Inject(ORGANIZER_GROUPS) private readonly organizers: OrganizerGroupsPort,
    @Inject(PAYOUT_ACCOUNTS) private readonly payouts: PayoutAccountsPort,
    @Inject(PROFILE_NAMES) private readonly names: ProfileNameLookup,
    private readonly config: ConfigStore,
    private readonly audit: AuditService,
  ) {}

  /** Set (or replace) the group's dues plan. */
  /**
   * What {@link putPlan} accepts for this organizer, resolved by the same calls
   * in the same context (TASK-103d), so the console's form offers exactly what
   * the write takes: the intervals, the longest trial, the amount bounds (unset
   * is none) and whether there is anywhere to send the money.
   */
  async rules(actor: RsvpActor, groupId: string): Promise<DuesPlanRules> {
    await this.assertGroup(groupId);
    const context = configContextOf(actor);
    const [intervals, trialMaxDays, amountLimits, payoutsReady] = await Promise.all([
      this.config.get('dues.intervals', context),
      this.config.get('dues.trial_max_days', context),
      this.amountLimits(actor),
      this.payoutsReady(groupId),
    ]);
    return { intervals: [...intervals], trialMaxDays, amountLimits, payoutsReady };
  }

  async putPlan(
    actor: RsvpActor,
    groupId: string,
    input: GroupDuesPlanInput,
  ): Promise<GroupDuesPlan> {
    await this.assertGroup(groupId);
    const context = configContextOf(actor);

    const intervals = await this.config.get('dues.intervals', context);
    if (!intervals.includes(input.interval)) {
      throw new RsvpRejectedError('dues_interval_not_allowed', 'That interval is not offered.', {
        allowed: intervals,
      });
    }
    const trialMax = await this.config.get('dues.trial_max_days', context);
    if (input.trialDays > trialMax) {
      throw new RsvpRejectedError(
        'dues_trial_too_long',
        `A trial can be at most ${trialMax} days.`,
        { limit: trialMax },
      );
    }
    const limits = await this.amountLimits(actor);
    if (
      limits !== null &&
      (input.amountMinor < limits.minMinor || input.amountMinor > limits.maxMinor)
    ) {
      throw new RsvpRejectedError(
        'price_out_of_range',
        'That amount is outside the allowed range.',
        {
          minMinor: limits.minMinor,
          maxMinor: limits.maxMinor,
        },
      );
    }

    // Nothing is charged that nobody can be paid for (P76's rule).
    if (!(await this.payoutsReady(groupId))) {
      throw new RsvpRejectedError(
        'payouts_unavailable',
        'Set up payouts before charging dues — there is nowhere to send them yet.',
      );
    }

    const saved = await this.store.transaction(async (manager) => {
      const before = await this.store.findPlan(groupId, manager);
      if (before !== null && before.currency !== input.currency) {
        const live = await this.store.liveDuesInGroup(groupId, manager);
        if (live.length > 0) {
          throw new RsvpRejectedError(
            'currency_mismatch',
            'The currency cannot change while members are paying dues.',
          );
        }
      }
      const plan = await this.store.upsertPlan(manager, {
        groupId,
        status: 'active',
        amountMinor: String(input.amountMinor),
        currency: input.currency,
        interval: input.interval,
        trialDays: input.trialDays,
        updatedBy: actor.userId,
      });
      await this.audit.record(
        {
          actorId: actor.userId,
          action: 'group.dues_plan.set',
          entityType: 'group',
          entityId: groupId,
          before: before === null ? null : toPlanView(before),
          after: toPlanView(plan),
        },
        manager,
      );
      return plan;
    });
    return toPlanView(saved);
  }

  /** Stop taking dues: no new members, and every cycle ends with the period paid for. */
  async retirePlan(actor: RsvpActor, groupId: string, now: Date = new Date()): Promise<void> {
    const plan = await this.store.findPlan(groupId);
    if (plan === null)
      throw new RsvpRejectedError('dues_plan_not_found', 'This group has no dues.');
    if (plan.status === 'retired') return;

    await this.store.transaction(async (manager) => {
      await this.store.upsertPlan(manager, {
        groupId,
        status: 'retired',
        amountMinor: plan.amountMinor,
        currency: plan.currency,
        interval: plan.interval,
        trialDays: plan.trialDays,
        updatedBy: actor.userId,
      });
      for (const peek of await this.store.liveDuesInGroup(groupId, manager)) {
        const dues = await this.store.findDuesForUpdate(manager, peek.id);
        if (dues === null) continue;
        if (dues.status === 'trialing' || dues.status === 'active') {
          await this.store.patchDues(manager, dues.id, { cancelAtPeriodEnd: true });
        } else {
          await this.cycle.end(manager, dues, 'organizer', actor.userId, 'plan_retired', now);
        }
      }
      await this.audit.record(
        {
          actorId: actor.userId,
          action: 'group.dues_plan.retire',
          entityType: 'group',
          entityId: groupId,
          before: toPlanView(plan),
          after: { status: 'retired' },
        },
        manager,
      );
    });
  }

  /** Forgive a member's open period, or — with none open — their next one. */
  async waive(
    actor: RsvpActor,
    groupId: string,
    duesId: string,
    note: string,
    now: Date = new Date(),
  ): Promise<void> {
    const peek = await this.store.findDues(duesId);
    if (peek === null || peek.groupId !== groupId) {
      throw new RsvpRejectedError('dues_charge_not_found', 'No such member dues.');
    }
    const waived = await this.store.transaction(async (manager) => {
      const dues = await this.store.findDuesForUpdate(manager, duesId);
      if (dues === null || !LIVE_MEMBER_DUES_STATUSES.includes(dues.status)) {
        throw new RsvpRejectedError('dues_nothing_owed', 'This member is not paying dues.');
      }
      const open = await this.store.openChargeFor(duesId, manager);
      const charge = open === null ? null : await this.store.findChargeForUpdate(manager, open.id);

      if (charge === null) {
        if (dues.status !== 'trialing' && dues.status !== 'active') {
          throw new RsvpRejectedError('dues_nothing_owed', 'There is nothing to waive.');
        }
        await this.store.patchDues(manager, duesId, { waiveNextPeriod: true });
        await this.audit.record(
          {
            actorId: actor.userId,
            action: 'group.dues.waive_next',
            entityType: 'member_dues',
            entityId: duesId,
            after: { note },
          },
          manager,
        );
        return null;
      }
      if (charge.transactionId !== null) {
        throw new RsvpRejectedError(
          'dues_payment_in_flight',
          'A payment for this period is being made. Try again in a few minutes.',
        );
      }
      if (!canTransitionDuesCharge(charge.status, 'waived')) {
        throw new RsvpRejectedError('dues_nothing_owed', 'There is nothing to waive.');
      }
      await this.store.transitionCharge(
        manager,
        charge,
        'waived',
        'organizer',
        actor.userId,
        'waived',
        {
          waivedBy: actor.userId,
          waiveNote: note,
          nextRetryAt: null,
        },
      );
      const advance =
        dues.currentPeriodEnd === null ||
        charge.periodEnd.getTime() > dues.currentPeriodEnd.getTime();
      const paidThrough = advance ? charge.periodEnd : (dues.currentPeriodEnd ?? charge.periodEnd);
      const patch = {
        ...(advance
          ? { currentPeriodStart: charge.periodStart, currentPeriodEnd: charge.periodEnd }
          : {}),
        nextChargeAt: paidThrough,
        nextReminderAt: await this.cycle.nextReminder(dues, paidThrough, now),
      };
      if (canTransitionMemberDues(dues.status, 'active') && dues.status !== 'active') {
        await this.store.transitionDues(
          manager,
          dues,
          'active',
          'organizer',
          actor.userId,
          'waived',
          patch,
        );
      } else {
        await this.store.patchDues(manager, duesId, patch);
      }
      await this.audit.record(
        {
          actorId: actor.userId,
          action: 'group.dues.waive',
          entityType: 'member_dues_charge',
          entityId: charge.id,
          before: { status: charge.status },
          after: { status: 'waived', note },
        },
        manager,
      );
      return { dues, chargeId: charge.id, paidThrough };
    });

    if (waived !== null) {
      await this.notifier.waived(waived.dues, waived.paidThrough, waived.chargeId);
      await this.cycle.scheduleCycle(duesId, now);
    }
  }

  /** Give a paid period back, while it is still the platform's to give. */
  async refund(actor: RsvpActor, groupId: string, chargeId: string, reason: string): Promise<void> {
    const peek = await this.store.findCharge(chargeId);
    if (peek === null || peek.groupId !== groupId) {
      throw new RsvpRejectedError('dues_charge_not_found', 'No such dues payment.');
    }
    const feeRefundable = await this.config.get(
      'dues.fee_refundable',
      peek.region === null ? {} : { region: peek.region },
    );

    // Hold the payout first: a cleared due instant is one the payout sweep
    // cannot claim while Stripe is being asked.
    const held = await this.store.transaction(async (manager) => {
      const charge = await this.store.findChargeForUpdate(manager, chargeId);
      if (
        charge === null ||
        !canTransitionDuesCharge(charge.status, 'refunded') ||
        charge.paidTransactionId === null ||
        (charge.payoutStatus !== 'none' && charge.payoutStatus !== 'failed')
      ) {
        return null;
      }
      await this.store.patchCharge(manager, chargeId, { payoutDueAt: null });
      return charge;
    });
    if (held === null || held.paidTransactionId === null) {
      throw new RsvpRejectedError(
        'dues_charge_not_refundable',
        'That payment cannot be refunded — it has already been paid out, or was never paid.',
      );
    }

    const amount =
      minorUnits(held.totalMinor) -
      (feeRefundable ? 0 : minorUnits(held.feeMinor)) -
      minorUnits(held.refundedMinor);
    let outcome;
    try {
      outcome = await this.billing.refund(held.paidTransactionId, amount, actor.userId);
    } catch (error) {
      // Nothing moved: the payout goes back on its schedule.
      await this.store.transaction((manager) =>
        this.store.patchCharge(manager, chargeId, { payoutDueAt: held.payoutDueAt }),
      );
      if (error instanceof DuesBillingRejectedError) {
        throw error.reason === 'not_configured'
          ? new RsvpRejectedError('payments_unavailable', 'This deployment cannot issue refunds.')
          : new RsvpRejectedError('dues_charge_not_refundable', error.message);
      }
      throw error;
    }

    await this.store.transaction(async (manager) => {
      const charge = await this.store.findChargeForUpdate(manager, chargeId);
      if (charge === null || !canTransitionDuesCharge(charge.status, 'refunded')) return;
      await this.store.transitionCharge(
        manager,
        charge,
        'refunded',
        'organizer',
        actor.userId,
        'refunded',
        {
          refundedMinor: String(minorUnits(charge.refundedMinor) + outcome.amount),
          refundTransactionId: outcome.refundTransactionId,
        },
      );
      await this.audit.record(
        {
          actorId: actor.userId,
          action: 'group.dues.refund',
          entityType: 'member_dues_charge',
          entityId: chargeId,
          before: { status: charge.status },
          after: { status: 'refunded', amountMinor: outcome.amount, reason },
        },
        manager,
      );
    });
    await this.notifier.refunded(held, outcome.amount);
  }

  /** §28 row 4's dues half. A figure nobody has measured is `null`, never `0`. */
  async summary(groupId: string): Promise<GroupDuesSummary> {
    await this.assertGroup(groupId);
    const plan = await this.store.findPlan(groupId);
    const [totals, counts, members, charges] = await Promise.all([
      this.store.totalsFor(groupId),
      this.store.countByStatus(groupId),
      this.store.duesForGroup(groupId, DUES_SUMMARY_LIMIT),
      this.store.chargesForGroup(groupId, DUES_SUMMARY_LIMIT),
    ]);
    const open = await this.store.openChargesFor(members.map((row) => row.id));
    const unpaidByDues = new Map<string, { minor: number; id: string }>();
    for (const charge of open) {
      unpaidByDues.set(charge.duesId, { minor: minorUnits(charge.totalMinor), id: charge.id });
    }
    const userIds = [
      ...new Set(
        [...members.map((row) => row.userId), ...charges.map((row) => row.payerUserId)].filter(
          (id): id is string => id !== null,
        ),
      ),
    ];
    const names = await this.names.displayNamesOf(userIds);
    const nameOf = (id: string | null): string | null =>
      id === null ? null : (names.get(id) ?? null);
    const duesUser = new Map(members.map((row) => [row.id, row.userId]));

    return {
      groupId,
      plan: plan === null ? null : toPlanView(plan),
      currency: plan?.currency ?? totals.currency,
      collectedMinor: totals.collectedMinor,
      feeMinor: totals.feeMinor,
      refundedMinor: totals.refundedMinor,
      unpaidMinor: totals.unpaidMinor,
      paidOutMinor: totals.paidOutMinor,
      awaitingPayoutMinor: totals.awaitingPayoutMinor,
      counts: Object.fromEntries(
        MEMBER_DUES_STATUSES.map((status) => [status, counts.get(status) ?? 0]),
      ) as Record<MemberDuesStatus, number>,
      members: members.map((row) => ({
        duesId: row.id,
        userId: row.userId,
        memberName: nameOf(row.userId),
        status: row.status,
        paidThrough:
          row.status === 'active' || row.status === 'trialing'
            ? (row.currentPeriodEnd?.toISOString() ?? null)
            : null,
        nextChargeAt: row.cancelAtPeriodEnd ? null : (row.nextChargeAt?.toISOString() ?? null),
        cancelAtPeriodEnd: row.cancelAtPeriodEnd,
        unpaidMinor: unpaidByDues.get(row.id)?.minor ?? 0,
        openChargeId: unpaidByDues.get(row.id)?.id ?? null,
      })),
      charges: charges.map((row) =>
        Object.assign(toChargeView(row), {
          duesId: row.duesId,
          memberName: nameOf(row.payerUserId ?? duesUser.get(row.duesId) ?? null),
          payoutStatus: row.payoutStatus,
          payoutDueAt: row.payoutDueAt?.toISOString() ?? null,
          paidOutAt: row.paidOutAt?.toISOString() ?? null,
        }),
      ),
    };
  }

  private async assertGroup(groupId: string): Promise<void> {
    if ((await this.groups.contextFor(groupId)) === undefined) {
      throw new RsvpRejectedError('not_found', 'No such group.');
    }
  }

  /** Whether the Primary Organizer has a payable account — the plan's one precondition on money. */
  private async payoutsReady(groupId: string): Promise<boolean> {
    const payee = await this.organizers.primaryOrganizerOf(groupId);
    return payee !== null && (await this.payouts.payableAccount('user', payee)) !== null;
  }

  /** Unset is no bound (`ticket.price_limits`' posture, q1029). */
  private async amountLimits(
    actor: RsvpActor,
  ): Promise<{ readonly minMinor: number; readonly maxMinor: number } | null> {
    try {
      return await this.config.get('dues.amount_limits', configContextOf(actor));
    } catch {
      return null;
    }
  }
}
