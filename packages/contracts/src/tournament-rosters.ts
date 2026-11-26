/**
 * Team rosters (`TRN-4`, `TRN-10`; TASK-246, PRD §12 q1383).
 *
 * A team entry is a captain and the players and coaches the captain (or the
 * organizer, or a director) invites by account. Each invitee accepts or
 * declines on their own entry; nobody is put on a team without saying yes. The
 * roster's bounds are ruleset numbers (`teamRulesOf`): at most `rosterMax`
 * players (the captain is one) and `coachesMax` coaches, counted over members
 * who have accepted or hold an invitation still open. A player stands on one
 * team per division; a coach may coach several (the scheduler keeps a coach
 * out of two matches at once, q1384). Roster invitations never move the
 * entry's admission: a team holds its place like a singles entry, and a roster
 * short of `rosterMin` is shown, not refused (q1383).
 *
 * The API (`TournamentRosterService`) and both clients ask these, so a screen
 * never offers an act the API refuses. Written without ES2023 copy methods
 * (Hermes, q856).
 */

import { z } from 'zod';

import { IdSchema } from './primitives.js';
import type { TournamentEntryMemberView, TournamentEntryView } from './tournament-records.js';
import type { TeamRules } from './tournament-rulesets.js';
import type { TournamentStatus } from './tournament-states.js';

/** The roles a roster invitation names (the captain registered the entry). */
export const TOURNAMENT_ROSTER_ROLES = ['player', 'coach'] as const;
export const TournamentRosterRoleSchema = z.enum(TOURNAMENT_ROSTER_ROLES);
export type TournamentRosterRole = z.infer<typeof TournamentRosterRoleSchema>;

/** `POST /tournaments/:id/entries/:entryId/roster`: who is invited, as what. */
export const TournamentRosterAddSchema = z
  .object({ userId: IdSchema, role: TournamentRosterRoleSchema })
  .strict();
export type TournamentRosterAdd = z.infer<typeof TournamentRosterAddSchema>;

/** The longest team name a team registration names. */
export const TOURNAMENT_TEAM_NAME_MAX = 80;

/**
 * Tournament statuses in which a roster may change: from publication until the
 * tournament finishes — a team often names its last players after the draw.
 */
export const TOURNAMENT_ROSTER_OPEN_STATUSES: ReadonlySet<TournamentStatus> = new Set([
  'published',
  'registration_open',
  'registration_closed',
  'draw_locked',
  'live',
]);

type RosterMember = Pick<TournamentEntryMemberView, 'role' | 'status' | 'inviteExpiresAt'>;

/** Whether a member fills a roster place now: accepted, or invited with the invitation open. */
export function holdsRosterPlace(member: RosterMember, now: Date): boolean {
  if (member.status === 'accepted') return true;
  if (member.status !== 'invited') return false;
  return member.inviteExpiresAt === null || Date.parse(member.inviteExpiresAt) > now.getTime();
}

/** Players (the captain included) and coaches filling roster places now. */
export function rosterCounts(
  members: readonly RosterMember[],
  now: Date,
): { readonly players: number; readonly coaches: number; readonly acceptedPlayers: number } {
  let players = 0;
  let coaches = 0;
  let acceptedPlayers = 0;
  for (const member of members) {
    if (!holdsRosterPlace(member, now)) continue;
    if (member.role === 'coach') {
      coaches += 1;
    } else {
      players += 1;
      if (member.status === 'accepted') acceptedPlayers += 1;
    }
  }
  return { players, coaches, acceptedPlayers };
}

export type RosterProblem = 'roster_full' | 'coaches_full';

/** Why one more member of `role` would not fit the roster, or `null` when it would. */
export function rosterProblem(
  rules: TeamRules,
  members: readonly RosterMember[],
  role: TournamentRosterRole,
  now: Date,
): RosterProblem | null {
  const counts = rosterCounts(members, now);
  if (role === 'coach') return counts.coaches >= rules.coachesMax ? 'coaches_full' : null;
  return counts.players >= rules.rosterMax ? 'roster_full' : null;
}

/** Whether a team has fewer accepted players than it needs to take the court. */
export function rosterShort(
  rules: TeamRules,
  members: readonly RosterMember[],
  now: Date,
): boolean {
  return rosterCounts(members, now).acceptedPlayers < rules.rosterMin;
}

/** What a viewer may do with a team entry's roster. */
export type TournamentRosterAction = 'manage' | 'accept_roster' | 'decline_roster' | 'leave_roster';

/**
 * The roster acts a viewer may take on a team entry they are on, as the API
 * allows them: the accepted captain manages it (invites, removes); an invited
 * player or coach accepts (the invitation still open) or declines; an accepted
 * player or coach leaves. Nothing while the tournament is not open to roster
 * changes, or once the entry stopped standing.
 */
export function tournamentRosterActions(
  entry: Pick<TournamentEntryView, 'members' | 'admission'>,
  viewerUserId: string,
  tournamentStatus: TournamentStatus,
  now: Date,
): readonly TournamentRosterAction[] {
  if (!TOURNAMENT_ROSTER_OPEN_STATUSES.has(tournamentStatus)) return [];
  if (entry.admission === 'withdrawn' || entry.admission === 'disqualified') return [];
  const me = entry.members.find((member) => member.userId === viewerUserId);
  if (me === undefined) return [];
  if (me.role === 'captain') return me.status === 'accepted' ? ['manage'] : [];
  if (me.role !== 'player' && me.role !== 'coach') return [];
  if (me.status === 'invited') {
    return holdsRosterPlace(me, now) ? ['accept_roster', 'decline_roster'] : ['decline_roster'];
  }
  return me.status === 'accepted' ? ['leave_roster'] : [];
}
