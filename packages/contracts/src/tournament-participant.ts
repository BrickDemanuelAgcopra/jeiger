/**
 * A player's view of a tournament (`TRN-4`, `TRN-9`; TASK-244g, PDD §8.14).
 *
 * The rules a client applies to draw a participant's controls and a locked
 * draw, kept here because the phone (TASK-244g) and the web pages (TASK-244e)
 * would otherwise each hold a copy that could decide differently — which
 * entry is "mine" in a division, whether an invitation may still be accepted,
 * who may take a waitlist offer, how a stage's matches fall into rounds and
 * pools. Each mirrors the check `TournamentRegistrationService` makes before
 * the write, so a client never offers an act the API answers with a 409 and
 * never hides one that would have worked.
 *
 * The phone runs these on Hermes, which has no ES2023 copy methods
 * (`toSorted`…), so every sort here is in place on a list built in the call
 * (q856); `test/p244g-tournaments.test.tsx` deletes them for a call to prove it.
 */

import { TOURNAMENT_MATCH_BRACKETS, type TournamentMatchBracket } from './tournament-draws.js';
import type {
  MyTournamentEntryView,
  TournamentEntryView,
  TournamentMatchView,
  TournamentStageView,
} from './tournament-records.js';
import {
  ADMISSION_TRANSITIONS,
  canTransition,
  type AdmissionState,
  type TournamentStatus,
} from './tournament-states.js';

/** The phone's and the web's path for one tournament: `jeiger://tournaments/:id`. */
export function tournamentPath(tournamentId: string): string {
  return `/tournaments/${encodeURIComponent(tournamentId)}`;
}

/**
 * TASK-244i: the page an emailed partner invitation opens —
 * `/tournaments/:id/join?t=<token>`. The token is the bearer of the invitation,
 * so it is a query parameter of a page, never part of a deep-link template.
 */
export function tournamentJoinPath(tournamentId: string, token?: string): string {
  const path = `${tournamentPath(tournamentId)}/join`;
  return token === undefined ? path : `${path}?t=${encodeURIComponent(token)}`;
}

/**
 * Whether a member is a partner invited by email and not yet claimed: the row
 * has no account until the invitee signs in and claims it (q1366).
 */
export function isEmailInvitation(member: {
  readonly userId: string | null;
  readonly role: string;
  readonly status: string;
}): boolean {
  return member.userId === null && member.role === 'partner' && member.status === 'invited';
}

/** A player may enter a division only while registration is open (the service's first check). */
export function tournamentRegistrationOpen(status: TournamentStatus): boolean {
  return status === 'registration_open';
}

/**
 * Whether places still move: a partner's acceptance and a waitlist offer need
 * it (`offersPlaces` in the API — open or closed registration, before the lock).
 */
export function tournamentOffersPlaces(status: TournamentStatus): boolean {
  return status === 'registration_open' || status === 'registration_closed';
}

/** A tournament nothing more happens in; no player control is drawn. */
const FINISHED: ReadonlySet<TournamentStatus> = new Set(['completed', 'cancelled', 'archived']);

/** Admission states that no longer stand (`isEnteredInDivision` excludes them). */
const GONE: ReadonlySet<AdmissionState> = new Set(['withdrawn', 'disqualified']);

/** What a participant can do with one entry. */
export type TournamentEntryAction =
  'accept_partner' | 'decline_partner' | 'accept_offer' | 'withdraw';

/**
 * The acts a viewer may take on an entry they are on, in the order a screen
 * draws them.
 *
 * - **Accept / decline a partner invitation**: the viewer is the entry's
 *   `partner` member, still `invited`, the entry still `pending_partner` or
 *   `waitlisted`. Accepting also needs places to move and the invitation's
 *   deadline ahead; declining is never gated (the API's own rule).
 * - **Accept a waitlist offer**: the captain alone, the entry `offered`, the
 *   offer's deadline ahead, places still moving.
 * - **Withdraw**: any `accepted` member, from any state the admission machine
 *   lets reach `withdrawn` — never on a finished tournament.
 *
 * Deadlines are settled by the API when a row is touched, so a lapsed
 * deadline here only hides a control the API would refuse anyway.
 */
export function tournamentEntryActions(
  entry: TournamentEntryView,
  viewerUserId: string,
  tournamentStatus: TournamentStatus,
  now: Date,
): readonly TournamentEntryAction[] {
  if (FINISHED.has(tournamentStatus)) return [];
  const me = entry.members.find((member) => member.userId === viewerUserId);
  if (me === undefined) return [];
  const ahead = (deadline: string | null): boolean =>
    deadline === null || Date.parse(deadline) > now.getTime();
  const actions: TournamentEntryAction[] = [];

  if (
    me.role === 'partner' &&
    me.status === 'invited' &&
    (entry.admission === 'pending_partner' || entry.admission === 'waitlisted')
  ) {
    if (tournamentOffersPlaces(tournamentStatus) && ahead(me.inviteExpiresAt)) {
      actions.push('accept_partner');
    }
    actions.push('decline_partner');
    return actions;
  }
  if (me.status !== 'accepted') return actions;
  if (
    me.role === 'captain' &&
    entry.admission === 'offered' &&
    tournamentOffersPlaces(tournamentStatus) &&
    ahead(entry.offerExpiresAt)
  ) {
    actions.push('accept_offer');
  }
  if (canTransition(ADMISSION_TRANSITIONS, entry.admission, 'withdrawn')) {
    actions.push('withdraw');
  }
  return actions;
}

/**
 * The viewer's standing entry in one division, if any — the entry that makes
 * the API answer `already_entered`: one the viewer is invited to or has
 * accepted, not withdrawn or disqualified. `undefined` means Register may be
 * offered.
 */
export function myDivisionEntry(
  mine: readonly MyTournamentEntryView[],
  divisionId: string,
  viewerUserId: string,
): MyTournamentEntryView | undefined {
  return mine.find(
    (row) =>
      row.entry.divisionId === divisionId &&
      !GONE.has(row.entry.admission) &&
      row.entry.members.some(
        (member) =>
          member.userId === viewerUserId &&
          // TASK-246 (q1383): a coach may coach several teams and still enter one.
          member.role !== 'coach' &&
          (member.status === 'invited' || member.status === 'accepted'),
      ),
  );
}

/** One round of a bracket: its matches by slot, the third-place match apart. */
export interface TournamentBracketRound {
  readonly round: number;
  readonly matches: readonly TournamentMatchView[];
}

/** A bracket stage's matches as rounds, first round first, each by slot. */
export function tournamentBracketRounds(
  stage: TournamentStageView,
): readonly TournamentBracketRound[] {
  const byRound = new Map<number, TournamentMatchView[]>();
  for (const match of stage.matches) {
    const list = byRound.get(match.round) ?? [];
    list.push(match);
    byRound.set(match.round, list);
  }
  const rounds = [...byRound.entries()];
  rounds.sort(([a], [b]) => a - b);
  for (const [, matches] of rounds) {
    // The bronze match sits after the round's own matches.
    matches.sort((a, b) => Number(a.thirdPlace) - Number(b.thirdPlace) || a.slot - b.slot);
  }
  return rounds.map(([round, matches]) => ({ round, matches }));
}

/** One bracket of a double elimination (TASK-245a, q1375): its rounds, first first. */
export interface TournamentEliminationSection {
  readonly bracket: TournamentMatchBracket;
  readonly rounds: readonly {
    readonly round: number;
    /** From the end of this bracket: 0 is its last round. */
    readonly fromEnd: number;
    readonly matches: readonly TournamentMatchView[];
  }[];
}

/**
 * A double-elimination stage as its brackets in play order — winners, losers,
 * grand final — each as rounds of matches by slot. A bracket with no match (no
 * grand final under `none`, no losers' bracket for two entrants) is left out.
 * The web and the phone draw from this, so they never group a draw differently.
 * Written without ES2023 copy methods (Hermes, q856).
 */
export function tournamentEliminationSections(
  stage: TournamentStageView,
): readonly TournamentEliminationSection[] {
  const sections: TournamentEliminationSection[] = [];
  for (const bracket of TOURNAMENT_MATCH_BRACKETS) {
    const byRound = new Map<number, TournamentMatchView[]>();
    for (const match of stage.matches) {
      if ((match.bracket ?? 'winners') !== bracket) continue;
      const list = byRound.get(match.round) ?? [];
      list.push(match);
      byRound.set(match.round, list);
    }
    const rounds = [...byRound.entries()];
    if (rounds.length === 0) continue;
    rounds.sort(([a], [b]) => a - b);
    sections.push({
      bracket,
      rounds: rounds.map(([round, matches], index) => {
        matches.sort((a, b) => a.slot - b.slot);
        return { round, fromEnd: rounds.length - 1 - index, matches };
      }),
    });
  }
  return sections;
}

/** One pool of a round-robin or pools stage: its matches, round by round. */
export interface TournamentPool {
  /** 0-based; a single round robin is pool 0. */
  readonly pool: number;
  readonly matches: readonly TournamentMatchView[];
}

/** A round-robin or pools stage's matches, grouped by pool (`null` pool → 0). */
export function tournamentPools(stage: TournamentStageView): readonly TournamentPool[] {
  const byPool = new Map<number, TournamentMatchView[]>();
  for (const match of stage.matches) {
    const pool = match.pool ?? 0;
    const list = byPool.get(pool) ?? [];
    list.push(match);
    byPool.set(pool, list);
  }
  const pools = [...byPool.entries()];
  pools.sort(([a], [b]) => a - b);
  for (const [, matches] of pools) matches.sort((a, b) => a.round - b.round || a.slot - b.slot);
  return pools.map(([pool, matches]) => ({ pool, matches }));
}

/** A pool's letter as players say it: 0 → "A". */
export function tournamentPoolLetter(pool: number): string {
  return pool < 26 ? String.fromCharCode(65 + pool) : String(pool + 1);
}
