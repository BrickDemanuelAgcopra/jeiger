/**
 * Holding a round's tee times on the course's tee sheet (`TRN-6`, `RST-7`;
 * TASK-247b, PRD §12 q1389, q1407, q1412, q1413).
 *
 * TASK-247 kept the start list pure (`golfStartList`): the cards say who tees off
 * when, and the organizer booked the course directly. Now the organizer (or a
 * director) may ask the course to keep the round's window through the
 * restaurant module's narrow port (`VENUE_TOURNAMENT_HOLDS`, injected
 * `@Optional()` — absent, the act is refused, never guessed): a venue booking
 * whose subject is the tournament, which the course accepts or declines on its
 * own console; once accepted the window is closed on its tee sheet.
 *
 * The window is read from the round's start list — the first tee time to the
 * last group's plus the interval between groups, or for a shotgun the start
 * and the round's `matchMinutes` (the ruleset's estimate of a round).
 * TASK-247c (q1416): a bowling round asks a centre for the lanes its start list
 * names — lane `n` is the centre's `n`-th lane — from the first squad's start to
 * the last squad's end. Behind `tournament_venue_holds`, asked at the act that
 * begins a request (asking), never at a withdrawal.
 */

import { Inject, Injectable, Optional } from '@nestjs/common';
import {
  TournamentRulesetSettingsSchema,
  bowlingRoundLanes,
  teamRulesOf,
  type TournamentVenueHoldInput,
  type TournamentVenueHoldView,
} from '@jeiger/contracts';

import {
  VENUE_TOURNAMENT_HOLDS,
  type VenueTournamentHoldFact,
  type VenueTournamentHoldsPort,
} from '../restaurant/venue-tournament-holds.port.js';
import { TournamentRejectedError } from './tournament.errors.js';
import { TournamentStore, type Db, type TournamentRow } from './tournament.store.js';
import { TournamentGate, type TournamentActor } from './tournament-gate.service.js';
import { TournamentScorecardStore } from './tournament-scorecard.store.js';

const MS_PER_MINUTE = 60_000;
const RUNNING: ReadonlySet<string> = new Set(['draw_locked', 'live']);

const notFound = (): TournamentRejectedError =>
  new TournamentRejectedError('not_found', 'No such tournament or division.');

const invalid = (problem: string): TournamentRejectedError =>
  new TournamentRejectedError('venue_hold_invalid', 'The course cannot be asked for this round.', {
    problem,
  });

/** The `holdKey` the tournament names a division's round by (opaque to the restaurant module). */
export function venueHoldKey(divisionId: string, round: number): string {
  return `${divisionId}:${String(round)}`;
}

/** The round a `holdKey` names, or `null` for a key this module did not write. */
export function roundOfHoldKey(key: string): number | null {
  const round = Number(key.slice(key.lastIndexOf(':') + 1));
  return Number.isInteger(round) && round >= 1 ? round : null;
}

/**
 * The window a round's start list asks the sheet for (q1412): tee times from the
 * first to the last plus the gap between groups — the shorter of the smallest
 * gap between two distinct starts and `intervalMinutes` (a golf tee interval, a
 * bowling series), so a long break between squads never stretches the last
 * one's hold; a shotgun from its start for `roundMinutes`.
 */
export function startListWindow(
  starts: readonly Date[],
  shotgun: boolean,
  intervalMinutes: number,
  roundMinutes: number,
): { readonly startsAt: Date; readonly endsAt: Date } | null {
  if (starts.length === 0) return null;
  const times = [...new Set(starts.map((at) => at.getTime()))].toSorted((x, y) => x - y);
  const first = times[0] ?? 0;
  const last = times.at(-1) ?? first;
  if (shotgun) {
    return { startsAt: new Date(first), endsAt: new Date(first + roundMinutes * MS_PER_MINUTE) };
  }
  let gap = intervalMinutes * MS_PER_MINUTE;
  for (let index = 1; index < times.length; index += 1) {
    gap = Math.min(gap, (times[index] ?? 0) - (times[index - 1] ?? 0));
  }
  return { startsAt: new Date(first), endsAt: new Date(last + gap) };
}

/**
 * Whether a round's start list is a shotgun (`golfStartList`): every group off
 * at one instant, and some group on a hole other than the 1st or 10th tee. A
 * shotgun of one or two groups on those holes reads as tee times — the same
 * window either way.
 */
export function isShotgun(
  cards: readonly { readonly startsAt: Date | null; readonly startHole: number | null }[],
): boolean {
  const times = new Set(cards.map((card) => card.startsAt?.getTime() ?? null));
  return (
    times.size === 1 &&
    cards.some((card) => card.startHole !== null && card.startHole !== 1 && card.startHole !== 10)
  );
}

export function venueHoldView(hold: VenueTournamentHoldFact): TournamentVenueHoldView {
  return {
    bookingId: hold.bookingId,
    businessId: hold.businessId,
    venueTypeId: hold.venueTypeId,
    round: roundOfHoldKey(hold.holdKey) ?? 1,
    start: hold.start,
    startsAt: hold.startsAt.toISOString(),
    endsAt: hold.endsAt.toISOString(),
    players: hold.players,
    status: hold.status,
    held: hold.held,
    decidedAt: hold.decidedAt?.toISOString() ?? null,
    notes: hold.notes,
    // TASK-247c (q1416): omitted for a tee sheet's hold, so an older app still parses it.
    ...(hold.lanes === undefined ? {} : { lanes: [...hold.lanes] }),
  };
}

@Injectable()
export class TournamentVenueHoldService {
  constructor(
    private readonly store: TournamentStore,
    private readonly cards: TournamentScorecardStore,
    private readonly gate: TournamentGate,
    @Optional()
    @Inject(VENUE_TOURNAMENT_HOLDS)
    private readonly holds: VenueTournamentHoldsPort | null = null,
  ) {}

  /** Asks the course to keep a round's window (organizer or director, while running). */
  async request(
    actor: TournamentActor,
    tournamentId: string,
    divisionId: string,
    round: number,
    input: TournamentVenueHoldInput,
  ): Promise<TournamentVenueHoldView> {
    const db = this.store.pool;
    const tournament = await this.store.tournamentById(db, tournamentId);
    if (tournament === null) throw notFound();
    await this.assertDirector(db, actor, tournament);
    await this.gate.assertFeatureOn(actor, 'tournament_venue_holds');
    const port = this.holds;
    if (port === null) throw invalid('unavailable');
    if (!RUNNING.has(tournament.status)) {
      throw new TournamentRejectedError('transition', 'The tournament is not being played.', {
        status: tournament.status,
      });
    }
    const division = await this.store.divisionById(db, tournamentId, divisionId);
    if (division === null || division.status === 'cancelled') throw notFound();
    const rules = TournamentRulesetSettingsSchema.parse(tournament.rulesetSnapshot);
    if ((rules.sport !== 'golf' && rules.sport !== 'bowling') || division.format !== 'aggregate') {
      throw invalid('not_a_tee_sheet_round');
    }
    if (!Number.isInteger(round) || round < 1 || round > rules.rounds) throw notFound();
    const cards = (await this.cards.cardsOf(db, division.id)).filter(
      (card) => card.round === round && card.startsAt !== null,
    );
    const starts = cards.flatMap((card) => (card.startsAt === null ? [] : [card.startsAt]));
    // TASK-247c (q1416): a bowling round holds the lanes its start list names, by the
    // centre's numbers, from the first squad to the last squad's end: its start plus
    // the shorter of the gap between squads and a series (the ruleset's `matchMinutes`).
    const lanes = rules.sport === 'bowling' ? bowlingRoundLanes(cards) : null;
    const shotgun = rules.sport === 'golf' && isShotgun(cards);
    const window = startListWindow(
      starts,
      shotgun,
      rules.sport === 'golf' ? rules.teeIntervalMinutes : rules.matchMinutes,
      rules.matchMinutes,
    );
    if (window === null || (rules.sport === 'bowling' && lanes === null)) {
      throw invalid('no_start_list');
    }
    const perCard =
      division.entryKind === 'team' ? (teamRulesOf(rules)?.rosterMin ?? division.teamSize) : 1;
    const answer = await port.request({
      tournamentId,
      holdKey: venueHoldKey(division.id, round),
      label: `${tournament.title} — ${division.name}, round ${String(round)}`.slice(0, 240),
      businessId: input.businessId,
      venueTypeId: input.venueTypeId,
      start: lanes !== null ? 'lanes' : shotgun ? 'shotgun' : 'tee_times',
      startsAt: window.startsAt,
      endsAt: window.endsAt,
      players: Math.max(1, cards.length * perCard),
      actorUserId: actor.userId,
      ...(lanes === null ? {} : { lanes }),
    });
    if (!answer.ok) {
      if (answer.refusal === 'already_held') {
        throw new TournamentRejectedError(
          'venue_hold_exists',
          'This round already has a request the course has not refused.',
          { round },
        );
      }
      throw invalid(answer.refusal);
    }
    await this.store.insertAudit(db, {
      tournamentId,
      actorUserId: actor.userId,
      action: 'venue_hold_requested',
      detail: { divisionId, round, bookingId: answer.hold.bookingId, businessId: input.businessId },
    });
    return venueHoldView(answer.hold);
  }

  /** Every request the tournament made (organizer or director). */
  async list(actor: TournamentActor, tournamentId: string): Promise<TournamentVenueHoldView[]> {
    const db = this.store.pool;
    const tournament = await this.store.tournamentById(db, tournamentId);
    if (tournament === null) throw notFound();
    await this.assertDirector(db, actor, tournament, false);
    if (this.holds === null) return [];
    return (await this.holds.holdsFor(tournamentId)).map(venueHoldView);
  }

  /** Withdraws a request, or an accepted hold (the course's sheet reopens). */
  async withdraw(
    actor: TournamentActor,
    tournamentId: string,
    bookingId: string,
  ): Promise<TournamentVenueHoldView> {
    const db = this.store.pool;
    const tournament = await this.store.tournamentById(db, tournamentId);
    if (tournament === null) throw notFound();
    await this.assertDirector(db, actor, tournament);
    const port = this.holds;
    if (port === null) throw invalid('unavailable');
    const answer = await port.withdraw(tournamentId, bookingId, actor.userId);
    if (!answer.ok) {
      if (answer.refusal === 'not_found') throw notFound();
      throw new TournamentRejectedError('transition', 'This request can no longer be withdrawn.');
    }
    await this.store.insertAudit(db, {
      tournamentId,
      actorUserId: actor.userId,
      action: 'venue_hold_withdrawn',
      detail: { bookingId },
    });
    return venueHoldView(answer.hold);
  }

  /** The organizer (a write asks the run gate) or a director with the sport on; 404 otherwise. */
  private async assertDirector(
    db: Db,
    actor: TournamentActor,
    tournament: TournamentRow,
    write = true,
  ): Promise<void> {
    if (tournament.organizerUserId === actor.userId) {
      if (write) {
        await this.gate.assertMayRun(actor, tournament);
        return;
      }
      if (await this.gate.sportIsOn(tournament.sport, actor.flags)) return;
      throw notFound();
    }
    const row = (await this.store.staffOf(db, tournament.id)).find(
      (staff) => staff.userId === actor.userId,
    );
    if (row?.role !== 'director' || !(await this.gate.sportIsOn(tournament.sport, actor.flags))) {
      throw notFound();
    }
  }
}
