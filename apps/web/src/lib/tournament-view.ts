/**
 * Tournaments on the web, as pure functions (TASK-244e · `TRN-1`, `TRN-9`; feature
 * map §14a; PDD §8.14).
 *
 * No `server-only` and no `'use client'`: the pages, the Server Actions, the
 * client controls and the unit tests all import it. It holds the routes, the
 * organizer's list page shape, which controls an entry offers its viewer, what
 * a paid entry asks of whom (TASK-244i), and how a draw is laid out as a
 * bracket or as pools. The organizer's manage read is `TournamentManageViewSchema`
 * in `@jeiger/contracts` (TASK-244i), no longer composed here.
 */

import { z } from 'zod';
import {
  TOURNAMENT_SPORT_FLAGS,
  TOURNAMENT_TRANSITIONS,
  TournamentViewSchema,
  canTransition,
  isEmailInvitation,
  type DrawSource,
  type TournamentDivisionView,
  type TournamentMatchBracket,
  type TournamentEntryMemberView,
  type TournamentEntryPaymentView,
  type TournamentEntryView,
  type TournamentMatchView,
  type TournamentSport,
  type TournamentStageView,
  type TournamentStatus,
} from '@jeiger/contracts';

/* ------------------------------------------------------------------ routes */

export const TOURNAMENTS_PATH = '/tournaments';
export const NEW_TOURNAMENT_PATH = '/tournaments/new';

export const tournamentHref = (tournamentId: string): `/tournaments/${string}` =>
  `/tournaments/${encodeURIComponent(tournamentId)}`;

export const tournamentManageHref = (tournamentId: string): `/tournaments/${string}/manage` =>
  `/tournaments/${encodeURIComponent(tournamentId)}/manage`;

/** TASK-248a: the organizer's circuits, one circuit's public page, and its console. */
export const CIRCUITS_PATH = '/tournaments/circuits';

export const circuitHref = (circuitId: string): `/tournaments/circuits/${string}` =>
  `/tournaments/circuits/${encodeURIComponent(circuitId)}`;

export const circuitManageHref = (circuitId: string): `/tournaments/circuits/${string}/manage` =>
  `/tournaments/circuits/${encodeURIComponent(circuitId)}/manage`;

/** TASK-244i: where an emailed partner invitation lands (the token stays in the query). */
export const tournamentJoinHref = (tournamentId: string): `/tournaments/${string}/join` =>
  `/tournaments/${encodeURIComponent(tournamentId)}/join`;

/* ------------------------------------------------------------------ browse */

/** The sports a visitor may filter the open list by: those that have a flag (q1361). */
export const BROWSABLE_SPORTS: readonly TournamentSport[] = (
  Object.keys(TOURNAMENT_SPORT_FLAGS) as TournamentSport[]
).filter((sport) => TOURNAMENT_SPORT_FLAGS[sport] !== undefined);

/** How many open tournaments one page of the list asks for. */
export const BROWSE_PAGE_SIZE = 20;

/** A browse filter read from the page's query: unknown values are dropped, never forwarded. */
export interface BrowseFilter {
  readonly sport?: TournamentSport;
  readonly cursor?: string;
}

const CURSOR = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

/** One query value, or nothing for an absent or repeated parameter. */
function one(value: string | readonly string[] | undefined): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

export function browseFilterOf(query: {
  readonly sport?: string | readonly string[] | undefined;
  readonly cursor?: string | readonly string[] | undefined;
}): BrowseFilter {
  const sport = one(query.sport);
  const cursor = one(query.cursor);
  return {
    ...(sport !== undefined && (BROWSABLE_SPORTS as readonly string[]).includes(sport)
      ? { sport: sport as TournamentSport }
      : {}),
    ...(cursor !== undefined && CURSOR.test(cursor) ? { cursor: cursor.toLowerCase() } : {}),
  };
}

/** The API's browse query for a filter: open registration only (TASK-244i). */
export function browseQueryOf(filter: BrowseFilter, limit: number): string {
  const query = new URLSearchParams({ open: 'true', limit: String(limit) });
  if (filter.sport !== undefined) query.set('sport', filter.sport);
  if (filter.cursor !== undefined) query.set('cursor', filter.cursor);
  return query.toString();
}

/** The list page's own link for a filter (the "more" link carries the cursor). */
export function browseHref(filter: BrowseFilter): string {
  const query = new URLSearchParams();
  if (filter.sport !== undefined) query.set('sport', filter.sport);
  if (filter.cursor !== undefined) query.set('cursor', filter.cursor);
  const text = query.toString();
  return text === '' ? TOURNAMENTS_PATH : `${TOURNAMENTS_PATH}?${text}`;
}

/* ------------------------------------------------------------- wire shapes */

export const TournamentPageSchema = z
  .object({ items: z.array(TournamentViewSchema), total: z.int().min(0) })
  .strict();

/* ------------------------------------------------------------- lifecycle */

/** The organizer's lifecycle moves, each drawn only where the machine allows it. */
export type LifecycleMove = 'publish' | 'open' | 'close' | 'draw' | 'cancel';

const MOVE_TARGET: Readonly<Record<LifecycleMove, TournamentStatus>> = {
  publish: 'published',
  open: 'registration_open',
  close: 'registration_closed',
  draw: 'draw_locked',
  cancel: 'cancelled',
};

/** Which moves the organizer is offered from `status` (`TOURNAMENT_TRANSITIONS`). */
export function lifecycleMoves(status: TournamentStatus): LifecycleMove[] {
  return (Object.keys(MOVE_TARGET) as LifecycleMove[]).filter((move) =>
    canTransition(TOURNAMENT_TRANSITIONS, status, MOVE_TARGET[move]),
  );
}

/** Statuses in which seeds may still change and entries may still withdraw. */
const BEFORE_DRAW: ReadonlySet<TournamentStatus> = new Set([
  'published',
  'registration_open',
  'registration_closed',
]);

export function isBeforeDraw(status: TournamentStatus): boolean {
  return BEFORE_DRAW.has(status);
}

/** A draw exists once the tournament is locked (and stays readable through the end). */
export function hasDraw(status: TournamentStatus): boolean {
  return status === 'draw_locked' || status === 'live' || status === 'completed';
}

/* ------------------------------------------------------------ entry controls */

/** What an entry offers the person reading it. */
export type EntryControl = 'accept_partner' | 'decline_partner' | 'accept_offer' | 'withdraw';

/** An entry that no longer stands: nothing is offered on it. */
const CLOSED_ADMISSIONS = new Set(['withdrawn', 'disqualified']);

/**
 * The controls `viewerId` is offered on `entry`, judged at the server's `now`.
 *
 * - An **invited partner** answers the invitation (accept or decline) while it
 *   stands; declining withdraws the entry, so nothing else is offered then.
 * - A member of an entry the **waitlist offered** a place may take it while
 *   the offer stands.
 * - A member who has accepted may **withdraw** until the draw is made.
 */
export function entryControlsFor(
  entry: TournamentEntryView,
  viewerId: string | null,
  tournamentStatus: TournamentStatus,
  now: number,
): EntryControl[] {
  if (viewerId === null || CLOSED_ADMISSIONS.has(entry.admission)) return [];
  const me = entry.members.find((member) => member.userId === viewerId);
  if (me === undefined) return [];
  const standing = (deadline: string | null): boolean =>
    deadline === null || Date.parse(deadline) > now;

  if (me.status === 'invited') {
    return entry.admission === 'pending_partner' && standing(me.inviteExpiresAt)
      ? ['accept_partner', 'decline_partner']
      : [];
  }
  if (me.status !== 'accepted') return [];

  const controls: EntryControl[] = [];
  if (entry.admission === 'offered' && standing(entry.offerExpiresAt)) {
    controls.push('accept_offer');
  }
  if (isBeforeDraw(tournamentStatus)) controls.push('withdraw');
  return controls;
}

/** This viewer's standing entry in a division, if any (a withdrawn one may enter again). */
export function standingEntryIn(
  entries: readonly TournamentEntryView[],
  divisionId: string,
): TournamentEntryView | undefined {
  return entries.find(
    (entry) => entry.divisionId === divisionId && !CLOSED_ADMISSIONS.has(entry.admission),
  );
}

/* -------------------------------------------------------------- divisions */

/**
 * How much of a division the organizer may still edit (TASK-244i): every field
 * on a draft; after publishing and before the draw, its name and a capacity no
 * lower than the places held (the API decides under the division lock); nothing
 * after that.
 */
export type DivisionEditMode = 'full' | 'limited' | 'none';

export function divisionEditMode(
  status: TournamentStatus,
  division: Pick<TournamentDivisionView, 'status'>,
): DivisionEditMode {
  if (division.status !== 'active') return 'none';
  if (status === 'draft') return 'full';
  return isBeforeDraw(status) ? 'limited' : 'none';
}

/** Whether a division may be removed: a draft's, or one holding no place before the draw. */
export function canRemoveDivision(
  status: TournamentStatus,
  division: Pick<TournamentDivisionView, 'status' | 'placesTaken'>,
): boolean {
  if (division.status !== 'active') return false;
  if (status === 'draft') return true;
  return isBeforeDraw(status) && division.placesTaken === 0;
}

/* --------------------------------------------------------------- payments */

/** A share still waiting for its money. */
const OWING: ReadonlySet<string> = new Set(['pending', 'failed']);

/** The viewer's own share of an entry, if it has one. */
export function myShare(
  entry: TournamentEntryView,
  viewerId: string | null,
): TournamentEntryPaymentView | undefined {
  if (viewerId === null) return undefined;
  return entry.payments.find((payment) => payment.userId === viewerId);
}

/**
 * The shares the viewer may pay by card now (TASK-244c, q1362): their own while
 * it is owed, and — as the entry's accepted captain — a partner's owed share.
 * Only while the entry holds its place waiting for payment.
 */
export function cardPayableShares(
  entry: TournamentEntryView,
  viewerId: string | null,
): TournamentEntryPaymentView[] {
  if (viewerId === null || entry.admission !== 'pending_payment') return [];
  const me = entry.members.find((member) => member.userId === viewerId);
  if (me?.status !== 'accepted') return [];
  return entry.payments.filter(
    (payment) =>
      payment.rail === 'card' &&
      OWING.has(payment.status) &&
      (payment.userId === viewerId || me.role === 'captain'),
  );
}

/** One offline share an organizer acts on, with its entry. */
export interface OfflineShareRow {
  readonly entry: TournamentEntryView;
  readonly payment: TournamentEntryPaymentView;
  /** `paid` marks money that arrived; `refunded` marks a refund handed back. */
  readonly mark: 'paid' | 'refunded';
}

/**
 * The offline shares waiting for the organizer (TASK-244c): owed ones to mark
 * paid while the entry still holds its place, and decided refunds to mark
 * handed back.
 */
export function offlineSharesToMark(entries: readonly TournamentEntryView[]): OfflineShareRow[] {
  return entries.flatMap((entry) =>
    entry.payments.flatMap((payment): OfflineShareRow[] => {
      if (payment.rail !== 'offline') return [];
      if (payment.status === 'pending' && entry.admission === 'pending_payment') {
        return [{ entry, payment, mark: 'paid' }];
      }
      if (payment.status === 'refund_pending') return [{ entry, payment, mark: 'refunded' }];
      return [];
    }),
  );
}

/** The member a share belongs to, by name (an erased payer has none). */
export function payerName(
  entry: TournamentEntryView,
  payment: TournamentEntryPaymentView,
): string | null {
  return entry.members.find((member) => member.userId === payment.userId)?.displayName ?? null;
}

/** Whether a member is a partner invited by address and not yet claimed (q1366). */
export function isInvitedByEmail(member: TournamentEntryMemberView): boolean {
  return isEmailInvitation(member);
}

/* --------------------------------------------------------------- partners */

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/iu;

/**
 * The account a partner box names. The API takes an account id; people share
 * a profile link (`/u/<id>`), so the first id in what was typed is the answer.
 * `undefined` when nothing typed holds one.
 */
export function accountIdIn(typed: string | undefined): string | undefined {
  if (typed === undefined) return undefined;
  return UUID.exec(typed)?.[0]?.toLowerCase();
}

/** An emailed invitation's token as the page received it: one value, the minted shape. */
export function inviteTokenOf(value: string | readonly string[] | undefined): string | undefined {
  if (typeof value !== 'string') return undefined;
  return /^[A-Za-z0-9_-]{20,200}$/u.test(value) ? value : undefined;
}

/* -------------------------------------------------------------------- draws */

/** What fills a slot of a match that has no entry yet. */
export type SlotLabel =
  | { readonly kind: 'entry'; readonly name: string; readonly seed: number | null }
  | { readonly kind: 'seed'; readonly seed: number }
  | {
      readonly kind: 'winner' | 'loser';
      readonly round: number;
      readonly match: number;
      /** TASK-245a: the double-elimination bracket the match is in (absent elsewhere). */
      readonly bracket?: TournamentMatchBracket;
    }
  | { readonly kind: 'pool_place'; readonly pool: string; readonly place: number }
  | { readonly kind: 'unknown' };

/** Pools are lettered: 0 → A. */
export function poolLetter(pool: number): string {
  return String.fromCodePoint(65 + (pool % 26));
}

export interface EntryName {
  readonly displayName: string;
  readonly seed: number | null;
}

/** One side of a match: its entry by name, or where the entry will come from. */
export function slotLabel(
  entryId: string | null,
  source: DrawSource,
  names: ReadonlyMap<string, EntryName>,
): SlotLabel {
  if (entryId !== null) {
    const named = names.get(entryId);
    return named === undefined
      ? { kind: 'unknown' }
      : { kind: 'entry', name: named.displayName, seed: named.seed };
  }
  switch (source.kind) {
    case 'seed':
      return { kind: 'seed', seed: source.seed };
    case 'winner':
    case 'loser':
      return {
        kind: source.kind,
        round: source.round,
        match: source.slot + 1,
        ...(source.bracket === undefined ? {} : { bracket: source.bracket }),
      };
    case 'pool_place':
      return { kind: 'pool_place', pool: poolLetter(source.pool), place: source.place };
  }
}

export interface BracketRound {
  readonly round: number;
  /** From the end: 0 is the final, 1 the semifinals, 2 the quarterfinals. */
  readonly fromEnd: number;
  readonly matches: readonly TournamentMatchView[];
}

export interface BracketLayout {
  readonly rounds: readonly BracketRound[];
  readonly thirdPlace: TournamentMatchView | null;
}

/** A single-elimination stage as rounds of matches in slot order, and its bronze match. */
export function bracketLayout(stage: TournamentStageView): BracketLayout {
  const byRound = new Map<number, TournamentMatchView[]>();
  let thirdPlace: TournamentMatchView | null = null;
  for (const match of stage.matches) {
    if (match.thirdPlace) {
      thirdPlace = match;
      continue;
    }
    const list = byRound.get(match.round) ?? [];
    list.push(match);
    byRound.set(match.round, list);
  }
  const ordered = [...byRound.keys()].toSorted((a, b) => a - b);
  return {
    rounds: ordered.map((round, index) => ({
      round,
      fromEnd: ordered.length - 1 - index,
      matches: (byRound.get(round) ?? []).toSorted((a, b) => a.slot - b.slot),
    })),
    thirdPlace,
  };
}

export interface PoolGroup {
  /** `null` for a division that is one round robin. */
  readonly pool: number | null;
  readonly rounds: readonly {
    readonly round: number;
    readonly matches: readonly TournamentMatchView[];
  }[];
}

/** A round-robin or pools stage as pools of rounds of pairs. */
export function poolGroups(stage: TournamentStageView): PoolGroup[] {
  const byPool = new Map<number | null, Map<number, TournamentMatchView[]>>();
  for (const match of stage.matches) {
    const rounds = byPool.get(match.pool) ?? new Map<number, TournamentMatchView[]>();
    const list = rounds.get(match.round) ?? [];
    list.push(match);
    rounds.set(match.round, list);
    byPool.set(match.pool, rounds);
  }
  return [...byPool.entries()]
    .toSorted(([a], [b]) => (a ?? -1) - (b ?? -1))
    .map(([pool, rounds]) => ({
      pool,
      rounds: [...rounds.entries()]
        .toSorted(([a], [b]) => a - b)
        .map(([round, matches]) => ({
          round,
          matches: matches.toSorted((x, y) => x.slot - y.slot),
        })),
    }));
}

/**
 * TASK-245a (q1375): a double-elimination stage as its brackets — the phone's
 * grouping too, so the contracts hold it (`tournamentEliminationSections`).
 */
export {
  tournamentEliminationSections as eliminationLayout,
  type TournamentEliminationSection as EliminationSection,
} from '@jeiger/contracts';
