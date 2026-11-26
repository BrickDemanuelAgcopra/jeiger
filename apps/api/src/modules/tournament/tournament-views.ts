/**
 * Rows → the `.strict()` views in `@jeiger/contracts` (`tournament-records.ts`).
 * One mapper per view, so the wire carries exactly the schema's fields and the
 * unit tests parse what a service answers with the schema a client will use.
 */

import {
  TournamentRulesetSettingsSchema,
  type CurrencyCode,
  type TournamentDivisionView,
  type TournamentEntryPaymentView,
  type TournamentEntryView,
  type TournamentFeeBillView,
  type TournamentMatchView,
  type TournamentPublicEntryView,
  type TournamentRulesetSummary,
  type TournamentRulesetView,
  type TournamentStaffView,
  type TournamentStageView,
  type TournamentView,
} from '@jeiger/contracts';

import type {
  DivisionRow,
  EntryRow,
  MatchRow,
  MemberRow,
  PaymentRow,
  RulesetRow,
  StaffRow,
  StageRow,
  TournamentRow,
} from './tournament.store.js';
import type { ProfileNameLookup } from '../profile/directory/profile-names.port.js';
import type { FeeBillRow } from './tournament-fee-bill.store.js';

export type DivisionCounts = ReadonlyMap<
  string,
  { readonly placesTaken: number; readonly waitlisted: number }
>;

const iso = (date: Date): string => date.toISOString();
const isoOrNull = (date: Date | null): string | null => (date === null ? null : date.toISOString());

export function rulesetView(row: RulesetRow): TournamentRulesetView {
  return {
    id: row.id,
    sport: row.sport,
    key: row.key,
    version: row.version,
    name: row.name,
    settings: TournamentRulesetSettingsSchema.parse(row.settings),
    status: row.status,
    createdBy: row.createdBy,
    publishedAt: isoOrNull(row.publishedAt),
    createdAt: iso(row.createdAt),
  };
}

/** TASK-244i: a published ruleset as an organizer picks it — no author, no status. */
export function rulesetSummaryView(row: RulesetRow): TournamentRulesetSummary {
  return {
    id: row.id,
    sport: row.sport,
    key: row.key,
    version: row.version,
    name: row.name,
    settings: TournamentRulesetSettingsSchema.parse(row.settings),
  };
}

/**
 * TASK-244i: the organizer's display name through the profile module's name
 * port — `null` for an erased organizer or one with no name.
 */
export async function organizerNameOf(
  names: ProfileNameLookup,
  row: Pick<TournamentRow, 'organizerUserId'>,
): Promise<string | null> {
  if (row.organizerUserId === null) return null;
  return (await names.displayNamesOf([row.organizerUserId])).get(row.organizerUserId) ?? null;
}

/** TASK-244i: names for many tournaments in one lookup. */
export async function organizerNamesOf(
  names: ProfileNameLookup,
  rows: readonly Pick<TournamentRow, 'organizerUserId'>[],
): Promise<ReadonlyMap<string, string>> {
  const ids = [
    ...new Set(rows.flatMap((row) => (row.organizerUserId === null ? [] : [row.organizerUserId]))),
  ];
  return ids.length === 0 ? new Map() : names.displayNamesOf(ids);
}

export function divisionView(row: DivisionRow, counts: DivisionCounts): TournamentDivisionView {
  const count = counts.get(row.id);
  return {
    id: row.id,
    tournamentId: row.tournamentId,
    name: row.name,
    entryKind: row.entryKind,
    teamSize: row.teamSize,
    format: row.format,
    formatSettings: row.formatSettings,
    capacity: row.capacity,
    entryFeeMinor: row.entryFeeMinor,
    status: row.status,
    ordinal: row.ordinal,
    placesTaken: count?.placesTaken ?? 0,
    waitlisted: count?.waitlisted ?? 0,
  };
}

export function tournamentView(
  row: TournamentRow,
  divisions: readonly DivisionRow[],
  counts: DivisionCounts,
  organizerName: string | null,
): TournamentView {
  return {
    id: row.id,
    organizerUserId: row.organizerUserId,
    organizerName,
    sport: row.sport,
    title: row.title,
    description: row.description,
    region: row.region,
    currency: row.currency,
    timezone: row.timezone,
    startsAt: iso(row.startsAt),
    endsAt: iso(row.endsAt),
    status: row.status,
    rulesetId: row.rulesetId,
    rulesetSnapshot:
      row.rulesetSnapshot === null
        ? null
        : TournamentRulesetSettingsSchema.parse(row.rulesetSnapshot),
    completionGrantAt: isoOrNull(row.completionGrantAt),
    feePayer: row.feePayer,
    divisions: divisions.map((division) => divisionView(division, counts)),
    createdAt: iso(row.createdAt),
    updatedAt: iso(row.updatedAt),
  };
}

/** TASK-244c: one member's share, as the entry's members and organizer read it. */
export function paymentView(row: PaymentRow): TournamentEntryPaymentView {
  return {
    id: row.id,
    userId: row.payerUserId,
    rail: row.rail,
    status: row.status,
    shareMinor: row.shareMinor,
    feeMinor: row.feeMinor,
    feePayer: row.feePayer,
    amountMinor: row.amountMinor,
    currency: row.currency as CurrencyCode,
    refundMinor: row.refundMinor,
    paidAt: isoOrNull(row.paidAt),
    paidByUserId: row.paidByUserId,
  };
}

/** TASK-244h: an organizer's offline-fee bill. */
export function feeBillView(row: FeeBillRow): TournamentFeeBillView {
  return {
    id: row.id,
    tournamentId: row.tournamentId,
    tournamentTitle: row.tournamentTitle,
    organizerUserId: row.organizerUserId,
    currency: row.currency as CurrencyCode,
    amountMinor: row.amountMinor,
    status: row.status,
    attempts: row.attempts,
    nextAttemptAt: isoOrNull(row.nextAttemptAt),
    paidAt: isoOrNull(row.paidAt),
    waivedReason: row.waivedReason,
    createdAt: iso(row.createdAt),
    updatedAt: iso(row.updatedAt),
  };
}

export function entryView(
  entry: EntryRow,
  members: readonly MemberRow[],
  tournamentId: string,
  payments: readonly PaymentRow[] = [],
): TournamentEntryView {
  return {
    id: entry.id,
    tournamentId,
    divisionId: entry.divisionId,
    displayName: entry.displayName,
    admission: entry.admission,
    payment: entry.payment,
    paymentRail: entry.paymentRail,
    paymentDueAt: isoOrNull(entry.paymentDueAt),
    payments: payments.filter((row) => row.entryId === entry.id).map(paymentView),
    seed: entry.seed,
    offerExpiresAt: isoOrNull(entry.offerExpiresAt),
    members: members
      .filter((member) => member.entryId === entry.id)
      .map((member) => ({
        userId: member.userId,
        displayName: member.displayName,
        role: member.role,
        status: member.status,
        inviteExpiresAt: isoOrNull(member.inviteExpiresAt),
      })),
    createdAt: iso(entry.createdAt),
  };
}

export function publicEntryView(entry: EntryRow): TournamentPublicEntryView {
  return {
    id: entry.id,
    displayName: entry.displayName,
    admission: entry.admission,
    seed: entry.seed,
  };
}

function matchView(row: MatchRow): TournamentMatchView {
  return {
    id: row.id,
    pool: row.pool,
    round: row.round,
    slot: row.slot,
    entryA: row.entryA,
    entryB: row.entryB,
    sourceA: row.sourceA,
    sourceB: row.sourceB,
    thirdPlace: row.thirdPlace,
    status: row.status,
    winnerEntry: row.winnerEntry,
    // TASK-245a: only a double elimination's matches name a bracket (omitted otherwise).
    ...(row.bracket === null ? {} : { bracket: row.bracket }),
  };
}

export function stageViews(
  stages: readonly StageRow[],
  matches: readonly MatchRow[],
): TournamentStageView[] {
  return stages.map((stage) => ({
    id: stage.id,
    ordinal: stage.ordinal,
    kind: stage.kind,
    status: stage.status,
    matches: matches.filter((match) => match.stageId === stage.id).map(matchView),
  }));
}

export function staffView(row: StaffRow): TournamentStaffView {
  return { userId: row.userId, role: row.role, createdAt: iso(row.createdAt) };
}
