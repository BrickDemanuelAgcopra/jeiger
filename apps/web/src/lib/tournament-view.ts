/**
 * Tournaments on the web, as pure functions (TASK-244e · `TRN-1`, `TRN-9`; feature
 * map §14a; PDD §8.14).
 *
 * No `server-only` and no `'use client'`: the pages, the Server Actions, the
 * client controls and the unit tests all import it. It holds the routes, the
 * one wire shape `@jeiger/contracts` does not name (the organizer's manage read),
 * which controls an entry offers its viewer, and how a draw is laid out as a
 * bracket or as pools.
 */

import { z } from 'zod';
import {
  TOURNAMENT_TRANSITIONS,
  TournamentEntryViewSchema,
  TournamentStaffViewSchema,
  TournamentViewSchema,
  canTransition,
  type DrawSource,
  type TournamentEntryView,
  type TournamentMatchView,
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

/* ------------------------------------------------------------- wire shapes */

/**
 * `GET /me/tournaments/:id` — the organizer's read (`TournamentManageView` in
 * `tournament-organizer.service.ts`). The contracts package has no schema for
 * it, so it is composed here from the three strict views it is made of; a
 * field the API adds fails the parse rather than slipping through.
 */
export const TournamentManageViewSchema = z
  .object({
    tournament: TournamentViewSchema,
    entries: z.array(TournamentEntryViewSchema),
    staff: z.array(TournamentStaffViewSchema),
  })
  .strict();
export type TournamentManageView = z.infer<typeof TournamentManageViewSchema>;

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

/* -------------------------------------------------------------------- draws */

/** What fills a slot of a match that has no entry yet. */
export type SlotLabel =
  | { readonly kind: 'entry'; readonly name: string; readonly seed: number | null }
  | { readonly kind: 'seed'; readonly seed: number }
  | { readonly kind: 'winner' | 'loser'; readonly round: number; readonly match: number }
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
      return { kind: source.kind, round: source.round, match: source.slot + 1 };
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
