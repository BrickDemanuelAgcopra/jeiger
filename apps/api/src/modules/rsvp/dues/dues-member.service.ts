/**
 * The member's side of dues — "Pay" in feature map §14 row 7 (P103a; ADR-150 §2).
 *
 * ## The order a refusal is reported
 *
 * 1. **The group is one there is** (404 otherwise) and **it has an active
 *    plan** (`dues_plan_not_found`).
 * 2. **The `member_dues` flag**, in the member's own context. The flag gates
 *    `group.dues`, which is the *organizer's* capability to charge dues; a
 *    member holds no capability of their own, so — the ticket checkout's rule
 *    (ADR-104 §9) — the service asks the flag directly, which is what makes
 *    switching dues off in one country stop new members there.
 * 3. **Payments are not frozen** for this account (`RESTRICTIONS`, fail-closed).
 * 4. **They are an active member** of the group (`dues_not_member`).
 * 5. **A saved card**, because renewals are off-session (`dues_no_saved_method`).
 * 6. **The organizer can be paid** (`payouts_unavailable`), P76's rule.
 *
 * ## Joining
 *
 * A first-time member of a plan with a trial is `trialing` and charged nothing
 * until the trial ends. Anybody else is `pending` while the first period is
 * charged on their saved card **on-session** — they are on the page, so 3-D
 * Secure can be answered (the client secret comes back) — and `active` once it
 * settles. A trial is offered once per member per group, ever: the row is
 * re-opened rather than duplicated, and `trial_used` stays set.
 *
 * ## Paying by hand
 *
 * A `past_due` member pays the period being retried. A `lapsed` one does
 * **not** pay the stale period: it is voided and a fresh period starts today
 * (PRD §12 q1030), because back-dues for months nobody attended are not
 * something §14 asks for, and a re-anchored cycle is what a returning member
 * expects.
 *
 * ## Cancelling
 *
 * A running cycle cancels **at the end of the period paid for** — the member
 * keeps what they paid for. One that owes (`pending` with nothing in flight,
 * `past_due`, `lapsed`) ends now and its open period is voided. Nothing is
 * refunded by cancelling; a refund is an organizer's decision.
 */

import { Inject, Injectable } from '@nestjs/common';
import {
  duesAnchorDay,
  duesChargeTotal,
  duesPeriodEnd,
  LIVE_MEMBER_DUES_STATUSES,
  type DuesPaymentResult,
  type DuesPrice as DuesPriceView,
  type GroupDuesView,
  type MemberDues,
} from '@jeiger/contracts';

import {
  DUES_BILLING,
  DuesBillingRejectedError,
  type DuesBillingPort,
} from '../../commerce/dues/dues-billing.port.js';
import {
  PAYOUT_ACCOUNTS,
  type PayoutAccountsPort,
} from '../../commerce/connect/payout-accounts.port.js';
import { EntitlementResolver } from '../../entitlement/can/entitlement-resolver.service.js';
import { FlagsService } from '../../flags/flags.service.js';
import { GROUP_EVENTS, type GroupEventsPort } from '../../group/group-events.port.js';
import { ORGANIZER_GROUPS, type OrganizerGroupsPort } from '../../group/organizer-groups.port.js';
import { RESTRICTIONS, type RestrictionsPort } from '../../trust/enforcement/restriction.port.js';
import { RsvpRejectedError } from '../rsvp-errors.js';
import type { RsvpActor } from '../rsvp.types.js';
import type { GroupDuesPlanRow, MemberDuesRow } from './dues.entity.js';
import { DuesCycleService, DuesFeeCurrencyError } from './dues-cycle.service.js';
import { toMemberDuesView, toPlanView } from './dues-views.mapper.js';
import { DuesStore } from './dues.store.js';

@Injectable()
export class DuesMemberService {
  constructor(
    private readonly store: DuesStore,
    private readonly cycle: DuesCycleService,
    @Inject(DUES_BILLING) private readonly billing: DuesBillingPort,
    @Inject(GROUP_EVENTS) private readonly groups: GroupEventsPort,
    @Inject(ORGANIZER_GROUPS) private readonly organizers: OrganizerGroupsPort,
    @Inject(PAYOUT_ACCOUNTS) private readonly payouts: PayoutAccountsPort,
    @Inject(RESTRICTIONS) private readonly restrictions: RestrictionsPort,
    private readonly flags: FlagsService,
    private readonly resolver: EntitlementResolver,
  ) {}

  /** The plan, and the caller's own dues. Settles a first payment on the way. */
  async view(actor: RsvpActor, groupId: string, now: Date = new Date()): Promise<GroupDuesView> {
    await this.assertGroup(groupId);
    const plan = await this.store.findPlan(groupId);
    const live = plan?.status === 'active' ? plan : null;
    let mine = await this.store.findDuesFor(groupId, actor.userId);
    if (mine !== null) {
      const open = await this.store.openChargeFor(mine.id);
      // The P86b wallet rule: the member's own read is one of the doors a
      // payment outcome comes through, so a lost announcement costs a refresh.
      if (open?.transactionId != null) {
        await this.cycle.settle(open.id, open.transactionId, now);
        mine = await this.store.findDues(mine.id);
      }
    }
    return {
      plan: live === null ? null : toPlanView(live),
      mine: mine === null ? null : await this.toView(mine),
      trialAvailable: live !== null && live.trialDays > 0 && mine?.trialUsed !== true,
      price: live === null ? null : await this.quote(actor, mine, live),
    };
  }

  /**
   * One period's price for the caller, as the first period would be charged
   * now (TASK-103c): joining charges at once, so the page shows this before
   * the press. Priced in the member's stored region when they have dues and in
   * their own otherwise — the region `subscribe` and the renewals use. A fee
   * that cannot be resolved in the plan's currency is `null` rather than a
   * guess: `subscribe` refuses `currency_mismatch` in that case too.
   */
  private async quote(
    actor: RsvpActor,
    mine: MemberDuesRow | null,
    plan: GroupDuesPlanRow,
  ): Promise<DuesPriceView | null> {
    const feeExempt = await this.hasFeeExemption(actor);
    const region = mine?.region ?? actor.entitlement.country ?? null;
    try {
      const price = await this.cycle.price({ region, feeExempt }, plan, { strict: true });
      return {
        currency: plan.currency,
        amountMinor: price.amountMinor,
        feeMinor: price.feeMinor,
        totalMinor: duesChargeTotal(price.amountMinor, price.feeMinor),
        feeExempt,
      };
    } catch (error) {
      if (error instanceof DuesFeeCurrencyError) return null;
      throw error;
    }
  }

  /** `GET /me/dues`: every group the caller pays, or has paid, dues to. */
  async mine(actor: RsvpActor): Promise<MemberDues[]> {
    const rows = await this.store.duesForUser(actor.userId);
    const open = await this.store.openChargesFor(rows.map((row) => row.id));
    const byDues = new Map(open.map((charge) => [charge.duesId, charge]));
    return rows.map((row) => toMemberDuesView(row, byDues.get(row.id) ?? null));
  }

  /** Start paying dues to a group, or resume a cycle set to cancel. */
  async subscribe(
    actor: RsvpActor,
    groupId: string,
    now: Date = new Date(),
  ): Promise<DuesPaymentResult> {
    const plan = await this.assertPayable(actor, groupId);
    const existing = await this.store.findDuesFor(groupId, actor.userId);

    if (existing !== null && LIVE_MEMBER_DUES_STATUSES.includes(existing.status)) {
      if (existing.cancelAtPeriodEnd) {
        // Changing one's mind before the period ends: the cycle simply carries on.
        await this.store.transaction((manager) =>
          this.store.patchDues(manager, existing.id, { cancelAtPeriodEnd: false }),
        );
        await this.cycle.scheduleCycle(existing.id, now);
        return this.result(existing.id, null, null);
      }
      throw new RsvpRejectedError('dues_already_subscribed', 'You already pay dues to this group.');
    }
    if (!(await this.billing.hasSavedMethod(actor.userId))) {
      throw new RsvpRejectedError(
        'dues_no_saved_method',
        'Save a card in your billing settings first — dues renew on it automatically.',
      );
    }

    const feeExempt = await this.hasFeeExemption(actor);
    const region = actor.entitlement.country ?? null;
    const trial = plan.trialDays > 0 && existing?.trialUsed !== true;

    if (trial) {
      const trialEndsAt = new Date(now.getTime() + plan.trialDays * 86_400_000);
      const reminder = await this.cycle.nextReminder({ region }, trialEndsAt, now);
      const duesId = await this.store.transaction(async (manager) => {
        const fields = {
          currency: plan.currency,
          interval: plan.interval,
          region,
          feeExempt,
          anchorDay: duesAnchorDay(trialEndsAt),
          currentPeriodStart: now,
          currentPeriodEnd: trialEndsAt,
          nextChargeAt: trialEndsAt,
          nextReminderAt: reminder,
          trialUsed: true,
          trialEndsAt,
        };
        if (existing === null) {
          const row = await this.store.insertDues(manager, {
            groupId,
            userId: actor.userId,
            status: 'trialing',
            ...fields,
          });
          return row.id;
        }
        await this.store.transitionDues(
          manager,
          existing,
          'trialing',
          'member',
          actor.userId,
          'joined',
          {
            ...fields,
            cancelAtPeriodEnd: false,
            waiveNextPeriod: false,
            cancelledAt: null,
          },
        );
        return existing.id;
      });
      await this.cycle.scheduleCycle(duesId, now);
      return this.result(duesId, null, null);
    }

    // No trial: the first period, charged now, on-session.
    const price = await this.priceStrict({ region, feeExempt }, plan);
    const payee = await this.organizers.primaryOrganizerOf(groupId);
    const anchorDay = duesAnchorDay(now);
    const periodEnd = duesPeriodEnd(now, plan.interval, anchorDay);
    const opened = await this.store.transaction(async (manager) => {
      const fields = {
        currency: plan.currency,
        interval: plan.interval,
        region,
        feeExempt,
        anchorDay,
        currentPeriodStart: null,
        currentPeriodEnd: null,
        nextChargeAt: null,
        nextReminderAt: null,
        trialEndsAt: existing?.trialEndsAt ?? null,
      };
      let dues: MemberDuesRow;
      if (existing === null) {
        dues = await this.store.insertDues(manager, {
          groupId,
          userId: actor.userId,
          status: 'pending',
          trialUsed: false,
          ...fields,
        });
      } else {
        await this.store.transitionDues(
          manager,
          existing,
          'pending',
          'member',
          actor.userId,
          'joined',
          {
            ...fields,
            cancelAtPeriodEnd: false,
            waiveNextPeriod: false,
            cancelledAt: null,
          },
        );
        dues = existing;
      }
      const charge = await this.store.insertCharge(manager, {
        duesId: dues.id,
        groupId,
        payerUserId: actor.userId,
        payeeUserId: payee,
        periodStart: now,
        periodEnd,
        currency: plan.currency,
        region,
        amountMinor: String(price.amountMinor),
        feeMinor: String(price.feeMinor),
        totalMinor: String(duesChargeTotal(price.amountMinor, price.feeMinor)),
        feeScheduleId: price.feeScheduleId,
        feeExempt,
      });
      if (charge === null) {
        throw new RsvpRejectedError('dues_payment_in_flight', 'A payment is already being made.');
      }
      return { duesId: dues.id, chargeId: charge.id };
    });

    return this.charge(opened.duesId, opened.chargeId, actor, now);
  }

  /** Pay the open period by hand: the one being retried, or a fresh one after a lapse. */
  async pay(actor: RsvpActor, groupId: string, now: Date = new Date()): Promise<DuesPaymentResult> {
    const dues = await this.store.findDuesFor(groupId, actor.userId);
    if (dues === null || !LIVE_MEMBER_DUES_STATUSES.includes(dues.status)) {
      throw new RsvpRejectedError('dues_not_subscribed', 'You do not pay dues to this group.');
    }
    const plan = await this.assertPayable(actor, groupId);
    const open = await this.store.openChargeFor(dues.id);
    if (open === null) {
      throw new RsvpRejectedError('dues_nothing_owed', 'There is nothing to pay right now.');
    }
    if (open.transactionId !== null) {
      // An attempt is still being decided. The member's own read settles it.
      await this.cycle.settle(open.id, open.transactionId, now);
      const after = await this.store.findCharge(open.id);
      if (after?.status !== 'open' || after.transactionId !== null) {
        throw new RsvpRejectedError('dues_payment_in_flight', 'A payment is already being made.');
      }
    }
    // Re-asked while the member is here; renewals read what this writes.
    const feeExempt = await this.hasFeeExemption(actor);
    if (feeExempt !== dues.feeExempt) {
      await this.store.transaction((manager) =>
        this.store.patchDues(manager, dues.id, { feeExempt }),
      );
    }

    if (dues.status !== 'lapsed') return this.charge(dues.id, open.id, actor, now);

    // Lapsed: void the stale period and start a fresh one today (q1030).
    const region = dues.region;
    const price = await this.priceStrict({ region, feeExempt }, plan);
    const payee = await this.organizers.primaryOrganizerOf(groupId);
    const anchorDay = duesAnchorDay(now);
    const chargeId = await this.store.transaction(async (manager) => {
      const locked = await this.store.findDuesForUpdate(manager, dues.id);
      const stale = await this.store.findChargeForUpdate(manager, open.id);
      if (locked?.status !== 'lapsed' || stale?.status !== 'open' || stale.transactionId !== null) {
        throw new RsvpRejectedError('dues_payment_in_flight', 'A payment is already being made.');
      }
      await this.store.transitionCharge(
        manager,
        stale,
        'void',
        'member',
        actor.userId,
        'superseded',
      );
      await this.store.patchDues(manager, dues.id, {
        anchorDay,
        interval: plan.interval,
        currency: plan.currency,
      });
      const fresh = await this.store.insertCharge(manager, {
        duesId: dues.id,
        groupId,
        payerUserId: actor.userId,
        payeeUserId: payee,
        periodStart: now,
        periodEnd: duesPeriodEnd(now, plan.interval, anchorDay),
        currency: plan.currency,
        region,
        amountMinor: String(price.amountMinor),
        feeMinor: String(price.feeMinor),
        totalMinor: String(duesChargeTotal(price.amountMinor, price.feeMinor)),
        feeScheduleId: price.feeScheduleId,
        feeExempt,
      });
      if (fresh === null) {
        throw new RsvpRejectedError('dues_payment_in_flight', 'A payment is already being made.');
      }
      return fresh.id;
    });
    return this.charge(dues.id, chargeId, actor, now);
  }

  /** Stop paying: at the period's end for a paid-up cycle, now for one that owes. */
  async cancel(actor: RsvpActor, groupId: string, now: Date = new Date()): Promise<MemberDues> {
    const dues = await this.store.findDuesFor(groupId, actor.userId);
    if (dues === null || !LIVE_MEMBER_DUES_STATUSES.includes(dues.status)) {
      throw new RsvpRejectedError('dues_not_subscribed', 'You do not pay dues to this group.');
    }
    await this.store.transaction(async (manager) => {
      const locked = await this.store.findDuesForUpdate(manager, dues.id);
      if (locked === null || !LIVE_MEMBER_DUES_STATUSES.includes(locked.status)) return;
      if (locked.status === 'trialing' || locked.status === 'active') {
        await this.store.patchDues(manager, locked.id, { cancelAtPeriodEnd: true });
        return;
      }
      const open = await this.store.openChargeFor(locked.id, manager);
      if (open?.transactionId != null) {
        throw new RsvpRejectedError(
          'dues_payment_in_flight',
          'A payment is being made. Try again in a few minutes.',
        );
      }
      await this.cycle.end(manager, locked, 'member', actor.userId, 'member_cancelled', now);
    });
    const after = await this.store.findDues(dues.id);
    return this.toView(after ?? dues);
  }

  /*
   * ----------------------------------------------------------------- shared
   */

  private async charge(
    duesId: string,
    chargeId: string,
    actor: RsvpActor,
    now: Date,
  ): Promise<DuesPaymentResult> {
    let paid;
    try {
      paid = await this.cycle.checkout(chargeId, now);
    } catch (error) {
      // Nothing was charged. A first payment that could not even start ends
      // its cycle now rather than waiting for the expiry sweep.
      await this.abandonFirst(duesId, actor, now);
      if (error instanceof DuesBillingRejectedError) throw refusalOf(error);
      throw error;
    }
    return this.result(duesId, paid.transactionId, paid.clientSecret);
  }

  private async abandonFirst(duesId: string, actor: RsvpActor, now: Date): Promise<void> {
    await this.store.transaction(async (manager) => {
      const dues = await this.store.findDuesForUpdate(manager, duesId);
      if (dues?.status !== 'pending') return;
      const open = await this.store.openChargeFor(duesId, manager);
      if (open?.transactionId != null) return;
      await this.cycle.end(manager, dues, 'member', actor.userId, 'payment_not_started', now);
    });
  }

  private async result(
    duesId: string,
    transactionId: string | null,
    clientSecret: string | null,
  ): Promise<DuesPaymentResult> {
    const dues = await this.store.findDues(duesId);
    if (dues === null) throw new RsvpRejectedError('dues_not_subscribed', 'No such dues.');
    return { dues: await this.toView(dues), transactionId, clientSecret };
  }

  private async toView(dues: MemberDuesRow): Promise<MemberDues> {
    return toMemberDuesView(dues, await this.store.openChargeFor(dues.id));
  }

  private async assertGroup(groupId: string): Promise<void> {
    const group = await this.groups.contextFor(groupId);
    if (group === undefined) throw new RsvpRejectedError('not_found', 'No such group.');
  }

  /** Steps 1–6 of the header, in order. */
  private async assertPayable(actor: RsvpActor, groupId: string): Promise<GroupDuesPlanRow> {
    const group = await this.groups.contextFor(groupId);
    if (group === undefined) throw new RsvpRejectedError('not_found', 'No such group.');
    const plan = await this.store.findPlan(groupId);
    if (plan === null || plan.status !== 'active' || group.status !== 'approved') {
      throw new RsvpRejectedError('dues_plan_not_found', 'This group does not take dues.');
    }
    if (!(await this.flagOn(actor))) {
      throw new RsvpRejectedError('dues_unavailable', 'Membership dues are not available.');
    }
    if (await this.restrictions.isRestricted(actor.userId, 'payments_frozen')) {
      throw new RsvpRejectedError(
        'capability',
        'Payments on this account are frozen. Contact support.',
        { reason: 'role' },
      );
    }
    if (!(await this.groups.isActiveMember(groupId, actor.userId))) {
      throw new RsvpRejectedError('dues_not_member', 'Join the group first.');
    }
    const payee = await this.organizers.primaryOrganizerOf(groupId);
    const account = payee === null ? null : await this.payouts.payableAccount('user', payee);
    if (account === null) {
      throw new RsvpRejectedError(
        'payouts_unavailable',
        'This group cannot take payments at the moment.',
      );
    }
    return plan;
  }

  private async priceStrict(
    dues: Pick<MemberDuesRow, 'region' | 'feeExempt'>,
    plan: GroupDuesPlanRow,
  ): Promise<{ amountMinor: number; feeMinor: number; feeScheduleId: string | null }> {
    try {
      return await this.cycle.price(dues, plan, { strict: true });
    } catch (error) {
      if (error instanceof DuesFeeCurrencyError) {
        throw new RsvpRejectedError('currency_mismatch', error.message);
      }
      throw error;
    }
  }

  /** A throw is "no", as everywhere a capability is asked. */
  private async hasFeeExemption(actor: RsvpActor): Promise<boolean> {
    try {
      const decision = await this.resolver.can(actor.entitlement, 'fee.exempt', { consume: false });
      return decision.allowed;
    } catch {
      return false;
    }
  }

  private async flagOn(actor: RsvpActor): Promise<boolean> {
    try {
      return await this.flags.isOn('member_dues', actor.flags);
    } catch {
      return false;
    }
  }
}

function refusalOf(error: DuesBillingRejectedError): RsvpRejectedError {
  switch (error.reason) {
    case 'no_method': {
      return new RsvpRejectedError(
        'dues_no_saved_method',
        'Save a card in your billing settings first.',
      );
    }
    case 'payments_frozen': {
      return new RsvpRejectedError('capability', error.message, { reason: 'role' });
    }
    case 'not_configured': {
      return new RsvpRejectedError('payments_unavailable', 'This deployment cannot take payments.');
    }
    default: {
      return new RsvpRejectedError('dues_charge_not_refundable', error.message);
    }
  }
}
