/**
 * Tournament records and wire shapes (`TRN-1`–`TRN-4`; TASK-244b, PDD §8.14,
 * ADR-182).
 *
 * The engine (`tournament-{rulesets,draws,standings,states}.ts`) is pure
 * arithmetic over seeds and scores; this file is the vocabulary the API stores
 * around it — the catalogues its CHECK constraints are built from (`${list(X)}`,
 * watched by `check-catalogues.test.ts`), the per-sport flags, and the `.strict()`
 * views the API answers with, so a client parses exactly what a mapper sends.
 */

import { z } from 'zod';

import type { FlagKey } from './flag-keys.js';
import {
  CountryCodeSchema,
  CurrencyCodeSchema,
  IdSchema,
  IsoDateTimeSchema,
} from './primitives.js';
import { DrawSourceSchema, TournamentMatchBracketSchema } from './tournament-draws.js';
import { GrandFinalResetSchema, type GrandFinalReset } from './tournament-elimination.js';
import { ROTATING_PLAYERS_MIN, RotatingSettingsSchema } from './tournament-rotating.js';
import { SwissSettingsSchema } from './tournament-swiss.js';
import { TeamTieSettingsSchema } from './tournament-team-ties.js';
import {
  RulesetStatusSchema,
  TournamentEntryKindSchema,
  TournamentFormatSchema,
  TournamentRulesetSettingsSchema,
  TournamentSportSchema,
  type TournamentSport,
} from './tournament-rulesets.js';
import {
  AdmissionStateSchema,
  TournamentMatchStatusSchema,
  TournamentPaymentStateSchema,
  TournamentStatusSchema,
} from './tournament-states.js';

/*
 * ---------------------------------------------------------------------------
 * Catalogues behind CHECK constraints
 * ---------------------------------------------------------------------------
 */

/** A division is configured while the tournament is a draft, drawn at the lock, or cancelled. */
export const TOURNAMENT_DIVISION_STATUSES = ['active', 'drawn', 'cancelled'] as const;
export const TournamentDivisionStatusSchema = z.enum(TOURNAMENT_DIVISION_STATUSES);
export type TournamentDivisionStatus = z.infer<typeof TournamentDivisionStatusSchema>;

/**
 * What one stage of a division's draw is: one round robin, its pools, or a
 * bracket. TASK-245a (q1375): `double_elimination` — one stage whose matches
 * name their bracket (`TOURNAMENT_MATCH_BRACKETS`).
 */
export const TOURNAMENT_STAGE_KINDS = [
  'round_robin',
  'pools',
  'single_elimination',
  'double_elimination',
  // TASK-248 (q1396): one stage whose matches are written a round at a time by the organizer.
  'swiss',
  // TASK-248a (q1420): the same, each match a game of four (its partners on their own rows).
  'rotating_partners',
] as const;
export const TournamentStageKindSchema = z.enum(TOURNAMENT_STAGE_KINDS);
export type TournamentStageKind = z.infer<typeof TournamentStageKindSchema>;

export const TOURNAMENT_STAGE_STATUSES = ['pending', 'generated', 'complete'] as const;
export const TournamentStageStatusSchema = z.enum(TOURNAMENT_STAGE_STATUSES);
export type TournamentStageStatus = z.infer<typeof TournamentStageStatusSchema>;

/** TASK-246 (q1383): `coach` — a team's coach, on no player count, free to coach several teams. */
export const TOURNAMENT_MEMBER_ROLES = ['captain', 'partner', 'player', 'coach'] as const;
export const TournamentMemberRoleSchema = z.enum(TOURNAMENT_MEMBER_ROLES);
export type TournamentMemberRole = z.infer<typeof TournamentMemberRoleSchema>;

export const TOURNAMENT_MEMBER_STATUSES = ['invited', 'accepted', 'declined'] as const;
export const TournamentMemberStatusSchema = z.enum(TOURNAMENT_MEMBER_STATUSES);
export type TournamentMemberStatus = z.infer<typeof TournamentMemberStatusSchema>;

/** Staff roles scoped to one tournament (`TRN-9`). */
export const TOURNAMENT_STAFF_ROLES = ['director', 'scorer', 'check_in'] as const;
export const TournamentStaffRoleSchema = z.enum(TOURNAMENT_STAFF_ROLES);
export type TournamentStaffRole = z.infer<typeof TournamentStaffRoleSchema>;

/** The append-only result log's entry kinds (`TRN-7`); written from TASK-244d on. */
export const TOURNAMENT_RESULT_KINDS = [
  'reported',
  'confirmed',
  'disputed',
  'ruled',
  'corrected',
] as const;
export const TournamentResultKindSchema = z.enum(TOURNAMENT_RESULT_KINDS);
export type TournamentResultKind = z.infer<typeof TournamentResultKindSchema>;

/** Who carries the platform fee on a paid entry (`TRN-5`). */
export const TOURNAMENT_FEE_PAYERS = ['organizer', 'participant'] as const;
export const TournamentFeePayerSchema = z.enum(TOURNAMENT_FEE_PAYERS);
export type TournamentFeePayer = z.infer<typeof TournamentFeePayerSchema>;

/** How an entry was paid: card, offline (marked by a director), or complimentary. */
export const TOURNAMENT_PAYMENT_RAILS = ['card', 'offline', 'comp'] as const;
export const TournamentPaymentRailSchema = z.enum(TOURNAMENT_PAYMENT_RAILS);
export type TournamentPaymentRail = z.infer<typeof TournamentPaymentRailSchema>;

/** The rails a region may offer for entry fees (`tournament.payment_rails`, q1354, q1357). */
export const TOURNAMENT_FEE_RAILS = ['card', 'offline'] as const;
export const TournamentFeeRailSchema = z.enum(TOURNAMENT_FEE_RAILS);
export type TournamentFeeRail = z.infer<typeof TournamentFeeRailSchema>;

/**
 * What `tournament_audit` records (PDD §8.14 "Money"); TASK-244b's acts, and
 * TASK-244c's offline money: a director marking a share paid, or its refund
 * made, by hand with a reference note — never a fake gateway status.
 */
export const TOURNAMENT_AUDIT_ACTIONS = [
  'published',
  'registration_opened',
  'registration_closed',
  'draw_locked',
  'cancelled',
  'staff_added',
  'staff_removed',
  'seed_set',
  'payment_marked_paid',
  'payment_refund_marked',
  // TASK-244d (`TRN-6`, `TRN-7`): a director's acts on matches — a court and time set,
  // a match called or started, a result ruled, a final result corrected.
  'match_scheduled',
  'match_called',
  'match_started',
  'result_ruled',
  'result_corrected',
  // TASK-247 (q1388–q1394): an aggregate division's acts — its course set, a round's start
  // list made, a card recorded, the stepladder seeded and a stepladder game recorded.
  'course_set',
  'start_list_set',
  'scorecard_recorded',
  'stepladder_seeded',
  'stepladder_game_recorded',
  // TASK-248 (q1396, q1402): a Swiss round paired, a queued offline score applied or dismissed.
  'swiss_round_paired',
  'offline_score_resolved',
  // TASK-247b (q1408, q1412): a golf match-play card recorded; a round's venue hold asked
  // of the course, or withdrawn.
  'golf_match_card_recorded',
  'venue_hold_requested',
  'venue_hold_withdrawn',
  // TASK-248a (q1420): a rotating-partner round generated.
  'rotating_round_paired',
  // TASK-245b (q1441): a rubber of a table tennis team tie recorded.
  'tie_rubber_recorded',
] as const;
export const TournamentAuditActionSchema = z.enum(TOURNAMENT_AUDIT_ACTIONS);
export type TournamentAuditAction = z.infer<typeof TournamentAuditActionSchema>;

/**
 * TASK-244h (`TRN-5`, PRD §12 q1363): where an organizer's bill for the
 * platform fees of offline entries stands. `none` is the decision row written
 * when nothing was owed (fee rows ship at zero), so the sweep never asks again;
 * `failed` is a bill whose retries (`tournament.fee_bill_retry_hours`) are spent.
 */
export const TOURNAMENT_FEE_BILL_STATUSES = [
  'pending',
  'paid',
  'failed',
  'waived',
  'none',
] as const;
export const TournamentFeeBillStatusSchema = z.enum(TOURNAMENT_FEE_BILL_STATUSES);
export type TournamentFeeBillStatus = z.infer<typeof TournamentFeeBillStatusSchema>;

/**
 * TASK-244h (q1363): an organizer's standing for fee bills — a column beside the
 * bills, never a state an administrator undoes. `past_due` refuses publishing a
 * tournament with a priced division; running one already published is never blocked.
 */
export const TOURNAMENT_ORGANIZER_STANDINGS = ['good', 'past_due'] as const;
export const TournamentOrganizerStandingSchema = z.enum(TOURNAMENT_ORGANIZER_STANDINGS);
export type TournamentOrganizerStanding = z.infer<typeof TournamentOrganizerStandingSchema>;

/** The one value `tournament.prize_mode` accepts in v1 (q1352): never an entry-funded pool. */
export const TOURNAMENT_PRIZE_MODES = ['organizer_or_sponsor'] as const;

/*
 * ---------------------------------------------------------------------------
 * Sports and their flags (q1361)
 * ---------------------------------------------------------------------------
 */

/**
 * The flag each sport ships behind, asked beside `tournaments`. A sport with
 * no entry here cannot be created at all, whatever rulesets exist for it.
 */
export const TOURNAMENT_SPORT_FLAGS: Readonly<Partial<Record<TournamentSport, FlagKey>>> = {
  pickleball: 'tournaments_pickleball',
  tennis: 'tournaments_tennis',
  table_tennis: 'tournaments_table_tennis',
  volleyball: 'tournaments_volleyball',
  basketball: 'tournaments_basketball',
  golf: 'tournaments_golf',
  bowling: 'tournaments_bowling',
};

/** How many players one entry of a kind fields; a team's is its ruleset's `rosterMin` (R3). */
export function teamSizeOf(kind: 'singles' | 'doubles'): number {
  return kind === 'singles' ? 1 : 2;
}

/*
 * ---------------------------------------------------------------------------
 * Format settings
 * ---------------------------------------------------------------------------
 */

/**
 * TASK-245a (q1374): how a division's bracket places its entrants. `standard`
 * — the seed lines (`seedLines`), byes to the top seeds; `usta` — the USTA
 * draw sheet (`ustaDrawSheet`: seeds drawn by lot within their groups, the
 * unseeded by lot), single elimination only, with the organizer's seeds
 * counted against `ustaMaxSeeds`. Stored in `format_settings`, so no column.
 */
export const TOURNAMENT_DIVISION_SEEDINGS = ['standard', 'usta'] as const;
export const TournamentDivisionSeedingSchema = z.enum(TOURNAMENT_DIVISION_SEEDINGS);
export type TournamentDivisionSeeding = z.infer<typeof TournamentDivisionSeedingSchema>;

/**
 * A division's draw options. `pools` and `qualifiersPerPool` are a
 * `pools_knockout` division's alone; `thirdPlace` adds the bronze match to a
 * single-elimination bracket. TASK-245a: `grandFinalReset` is a
 * `double_elimination` division's alone (absent = `double`, q1375) and
 * `seeding` a `single_elimination` division's (absent = `standard`, q1374).
 * Both are **omitted** from the wire when absent, so an app built before them
 * still parses every division that does not use them.
 */
export const TournamentFormatSettingsSchema = z
  .object({
    pools: z.int().min(2).max(32).nullable(),
    qualifiersPerPool: z.int().min(1).max(8).nullable(),
    thirdPlace: z.boolean(),
    grandFinalReset: GrandFinalResetSchema.optional(),
    seeding: TournamentDivisionSeedingSchema.optional(),
    /** TASK-248 (q1396): a `swiss` division's rounds, bye score and tie-breaks; required there. */
    swiss: SwissSettingsSchema.optional(),
    /**
     * TASK-248a (q1420): a `rotating_partners` division's rounds and courts; required there,
     * refused elsewhere, and omitted from every other division so older apps still parse them.
     */
    rotating: RotatingSettingsSchema.optional(),
    /**
     * TASK-245b (q1440): a table tennis team division's tie system; required there,
     * refused elsewhere (`teamTieSettingsProblem`), omitted from every other division.
     */
    teamTie: TeamTieSettingsSchema.optional(),
  })
  .strict();
export type TournamentFormatSettings = z.infer<typeof TournamentFormatSettingsSchema>;

/** The grand final a double-elimination division plays (q1375): `double` unless set. */
export function grandFinalResetOf(settings: TournamentFormatSettings): GrandFinalReset {
  return settings.grandFinalReset ?? 'double';
}

/** How a division seeds its bracket (q1374): `standard` unless set. */
export function seedingOf(settings: TournamentFormatSettings): TournamentDivisionSeeding {
  return settings.seeding ?? 'standard';
}

/**
 * TASK-248a (q1420): a format that registers individuals and makes its own teams
 * (rotating partners) takes `singles` entries only; `null` when the pair fits.
 */
export function formatEntryKindProblem(
  format: z.infer<typeof TournamentFormatSchema>,
  entryKind: z.infer<typeof TournamentEntryKindSchema>,
): 'individuals_required' | null {
  return format === 'rotating_partners' && entryKind !== 'singles' ? 'individuals_required' : null;
}

/** Why a division's format settings cannot draw, or `null` when they can. */
export function formatSettingsProblem(
  format: z.infer<typeof TournamentFormatSchema>,
  settings: TournamentFormatSettings,
  capacity: number,
):
  | 'pools_required'
  | 'pools_not_allowed'
  | 'capacity_below_pools'
  | 'reset_not_allowed'
  | 'seeding_not_allowed'
  | 'third_place_not_allowed'
  | 'swiss_required'
  | 'swiss_not_allowed'
  | 'swiss_rounds_over_capacity'
  | 'rotating_required'
  | 'rotating_not_allowed'
  | 'rotating_capacity_below_four'
  | null {
  // TASK-248a (q1420): a rotating-partner division names its rounds and holds one game of four.
  if (format === 'rotating_partners') {
    if (settings.rotating === undefined) return 'rotating_required';
    if (capacity < ROTATING_PLAYERS_MIN) return 'rotating_capacity_below_four';
  } else if (settings.rotating !== undefined) {
    return 'rotating_not_allowed';
  }
  if (format === 'swiss') {
    if (settings.swiss === undefined) return 'swiss_required';
    // Every round pairs two different entries, so a full field meets at most capacity − 1 others.
    if (settings.swiss.rounds > capacity - 1) return 'swiss_rounds_over_capacity';
  } else if (settings.swiss !== undefined) {
    return 'swiss_not_allowed';
  }
  if (settings.grandFinalReset !== undefined && format !== 'double_elimination') {
    return 'reset_not_allowed';
  }
  if (seedingOf(settings) === 'usta' && format !== 'single_elimination') {
    return 'seeding_not_allowed';
  }
  // A double elimination's loser already plays on: there is no bronze match to add; an
  // aggregate division (TASK-247) plays no match at all.
  if (
    settings.thirdPlace &&
    (format === 'double_elimination' ||
      format === 'aggregate' ||
      format === 'swiss' ||
      format === 'rotating_partners')
  ) {
    return 'third_place_not_allowed';
  }
  if (format === 'pools_knockout') {
    if (settings.pools === null || settings.qualifiersPerPool === null) return 'pools_required';
    if (capacity < settings.pools * Math.max(2, settings.qualifiersPerPool)) {
      return 'capacity_below_pools';
    }
    return null;
  }
  return settings.pools === null && settings.qualifiersPerPool === null
    ? null
    : 'pools_not_allowed';
}

/*
 * ---------------------------------------------------------------------------
 * Views
 * ---------------------------------------------------------------------------
 */

export const TournamentRulesetViewSchema = z
  .object({
    id: IdSchema,
    sport: TournamentSportSchema,
    key: z.string(),
    version: z.int().min(1),
    name: z.string(),
    settings: TournamentRulesetSettingsSchema,
    status: RulesetStatusSchema,
    createdBy: IdSchema.nullable(),
    publishedAt: IsoDateTimeSchema.nullable(),
    createdAt: IsoDateTimeSchema,
  })
  .strict();
export type TournamentRulesetView = z.infer<typeof TournamentRulesetViewSchema>;

export const TournamentDivisionViewSchema = z
  .object({
    id: IdSchema,
    tournamentId: IdSchema,
    name: z.string(),
    entryKind: TournamentEntryKindSchema,
    teamSize: z.int().min(1),
    format: TournamentFormatSchema,
    formatSettings: TournamentFormatSettingsSchema,
    capacity: z.int().min(2),
    entryFeeMinor: z.int().min(0),
    status: TournamentDivisionStatusSchema,
    ordinal: z.int().min(0),
    /** Entries holding a place (`ADMISSION_HOLDS_PLACE`). */
    placesTaken: z.int().min(0),
    waitlisted: z.int().min(0),
  })
  .strict();
export type TournamentDivisionView = z.infer<typeof TournamentDivisionViewSchema>;

export const TournamentViewSchema = z
  .object({
    id: IdSchema,
    organizerUserId: IdSchema.nullable(),
    /**
     * TASK-244i (`TRN-9`): the organizer's display name, read through the
     * profile module's name port; `null` once the organizer is erased or has
     * no name.
     */
    organizerName: z.string().nullable(),
    sport: TournamentSportSchema,
    title: z.string(),
    description: z.string().nullable(),
    region: CountryCodeSchema,
    currency: CurrencyCodeSchema,
    timezone: z.string(),
    startsAt: IsoDateTimeSchema,
    endsAt: IsoDateTimeSchema,
    status: TournamentStatusSchema,
    rulesetId: IdSchema,
    /** The settings frozen at publish; `null` on a draft. */
    rulesetSnapshot: TournamentRulesetSettingsSchema.nullable(),
    completionGrantAt: IsoDateTimeSchema.nullable(),
    feePayer: TournamentFeePayerSchema,
    divisions: z.array(TournamentDivisionViewSchema),
    createdAt: IsoDateTimeSchema,
    updatedAt: IsoDateTimeSchema,
  })
  .strict();
export type TournamentView = z.infer<typeof TournamentViewSchema>;

export const TournamentEntryMemberViewSchema = z
  .object({
    userId: IdSchema.nullable(),
    displayName: z.string(),
    role: TournamentMemberRoleSchema,
    status: TournamentMemberStatusSchema,
    inviteExpiresAt: IsoDateTimeSchema.nullable(),
  })
  .strict();
export type TournamentEntryMemberView = z.infer<typeof TournamentEntryMemberViewSchema>;

/**
 * One player's share of a paid entry (TASK-244c, `TRN-5`): each member of a
 * doubles entry pays their own, and the entry is confirmed only when every
 * share is paid. `amountMinor` is what the player is charged — the share plus
 * the platform fee when the tournament passes it on (`feePayer`).
 */
export const TournamentEntryPaymentViewSchema = z
  .object({
    id: IdSchema,
    userId: IdSchema.nullable(),
    rail: TournamentFeeRailSchema,
    status: TournamentPaymentStateSchema,
    shareMinor: z.int().min(0),
    feeMinor: z.int().min(0),
    feePayer: TournamentFeePayerSchema,
    amountMinor: z.int().min(0),
    currency: CurrencyCodeSchema,
    refundMinor: z.int().min(0),
    paidAt: IsoDateTimeSchema.nullable(),
    /**
     * TASK-244h (q1362): who paid this share by card — the member, or the entry's
     * captain paying a partner's share; `null` until paid, offline, or erased.
     */
    paidByUserId: IdSchema.nullable(),
  })
  .strict();
export type TournamentEntryPaymentView = z.infer<typeof TournamentEntryPaymentViewSchema>;

/** An entry as its organizer and its own members read it. */
export const TournamentEntryViewSchema = z
  .object({
    id: IdSchema,
    tournamentId: IdSchema,
    divisionId: IdSchema,
    displayName: z.string(),
    admission: AdmissionStateSchema,
    payment: TournamentPaymentStateSchema,
    /** TASK-244c: how a paid entry is paid; `null` for a free one. */
    paymentRail: TournamentPaymentRailSchema.nullable(),
    /** TASK-244c: while `pending_payment`, when the held place is released. */
    paymentDueAt: IsoDateTimeSchema.nullable(),
    /** TASK-244c: one per member once the entry is waiting for payment. */
    payments: z.array(TournamentEntryPaymentViewSchema),
    seed: z.int().min(1).nullable(),
    offerExpiresAt: IsoDateTimeSchema.nullable(),
    members: z.array(TournamentEntryMemberViewSchema),
    createdAt: IsoDateTimeSchema,
  })
  .strict();
export type TournamentEntryView = z.infer<typeof TournamentEntryViewSchema>;

/** One of a person's own entries, with where it is ("my entries"). */
export const MyTournamentEntryViewSchema = z
  .object({
    entry: TournamentEntryViewSchema,
    tournamentTitle: z.string(),
    tournamentStatus: TournamentStatusSchema,
    divisionName: z.string(),
  })
  .strict();
export type MyTournamentEntryView = z.infer<typeof MyTournamentEntryViewSchema>;

/**
 * A card checkout for one share (TASK-244c): the entry as it now stands and the
 * client secret Stripe Elements confirms; `null` once the share needs no card.
 */
export const TournamentCheckoutViewSchema = z
  .object({
    entry: TournamentEntryViewSchema,
    paymentId: IdSchema,
    clientSecret: z.string().nullable(),
  })
  .strict();
export type TournamentCheckoutView = z.infer<typeof TournamentCheckoutViewSchema>;

/** An entry on a public page: its name and standing, and nobody's account (`TRN-9`). */
export const TournamentPublicEntryViewSchema = z
  .object({
    id: IdSchema,
    displayName: z.string(),
    admission: AdmissionStateSchema,
    seed: z.int().min(1).nullable(),
  })
  .strict();
export type TournamentPublicEntryView = z.infer<typeof TournamentPublicEntryViewSchema>;

export const TournamentMatchViewSchema = z
  .object({
    id: IdSchema,
    pool: z.int().min(0).nullable(),
    round: z.int().min(1),
    slot: z.int().min(0),
    entryA: IdSchema.nullable(),
    entryB: IdSchema.nullable(),
    sourceA: DrawSourceSchema,
    sourceB: DrawSourceSchema,
    thirdPlace: z.boolean(),
    status: TournamentMatchStatusSchema,
    winnerEntry: IdSchema.nullable(),
    /**
     * TASK-245a (q1375): a double elimination's bracket; **omitted** for every
     * other stage, so an app built before it still parses those draws.
     */
    bracket: TournamentMatchBracketSchema.optional(),
  })
  .strict();
export type TournamentMatchView = z.infer<typeof TournamentMatchViewSchema>;

export const TournamentStageViewSchema = z
  .object({
    id: IdSchema,
    ordinal: z.int().min(1),
    kind: TournamentStageKindSchema,
    status: TournamentStageStatusSchema,
    matches: z.array(TournamentMatchViewSchema),
  })
  .strict();
export type TournamentStageView = z.infer<typeof TournamentStageViewSchema>;

export const TournamentStaffViewSchema = z
  .object({ userId: IdSchema, role: TournamentStaffRoleSchema, createdAt: IsoDateTimeSchema })
  .strict();
export type TournamentStaffView = z.infer<typeof TournamentStaffViewSchema>;

/**
 * TASK-244h (`TRN-5`, PRD §12 q1363): one tournament's bill for the platform
 * fees of its offline entries that ended paid — written once after `ends_at`
 * (or a cancellation) and charged to the organizer's saved card off-session.
 */
export const TournamentFeeBillViewSchema = z
  .object({
    id: IdSchema,
    tournamentId: IdSchema,
    tournamentTitle: z.string(),
    organizerUserId: IdSchema.nullable(),
    currency: CurrencyCodeSchema,
    amountMinor: z.int().min(0),
    status: TournamentFeeBillStatusSchema,
    attempts: z.int().min(0),
    nextAttemptAt: IsoDateTimeSchema.nullable(),
    paidAt: IsoDateTimeSchema.nullable(),
    waivedReason: z.string().nullable(),
    createdAt: IsoDateTimeSchema,
    updatedAt: IsoDateTimeSchema,
  })
  .strict();
export type TournamentFeeBillView = z.infer<typeof TournamentFeeBillViewSchema>;

/** TASK-244h: an organizer's own fee bills, newest first, and their standing. */
export const MyTournamentFeeBillsViewSchema = z
  .object({
    standing: TournamentOrganizerStandingSchema,
    items: z.array(TournamentFeeBillViewSchema),
  })
  .strict();
export type MyTournamentFeeBillsView = z.infer<typeof MyTournamentFeeBillsViewSchema>;

/*
 * ---------------------------------------------------------------------------
 * TASK-244i: browsing, the ruleset picker, the organizer's read, email invites
 * ---------------------------------------------------------------------------
 */

/** `GET /me/tournaments/:id`: the tournament as its organizer manages it. */
export const TournamentManageViewSchema = z
  .object({
    tournament: TournamentViewSchema,
    entries: z.array(TournamentEntryViewSchema),
    staff: z.array(TournamentStaffViewSchema),
  })
  .strict();
export type TournamentManageView = z.infer<typeof TournamentManageViewSchema>;

/**
 * `GET /tournament-rulesets?sport=`: a published ruleset an organizer may pick
 * for a draft — what it is called and the rules it plays under, and nothing
 * about who wrote it.
 */
export const TournamentRulesetSummarySchema = z
  .object({
    id: IdSchema,
    sport: TournamentSportSchema,
    key: z.string(),
    version: z.int().min(1),
    name: z.string(),
    settings: TournamentRulesetSettingsSchema,
  })
  .strict();
export type TournamentRulesetSummary = z.infer<typeof TournamentRulesetSummarySchema>;

/** The most tournaments one browse page answers with. */
export const TOURNAMENT_BROWSE_LIMIT_MAX = 50;
/** The page size when a browse names none. */
export const TOURNAMENT_BROWSE_LIMIT_DEFAULT = 20;

/**
 * The statuses a public browse lists: published and later, never a draft and
 * never one called off or archived (q1365).
 */
export const TOURNAMENT_BROWSE_STATUSES = [
  'published',
  'registration_open',
  'registration_closed',
  'draw_locked',
  'live',
  'completed',
] as const satisfies readonly z.infer<typeof TournamentStatusSchema>[];

/**
 * `GET /tournaments`: one page of published tournaments, soonest first.
 * `nextCursor` is the last item's id — the API looks that row up and continues
 * after its `(starts_at, id)` — or `null` on the last page.
 */
export const TournamentBrowsePageSchema = z
  .object({
    items: z.array(TournamentViewSchema),
    nextCursor: IdSchema.nullable(),
  })
  .strict();
export type TournamentBrowsePage = z.infer<typeof TournamentBrowsePageSchema>;

/** The longest email address a partner invitation accepts (RFC 5321's path limit). */
export const TOURNAMENT_PARTNER_EMAIL_MAX = 254;

/**
 * The name an email-invited partner's member row carries until somebody claims
 * the invitation: the address itself is sealed and never shown (q1366).
 */
export const TOURNAMENT_EMAIL_INVITEE_NAME = 'Invited partner';

/** `POST /tournaments/:id/invitations/claim`: the token from the emailed link. */
export const TournamentInvitationClaimSchema = z
  .object({ token: z.string().min(20).max(200) })
  .strict();
export type TournamentInvitationClaim = z.infer<typeof TournamentInvitationClaimSchema>;
