/**
 * Rows to the strict `@jeiger/contracts` wire shapes (`dues.ts`). Pure: no
 * reads, so a controller, the views service and the tests all map the same way.
 */

import type { AdminDuesCharge, DuesCharge, GroupDuesPlan, MemberDues } from '@jeiger/contracts';

import { minorUnits } from '../tickets/ticket.store.js';
import type { DuesChargeRow, GroupDuesPlanRow, MemberDuesRow } from './dues.entity.js';

const iso = (value: Date | null): string | null => (value === null ? null : value.toISOString());

export function toPlanView(plan: GroupDuesPlanRow): GroupDuesPlan {
  return {
    groupId: plan.groupId,
    status: plan.status,
    amountMinor: minorUnits(plan.amountMinor),
    currency: plan.currency,
    interval: plan.interval,
    trialDays: plan.trialDays,
    updatedAt: plan.updatedAt.toISOString(),
  };
}

export function toChargeView(charge: DuesChargeRow): DuesCharge {
  return {
    id: charge.id,
    status: charge.status,
    periodStart: charge.periodStart.toISOString(),
    periodEnd: charge.periodEnd.toISOString(),
    currency: charge.currency,
    amountMinor: minorUnits(charge.amountMinor),
    feeMinor: minorUnits(charge.feeMinor),
    totalMinor: minorUnits(charge.totalMinor),
    refundedMinor: minorUnits(charge.refundedMinor),
    attempts: charge.attempts,
    nextRetryAt: iso(charge.nextRetryAt),
    paidAt: iso(charge.paidAt),
    createdAt: charge.createdAt.toISOString(),
  };
}

/**
 * A member's own view. While a declined period is being retried, "next charge"
 * is the retry — the instant the member's card will next be asked — rather than
 * a renewal that cannot happen until the period is paid.
 */
export function toMemberDuesView(dues: MemberDuesRow, open: DuesChargeRow | null): MemberDues {
  const nextChargeAt =
    dues.status === 'past_due'
      ? (open?.nextRetryAt ?? null)
      : dues.cancelAtPeriodEnd
        ? null
        : dues.nextChargeAt;
  return {
    id: dues.id,
    groupId: dues.groupId,
    status: dues.status,
    interval: dues.interval,
    currency: dues.currency,
    feeExempt: dues.feeExempt,
    currentPeriodStart: iso(dues.currentPeriodStart),
    currentPeriodEnd: iso(dues.currentPeriodEnd),
    trialEndsAt: iso(dues.trialEndsAt),
    nextChargeAt: iso(nextChargeAt),
    cancelAtPeriodEnd: dues.cancelAtPeriodEnd,
    openCharge: open === null ? null : toChargeView(open),
    createdAt: dues.createdAt.toISOString(),
  };
}

export function toAdminChargeView(charge: DuesChargeRow): AdminDuesCharge {
  return {
    id: charge.id,
    duesId: charge.duesId,
    groupId: charge.groupId,
    payerUserId: charge.payerUserId,
    payeeUserId: charge.payeeUserId,
    status: charge.status,
    periodStart: charge.periodStart.toISOString(),
    periodEnd: charge.periodEnd.toISOString(),
    currency: charge.currency,
    amountMinor: minorUnits(charge.amountMinor),
    feeMinor: minorUnits(charge.feeMinor),
    totalMinor: minorUnits(charge.totalMinor),
    refundedMinor: minorUnits(charge.refundedMinor),
    attempts: charge.attempts,
    transactionId: charge.paidTransactionId ?? charge.transactionId,
    payoutStatus: charge.payoutStatus,
    paidAt: iso(charge.paidAt),
    paidOutAt: iso(charge.paidOutAt),
    createdAt: charge.createdAt.toISOString(),
  };
}
