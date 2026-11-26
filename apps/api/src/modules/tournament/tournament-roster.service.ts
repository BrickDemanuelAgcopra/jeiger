/**
 * A team entry's roster (`TRN-4`, `TRN-10`; TASK-246, PDD §8.14, PRD §12 q1383).
 *
 * A team registers like a singles entry — its captain, its name, its place —
 * and then names its players and coaches by account. The captain, the
 * organizer or a director invites (`add`); the invitee accepts or declines
 * (`answer`); a member leaves, or the captain, organizer or a director takes
 * them off (`remove`). Every change runs under the division's advisory lock
 * (`divisionLockKey`), because "a player stands on one team per division" and
 * the roster's ceiling are both counts across rows.
 *
 * The bounds are the frozen ruleset's (`teamRulesOf(ruleset_snapshot)`):
 * `rosterMax` players (the captain is one) and `coachesMax` coaches, counted
 * over members who accepted or hold an invitation still open
 * (`rosterProblem`). `rosterMin` is shown to the team, never refused — a team
 * short of players forfeits at the match. An invitation lasts
 * `tournament.partner_accept_hours`, like every invitation to an entry, and
 * **never moves the entry's admission** (`settleDivision` ignores roster
 * roles). A coach may coach several teams of a division; a player may not play
 * on two.
 *
 * Gating mirrors registration: inviting and accepting begin something, so the
 * tournaments flags are asked in the actor's own context (the organizer also
 * passes `assertMayRun`, the completion grant); declining and leaving are never
 * gated. Anybody else gets the 404 a missing entry gets.
 */

import { Inject, Injectable } from '@nestjs/common';
import {
  TOURNAMENT_ROSTER_OPEN_STATUSES,
  TournamentRulesetSettingsSchema,
  rosterProblem,
  teamRulesOf,
  type TeamRules,
  type TournamentEntryView,
  type TournamentRosterRole,
} from '@jeiger/contracts';

import { ConfigStore } from '../config/config-store.service.js';
import { PROFILE_NAMES, type ProfileNameLookup } from '../profile/directory/profile-names.port.js';
import { TournamentRejectedError } from './tournament.errors.js';
import {
  TournamentStore,
  divisionLockKey,
  type Db,
  type DivisionRow,
  type EntryRow,
  type MemberRow,
  type TournamentRow,
} from './tournament.store.js';
import { TournamentGate, type TournamentActor } from './tournament-gate.service.js';
import type { TournamentEntrant } from './tournament-registration.service.js';
import { entryView } from './tournament-views.js';

const FALLBACK_NAME = 'Player';
const HOUR_MS = 3_600_000;

/** A roster member as the contracts' counting rules read it. */
function rosterMemberOf(member: MemberRow): {
  readonly role: MemberRow['role'];
  readonly status: MemberRow['status'];
  readonly inviteExpiresAt: string | null;
} {
  return {
    role: member.role,
    status: member.status,
    inviteExpiresAt: member.inviteExpiresAt?.toISOString() ?? null,
  };
}

const notFound = (): TournamentRejectedError =>
  new TournamentRejectedError('not_found', 'No such tournament or entry.');

interface Located {
  readonly tournament: TournamentRow;
  readonly division: DivisionRow;
  readonly entry: EntryRow;
  readonly rules: TeamRules;
}

@Injectable()
export class TournamentRosterService {
  constructor(
    private readonly store: TournamentStore,
    private readonly gate: TournamentGate,
    private readonly config: ConfigStore,
    @Inject(PROFILE_NAMES) private readonly names: ProfileNameLookup,
  ) {}

  /** The captain, the organizer or a director invites a player or a coach by account. */
  async add(
    actor: TournamentActor,
    tournamentId: string,
    entryId: string,
    input: { readonly userId: string; readonly role: TournamentRosterRole },
    now = new Date(),
  ): Promise<TournamentEntryView> {
    const hours = await this.config.get('tournament.partner_accept_hours');
    return this.store.transaction(async (db) => {
      const located = await this.locate(db, tournamentId, entryId);
      const { tournament, division, entry, rules } = located;
      await this.assertManager(db, actor, located);
      assertOpen(tournament, entry);
      await this.store.advisoryLock(db, divisionLockKey(division.id));
      const members = await this.store.membersOf(db, [entry.id]);
      if (members.some((member) => member.userId === input.userId)) {
        throw new TournamentRejectedError('roster_invalid', 'That account is already on the team.');
      }
      if (
        input.role === 'player' &&
        (await this.store.isEnteredInDivision(db, division.id, input.userId))
      ) {
        throw new TournamentRejectedError(
          'already_entered',
          'That player is already on a team in this division.',
        );
      }
      const problem = rosterProblem(rules, members.map(rosterMemberOf), input.role, now);
      if (problem !== null) {
        throw new TournamentRejectedError(
          problem,
          problem === 'roster_full' ? 'The roster is full.' : 'The team has all its coaches.',
          { rosterMax: rules.rosterMax, coachesMax: rules.coachesMax },
        );
      }
      const name = (await this.names.displayNamesOf([input.userId])).get(input.userId);
      await this.store.insertMember(db, {
        entryId: entry.id,
        userId: input.userId,
        displayName: (name ?? FALLBACK_NAME).slice(0, 80),
        role: input.role,
        status: 'invited',
        inviteExpiresAt: new Date(now.getTime() + hours * HOUR_MS),
      });
      return this.viewOf(db, tournamentId, entry);
    });
  }

  /**
   * A member leaves (never gated), or the captain, the organizer or a director
   * takes a player or coach off while the roster is open. The captain is the
   * entry itself and is never removed: withdrawing the entry is the captain's way out.
   */
  async remove(
    actor: TournamentActor,
    tournamentId: string,
    entryId: string,
    userId: string,
  ): Promise<TournamentEntryView> {
    return this.store.transaction(async (db) => {
      const located = await this.locate(db, tournamentId, entryId);
      const { tournament, division, entry } = located;
      const leaving = userId === actor.userId;
      if (!leaving) {
        await this.assertManager(db, actor, located);
        assertOpen(tournament, entry);
      }
      await this.store.advisoryLock(db, divisionLockKey(division.id));
      if (!(await this.store.deleteRosterMember(db, entry.id, userId))) throw notFound();
      return this.viewOf(db, tournamentId, entry);
    });
  }

  /** The invited player or coach accepts (while the invitation is open) or declines. */
  async answer(
    entrant: TournamentEntrant,
    tournamentId: string,
    entryId: string,
    accept: boolean,
    now = new Date(),
  ): Promise<TournamentEntryView> {
    return this.store.transaction(async (db) => {
      const { tournament, division, entry } = await this.locate(db, tournamentId, entryId);
      if (accept && !(await this.gate.sportIsOn(tournament.sport, entrant.flags))) {
        throw notFound();
      }
      await this.store.advisoryLock(db, divisionLockKey(division.id));
      const members = await this.store.membersOf(db, [entry.id]);
      const invitation = members.find(
        (member) =>
          member.userId === entrant.userId && (member.role === 'player' || member.role === 'coach'),
      );
      if (invitation === undefined) throw notFound();
      if (invitation.status !== 'invited') {
        throw new TournamentRejectedError('transition', 'This invitation was already answered.');
      }
      if (!accept) {
        await this.store.answerMember(db, invitation.id, 'declined', now);
        return this.viewOf(db, tournamentId, entry);
      }
      if (
        invitation.inviteExpiresAt !== null &&
        invitation.inviteExpiresAt.getTime() <= now.getTime()
      ) {
        throw new TournamentRejectedError('invite_expired', 'This invitation has lapsed.');
      }
      assertOpen(tournament, entry);
      if (
        invitation.role === 'player' &&
        (await this.playsElsewhere(db, division.id, entrant.userId, entry.id))
      ) {
        throw new TournamentRejectedError('already_entered', 'You are already in this division.');
      }
      await this.store.answerMember(db, invitation.id, 'accepted', now);
      return this.viewOf(db, tournamentId, entry);
    });
  }

  /* ------------------------------------------------------------- helpers */

  /** A published tournament's team entry and the roster bounds its frozen rules set. */
  private async locate(db: Db, tournamentId: string, entryId: string): Promise<Located> {
    const tournament = await this.store.tournamentById(db, tournamentId, { forShare: true });
    if (tournament === null || tournament.status === 'draft') throw notFound();
    const entry = await this.store.entryInTournament(db, tournamentId, entryId);
    if (entry === null) throw notFound();
    const division = await this.store.divisionById(db, tournamentId, entry.divisionId);
    if (division === null) throw notFound();
    const parsed = TournamentRulesetSettingsSchema.safeParse(tournament.rulesetSnapshot);
    const rules = parsed.success ? teamRulesOf(parsed.data) : null;
    if (division.entryKind !== 'team' || rules === null) {
      throw new TournamentRejectedError('roster_invalid', 'Only a team entry has a roster.');
    }
    return { tournament, division, entry, rules };
  }

  /**
   * The entry's accepted captain (the tournaments flags on for them), the
   * organizer (`assertMayRun`: the completion grant covers a lapsed plan) or a
   * director (the flags on); anybody else is told the entry does not exist.
   */
  private async assertManager(db: Db, actor: TournamentActor, located: Located): Promise<void> {
    const { tournament, entry } = located;
    if (tournament.organizerUserId === actor.userId) {
      await this.gate.assertMayRun(actor, tournament);
      return;
    }
    const members = await this.store.membersOf(db, [entry.id]);
    const captain = members.some(
      (member) =>
        member.role === 'captain' && member.status === 'accepted' && member.userId === actor.userId,
    );
    const director =
      !captain &&
      (await this.store.staffOf(db, tournament.id)).some(
        (staff) => staff.userId === actor.userId && staff.role === 'director',
      );
    if (!captain && !director) throw notFound();
    if (!(await this.gate.sportIsOn(tournament.sport, actor.flags))) throw notFound();
  }

  /** Whether the person has accepted a place as a player on another live team of the division. */
  private async playsElsewhere(
    db: Db,
    divisionId: string,
    userId: string,
    exceptEntryId: string,
  ): Promise<boolean> {
    const entries = (await this.store.entriesOfDivision(db, divisionId)).filter(
      (entry) =>
        entry.id !== exceptEntryId &&
        entry.admission !== 'withdrawn' &&
        entry.admission !== 'disqualified',
    );
    const members = await this.store.membersOf(
      db,
      entries.map((entry) => entry.id),
    );
    return members.some(
      (member) =>
        member.userId === userId && member.status === 'accepted' && member.role !== 'coach',
    );
  }

  private async viewOf(
    db: Db,
    tournamentId: string,
    entry: EntryRow,
  ): Promise<TournamentEntryView> {
    const members = await this.store.membersOf(db, [entry.id]);
    const payments = await this.store.paymentsOf(db, [entry.id]);
    return entryView(entry, members, tournamentId, payments);
  }
}

/** A roster changes from publication until the tournament finishes, on an entry that stands. */
function assertOpen(tournament: TournamentRow, entry: EntryRow): void {
  if (
    !TOURNAMENT_ROSTER_OPEN_STATUSES.has(tournament.status) ||
    entry.admission === 'withdrawn' ||
    entry.admission === 'disqualified'
  ) {
    throw new TournamentRejectedError('transition', 'This roster cannot change now.', {
      status: tournament.status,
      admission: entry.admission,
    });
  }
}
