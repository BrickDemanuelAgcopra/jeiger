/**
 * Rows to wire shapes (P103b · `RSVP-5`). Pure. An anonymous donor's or
 * pledger's name is dropped **here**, for every audience but the person
 * themselves and an administrator's id-only list (PRD §12 q1036), so no caller
 * can forget to.
 */

import {
  publicFundraisingTotals,
  type AdminDonation,
  type Donation,
  type DonorListEntry,
  type FundraisingCampaign,
  type FundraisingDonationRow,
  type FundraisingMoneyTotals,
  type FundraisingPledgeRow,
  type Pledge,
} from '@jeiger/contracts';

import { minorUnits } from '../tickets/ticket.store.js';
import type { DonationRow, FundraisingCampaignRow, PledgeRow } from './fundraising.entity.js';

export function toCampaignView(
  row: FundraisingCampaignRow,
  totals: FundraisingMoneyTotals,
): FundraisingCampaign {
  return {
    eventId: row.eventId,
    status: row.status,
    goalMinor: minorUnits(row.goalMinor),
    currency: row.currency,
    deadline: row.deadline.toISOString(),
    closedAt: row.closedAt?.toISOString() ?? null,
    totals: publicFundraisingTotals(totals),
    updatedAt: row.updatedAt.toISOString(),
  };
}

/** The donor's own view: their own pledge link included. */
export function toDonationView(row: DonationRow): Donation {
  return {
    id: row.id,
    eventId: row.eventId,
    status: row.status,
    currency: row.currency,
    amountMinor: minorUnits(row.amountMinor),
    feeMinor: minorUnits(row.feeMinor),
    totalMinor: minorUnits(row.totalMinor),
    refundedMinor: minorUnits(row.refundedMinor),
    anonymous: row.anonymous,
    pledgeId: row.pledgeId,
    paidAt: row.paidAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
  };
}

export function toPledgeView(row: PledgeRow): Pledge {
  return {
    id: row.id,
    eventId: row.eventId,
    status: row.status,
    currency: row.currency,
    amountMinor: minorUnits(row.amountMinor),
    anonymous: row.anonymous,
    fulfilledDonationId: row.fulfilledDonationId,
    createdAt: row.createdAt.toISOString(),
  };
}

/** A name for a person who has not asked to stay anonymous, else `null`. */
function nameOf(
  userId: string | null,
  anonymous: boolean,
  names: ReadonlyMap<string, string>,
): string | null {
  if (anonymous || userId === null) return null;
  return names.get(userId) ?? null;
}

export function toDonorEntry(row: DonationRow, names: ReadonlyMap<string, string>): DonorListEntry {
  return {
    displayName: nameOf(row.donorUserId, row.anonymous, names),
    anonymous: row.anonymous,
    amountMinor: minorUnits(row.amountMinor),
    currency: row.currency,
    at: (row.paidAt ?? row.createdAt).toISOString(),
  };
}

/** The organizer's line. The pledge link is omitted: it would name an anonymous pledger. */
export function toOrganizerDonationRow(
  row: DonationRow,
  names: ReadonlyMap<string, string>,
): FundraisingDonationRow {
  const { pledgeId: _omitted, ...view } = toDonationView(row);
  return { ...view, donorName: nameOf(row.donorUserId, row.anonymous, names) };
}

export function toOrganizerPledgeRow(
  row: PledgeRow,
  names: ReadonlyMap<string, string>,
): FundraisingPledgeRow {
  return { ...toPledgeView(row), pledgerName: nameOf(row.pledgerUserId, row.anonymous, names) };
}

export function toAdminDonationView(row: DonationRow): AdminDonation {
  return {
    id: row.id,
    eventId: row.eventId,
    donorUserId: row.donorUserId,
    payeeUserId: row.payeeUserId,
    status: row.status,
    anonymous: row.anonymous,
    currency: row.currency,
    amountMinor: minorUnits(row.amountMinor),
    feeMinor: minorUnits(row.feeMinor),
    totalMinor: minorUnits(row.totalMinor),
    refundedMinor: minorUnits(row.refundedMinor),
    transactionId: row.transactionId,
    pledgeId: row.pledgeId,
    paidAt: row.paidAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
  };
}
