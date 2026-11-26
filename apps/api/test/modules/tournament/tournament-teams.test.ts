/**
 * Team sports — TASK-246 (`TRN-4`, `TRN-6`, `TRN-10`; PRD §12 q1381–q1385).
 *
 * The services over the in-memory stores, a scripted `can()` and flags, with a
 * volleyball ruleset whose roster and schedule numbers are small enough to hit:
 * a team division (only where the ruleset offers one), a team registration named
 * by its team, a roster the captain invites onto and its bounds, roster
 * invitations that never move admission, and the constraint scheduler — the
 * acceptance case (a team assigned to work a match is never scheduled to play at
 * that time, whichever is placed first), a coach on two teams, the per-day cap,
 * a shared floor and a coach who cannot score. The SQL is the integration suite's.
 */

import {
  PICKLEBALL_USAP_2026_PRESET,
  TournamentMatchDetailViewSchema,
  VOLLEYBALL_USAV_2026_PRESET,
  allow,
  configKey,
  deny,
  type Decision,
  type FeatureKey,
  type FlagKey,
  type VolleyballRuleset,
} from '@jeiger/contracts';
import { beforeEach, describe, expect, it } from 'vitest';

import { TournamentRejectedError } from '../../../src/modules/tournament/tournament.errors.js';
import { TournamentAdmissionService } from '../../../src/modules/tournament/tournament-admission.service.js';
import { TournamentFeeBillService } from '../../../src/modules/tournament/tournament-fee-bill.service.js';
import {
  TournamentGate,
  type TournamentActor,
} from '../../../src/modules/tournament/tournament-gate.service.js';
import { TournamentMatchService } from '../../../src/modules/tournament/tournament-match.service.js';
import { TournamentOrganizerService } from '../../../src/modules/tournament/tournament-organizer.service.js';
import { TournamentPaymentService } from '../../../src/modules/tournament/tournament-payment.service.js';
import { TournamentRegistrationService } from '../../../src/modules/tournament/tournament-registration.service.js';
import { TournamentRosterService } from '../../../src/modules/tournament/tournament-roster.service.js';
import { FakeFeeBillStore } from './fake-fee-bill-store.js';
import { FakeMatchStore } from './fake-match-store.js';
import { FakeNotifier, FakeVault } from './fake-notifier.js';
import { FakeMoney } from './fake-payment-ports.js';
import { FakeTournamentStore } from './fake-tournament-store.js';

const ORGANIZER = 'aaaaaaaa-0000-4000-8000-000000024601';
const OUTSIDER = 'aaaaaaaa-0000-4000-8000-000000024602';
const COACH = 'aaaaaaaa-0000-4000-8000-000000024603';
const CAPTAINS = Array.from(
  { length: 4 },
  (_, index) => `bbbbbbbb-0000-4000-8000-0000000246${String(index + 10)}`,
);
const [CAP_A, CAP_B, CAP_C, CAP_D] = CAPTAINS as [string, string, string, string];
const PLAYERS = Array.from(
  { length: 4 },
  (_, index) => `cccccccc-0000-4000-8000-0000000246${String(index + 20)}`,
);
const [P1, P2, P3] = PLAYERS as [string, string, string, string];
const MINUTE = 60_000;
const REGISTERED_AT = new Date('2026-12-02T12:00:00.000Z');

/** Small numbers the tests can reach: 2–3 players, one coach, two matches a day. */
const RULES: VolleyballRuleset = {
  ...VOLLEYBALL_USAV_2026_PRESET,
  rosterMin: 2,
  rosterMax: 3,
  coachesMax: 1,
  maxMatchesPerDay: 2,
  minRestMinutes: 0,
  matchMinutes: 60,
};

class ScriptedResolver {
  async can(_context: unknown, key: FeatureKey): Promise<Decision> {
    if (key === 'tournament.max_entrants' || key === 'tournament.divisions_max') {
      return allow({ limit: 64, remaining: null, resetsAt: null });
    }
    if (key === 'tournament.create' || key === 'tournament.paid_entry') return allow();
    return deny('plan', { upgradePath: 'organizer_pro' });
  }
}

interface Harness {
  readonly store: FakeTournamentStore;
  readonly organizer: TournamentOrganizerService;
  readonly registration: TournamentRegistrationService;
  readonly roster: TournamentRosterService;
  readonly matches: TournamentMatchService;
  readonly matchStore: FakeMatchStore;
  readonly volleyballRulesetId: string;
  readonly pickleballRulesetId: string;
}

function harness(): Harness {
  const store = new FakeTournamentStore();
  const published = new Date('2026-11-25T00:00:00.000Z');
  const volleyball = store.seedRuleset({
    sport: 'volleyball',
    key: 'volleyball_test',
    version: 1,
    name: 'Volleyball (test)',
    settings: RULES,
    status: 'published',
    createdBy: null,
    publishedAt: published,
  });
  const pickleball = store.seedRuleset({
    sport: 'pickleball',
    key: 'pickleball_usap_2026',
    version: 1,
    name: 'USA Pickleball 2026',
    settings: PICKLEBALL_USAP_2026_PRESET,
    status: 'published',
    createdBy: null,
    publishedAt: published,
  });
  const flags = new Set<FlagKey>([
    'tournaments',
    'tournaments_pickleball',
    'tournaments_volleyball',
  ]);
  const gate = new TournamentGate(
    new ScriptedResolver() as never,
    { isOn: async (key: FlagKey) => flags.has(key) } as never,
  );
  const config = { get: async (key: string) => configKey(key)?.default };
  const admission = new TournamentAdmissionService(store.asStore(), config as never);
  const names = { displayNamesOf: async () => new Map<string, string>() };
  const money = new FakeMoney();
  const notifier = new FakeNotifier();
  const payments = new TournamentPaymentService(
    store.asStore(),
    admission,
    gate,
    config as never,
    money.fees as never,
    money.payouts as never,
    money.billing as never,
    money.ledger as never,
    money.stripe as never,
    notifier.asNotifier(),
  );
  const organizer = new TournamentOrganizerService(
    store.asStore(),
    gate,
    admission,
    payments,
    new TournamentFeeBillService(
      new FakeFeeBillStore(store).asStore(),
      payments,
      config as never,
      { record: async () => undefined } as never,
      money.billing as never,
      money.ledger as never,
      notifier.asNotifier(),
    ),
    names,
    notifier.asNotifier(),
    { record: async () => undefined } as never,
  );
  const registration = new TournamentRegistrationService(
    store.asStore(),
    gate,
    admission,
    config as never,
    names,
    payments,
    new FakeVault(),
    notifier.asNotifier(),
  );
  const roster = new TournamentRosterService(store.asStore(), gate, config as never, names);
  const matchStore = new FakeMatchStore(store);
  const matches = new TournamentMatchService(
    store.asStore(),
    matchStore.asStore(),
    gate,
    config as never,
    notifier.asNotifier(),
    { add: async () => ({}) } as never,
  );
  return {
    store,
    organizer,
    registration,
    roster,
    matches,
    matchStore,
    volleyballRulesetId: volleyball.id,
    pickleballRulesetId: pickleball.id,
  };
}

const actor = (userId: string): TournamentActor => ({
  userId,
  entitlement: { userId, audience: 'organizer' },
  flags: { userId },
});
const entrant = (userId: string) => ({ userId, flags: { userId } });

async function rejection(run: () => Promise<unknown>): Promise<TournamentRejectedError> {
  try {
    await run();
  } catch (error) {
    if (error instanceof TournamentRejectedError) return error;
    throw error;
  }
  throw new Error('expected a refusal');
}

const NO_POOLS = { pools: null, qualifiersPerPool: null, thirdPlace: false };

/** A published volleyball tournament with one team division, registration open. */
async function openTeamTournament(h: Harness, capacity = 8) {
  const created = await h.organizer.create(actor(ORGANIZER), {
    sport: 'volleyball',
    title: 'Winter Sixes',
    region: 'US',
    currency: 'USD',
    timezone: 'America/New_York',
    startsAt: new Date('2027-01-16T14:00:00.000Z'),
    endsAt: new Date('2027-01-17T23:00:00.000Z'),
    rulesetId: h.volleyballRulesetId,
  });
  const view = await h.organizer.addDivision(actor(ORGANIZER), created.id, {
    name: 'Open',
    entryKind: 'team',
    format: 'round_robin',
    formatSettings: NO_POOLS,
    capacity,
    entryFeeMinor: 0,
  });
  const divisionId = view.divisions[0]?.id ?? '';
  await h.organizer.publish(actor(ORGANIZER), created.id, new Date('2026-12-01T12:00:00.000Z'));
  await h.organizer.openRegistration(actor(ORGANIZER), created.id);
  return { id: created.id, divisionId, division: view.divisions[0] };
}

async function registerTeam(h: Harness, t: { id: string; divisionId: string }, captain: string) {
  return h.registration.register(
    entrant(captain),
    t.id,
    t.divisionId,
    { teamName: `Team ${captain.slice(-2)}` },
    REGISTERED_AT,
  );
}

/** Four teams entered and drawn into one round robin. */
async function drawnTeams(h: Harness) {
  const t = await openTeamTournament(h);
  const entries: Record<string, string> = {};
  for (const captain of CAPTAINS) {
    // oxlint-disable-next-line no-await-in-loop -- registration order is the seed order
    entries[captain] = (await registerTeam(h, t, captain)).id;
  }
  await h.organizer.closeRegistration(actor(ORGANIZER), t.id);
  await h.organizer.lockDraw(actor(ORGANIZER), t.id, new Date('2026-12-03T12:00:00.000Z'));
  const all = await h.matches.myMatches(actor(ORGANIZER), t.id);
  const between = (x: string, y: string) => {
    const ids = new Set([entries[x], entries[y]]);
    const match = all.find(
      (each) => ids.has(each.entryA?.id ?? '') && ids.has(each.entryB?.id ?? ''),
    );
    if (match === undefined) throw new Error('the round robin has every pairing');
    return match;
  };
  return { t, entries, between };
}

const AT = (minutes: number) => new Date(Date.parse('2027-01-16T15:00:00.000Z') + minutes * MINUTE);

describe('team divisions and registration (q1383)', () => {
  let h: Harness;
  beforeEach(() => {
    h = harness();
  });

  it('offers a team division only under a team sport’s ruleset, sized by rosterMin', async () => {
    const t = await openTeamTournament(h);
    expect(t.division).toMatchObject({ entryKind: 'team', teamSize: RULES.rosterMin });

    const pickleball = await h.organizer.create(actor(ORGANIZER), {
      sport: 'pickleball',
      title: 'Not a team sport',
      region: 'US',
      currency: 'USD',
      timezone: 'America/New_York',
      startsAt: new Date('2027-01-16T14:00:00.000Z'),
      endsAt: new Date('2027-01-16T23:00:00.000Z'),
      rulesetId: h.pickleballRulesetId,
    });
    const refused = await rejection(async () =>
      h.organizer.addDivision(actor(ORGANIZER), pickleball.id, {
        name: 'Teams',
        entryKind: 'team',
        format: 'round_robin',
        formatSettings: NO_POOLS,
        capacity: 8,
        entryFeeMinor: 0,
      }),
    );
    expect(refused.reason).toBe('ruleset_mismatch');
  });

  it('names a team entry by its team, and refuses a team with no name or a partner', async () => {
    const t = await openTeamTournament(h);
    const missing = await rejection(async () =>
      h.registration.register(entrant(CAP_A), t.id, t.divisionId, {}, REGISTERED_AT),
    );
    expect(missing.reason).toBe('team_name_required');
    const partner = await rejection(async () =>
      h.registration.register(
        entrant(CAP_A),
        t.id,
        t.divisionId,
        { teamName: 'Spikers', partnerUserId: P1 },
        REGISTERED_AT,
      ),
    );
    expect(partner.reason).toBe('partner_invalid');

    const entry = await h.registration.register(
      entrant(CAP_A),
      t.id,
      t.divisionId,
      { teamName: '  Spikers  ' },
      REGISTERED_AT,
    );
    expect(entry).toMatchObject({ displayName: 'Spikers', admission: 'confirmed' });
    expect(entry.members).toEqual([expect.objectContaining({ userId: CAP_A, role: 'captain' })]);
  });
});

describe('rosters (q1383)', () => {
  let h: Harness;
  beforeEach(() => {
    h = harness();
  });

  it('lets the captain invite up to rosterMax players and coachesMax coaches', async () => {
    const t = await openTeamTournament(h);
    const team = await registerTeam(h, t, CAP_A);
    await h.roster.add(actor(CAP_A), t.id, team.id, { userId: P1, role: 'player' }, REGISTERED_AT);
    const two = await h.roster.add(
      actor(CAP_A),
      t.id,
      team.id,
      { userId: P2, role: 'player' },
      REGISTERED_AT,
    );
    expect(two.members.map((member) => [member.userId, member.role, member.status])).toEqual([
      [CAP_A, 'captain', 'accepted'],
      [P1, 'player', 'invited'],
      [P2, 'player', 'invited'],
    ]);
    // The captain is one of the three players.
    const full = await rejection(async () =>
      h.roster.add(actor(CAP_A), t.id, team.id, { userId: P3, role: 'player' }, REGISTERED_AT),
    );
    expect(full.reason).toBe('roster_full');

    await h.roster.add(
      actor(CAP_A),
      t.id,
      team.id,
      { userId: COACH, role: 'coach' },
      REGISTERED_AT,
    );
    const coaches = await rejection(async () =>
      h.roster.add(actor(CAP_A), t.id, team.id, { userId: P3, role: 'coach' }, REGISTERED_AT),
    );
    expect(coaches.reason).toBe('coaches_full');

    const twice = await rejection(async () =>
      h.roster.add(actor(CAP_A), t.id, team.id, { userId: P1, role: 'coach' }, REGISTERED_AT),
    );
    expect(twice.reason).toBe('roster_invalid');
  });

  it('lets the organizer manage a roster, and tells anybody else it does not exist', async () => {
    const t = await openTeamTournament(h);
    const team = await registerTeam(h, t, CAP_A);
    const added = await h.roster.add(
      actor(ORGANIZER),
      t.id,
      team.id,
      { userId: P1, role: 'player' },
      REGISTERED_AT,
    );
    expect(added.members.some((member) => member.userId === P1)).toBe(true);
    const stranger = await rejection(async () =>
      h.roster.add(actor(OUTSIDER), t.id, team.id, { userId: P2, role: 'player' }, REGISTERED_AT),
    );
    expect(stranger.reason).toBe('not_found');
  });

  it('keeps a player to one team per division and lets a coach coach two', async () => {
    const t = await openTeamTournament(h);
    const a = await registerTeam(h, t, CAP_A);
    const b = await registerTeam(h, t, CAP_B);
    await h.roster.add(actor(CAP_A), t.id, a.id, { userId: P1, role: 'player' }, REGISTERED_AT);
    const taken = await rejection(async () =>
      h.roster.add(actor(CAP_B), t.id, b.id, { userId: P1, role: 'player' }, REGISTERED_AT),
    );
    expect(taken.reason).toBe('already_entered');
    // A captain is a player too.
    const captain = await rejection(async () =>
      h.roster.add(actor(CAP_B), t.id, b.id, { userId: CAP_A, role: 'player' }, REGISTERED_AT),
    );
    expect(captain.reason).toBe('already_entered');

    await h.roster.add(actor(CAP_A), t.id, a.id, { userId: COACH, role: 'coach' }, REGISTERED_AT);
    await h.roster.add(actor(CAP_B), t.id, b.id, { userId: COACH, role: 'coach' }, REGISTERED_AT);
    await h.roster.answer(entrant(COACH), t.id, a.id, true, REGISTERED_AT);
    const coachB = await h.roster.answer(entrant(COACH), t.id, b.id, true, REGISTERED_AT);
    expect(coachB.members).toContainEqual(
      expect.objectContaining({ userId: COACH, role: 'coach', status: 'accepted' }),
    );
  });

  it('accepts while the invitation is open, refuses after it lapses, and lets a member leave', async () => {
    const t = await openTeamTournament(h);
    const team = await registerTeam(h, t, CAP_A);
    await h.roster.add(actor(CAP_A), t.id, team.id, { userId: P1, role: 'player' }, REGISTERED_AT);
    await h.roster.add(actor(CAP_A), t.id, team.id, { userId: P2, role: 'player' }, REGISTERED_AT);
    const accepted = await h.roster.answer(entrant(P1), t.id, team.id, true, REGISTERED_AT);
    expect(accepted.members).toContainEqual(
      expect.objectContaining({ userId: P1, status: 'accepted' }),
    );
    const later = new Date(REGISTERED_AT.getTime() + 30 * 24 * 3_600_000);
    const lapsed = await rejection(async () =>
      h.roster.answer(entrant(P2), t.id, team.id, true, later),
    );
    expect(lapsed.reason).toBe('invite_expired');
    // Declining is never refused for lateness.
    await h.roster.answer(entrant(P2), t.id, team.id, false, later);

    const left = await h.roster.remove(actor(P1), t.id, team.id, P1);
    expect(left.members.some((member) => member.userId === P1)).toBe(false);
    // The captain is the entry, never a roster member to remove.
    const captain = await rejection(async () =>
      h.roster.remove(actor(ORGANIZER), t.id, team.id, CAP_A),
    );
    expect(captain.reason).toBe('not_found');
  });

  it('never moves a team’s admission for a roster invitation, open or lapsed', async () => {
    const t = await openTeamTournament(h, 2);
    const a = await registerTeam(h, t, CAP_A);
    await registerTeam(h, t, CAP_B);
    const waiting = await registerTeam(h, t, CAP_C);
    expect(waiting.admission).toBe('waitlisted');
    await h.roster.add(
      actor(CAP_C),
      t.id,
      waiting.id,
      { userId: P1, role: 'player' },
      REGISTERED_AT,
    );

    // Long after the roster invitation lapsed, a place frees: the team is offered it anyway.
    const later = new Date(REGISTERED_AT.getTime() + 30 * 24 * 3_600_000);
    await h.registration.withdraw(entrant(CAP_A), t.id, a.id, later);
    expect(h.store.entries.get(waiting.id)?.admission).toBe('offered');
    const member = [...h.store.members.values()].find((row) => row.userId === P1);
    expect(member?.status).toBe('invited');
  });
});

describe('work teams and the constraint scheduler (q1384, q1385)', () => {
  let h: Harness;
  beforeEach(() => {
    h = harness();
  });

  /* The acceptance case: a team assigned to referee is never scheduled to play at that time. */
  it('never schedules a work team to play while it works, whichever is placed first', async () => {
    const { t, entries, between } = await drawnTeams(h);
    const ab = between(CAP_A, CAP_B);
    const cd = between(CAP_C, CAP_D);
    const work = entries[CAP_C] ?? '';

    const [assigned] = await h.matches.schedule(actor(ORGANIZER), t.id, [
      { matchId: ab.id, courtLabel: 'Court 1', scheduledAt: AT(0), workEntryId: work },
    ]);
    expect(TournamentMatchDetailViewSchema.parse(assigned).workEntry).toEqual({
      id: work,
      displayName: expect.any(String),
    });
    const refused = await rejection(async () =>
      h.matches.schedule(actor(ORGANIZER), t.id, [
        { matchId: cd.id, courtLabel: 'Court 2', scheduledAt: AT(30) },
      ]),
    );
    expect(refused.reason).toBe('schedule_conflict');
    expect(refused.details['problems']).toEqual([
      { kind: 'work_conflict', matchId: cd.id, otherMatchId: ab.id, entryId: work },
    ]);
    // Once the work is done, the team plays.
    const [placed] = await h.matches.schedule(actor(ORGANIZER), t.id, [
      { matchId: cd.id, courtLabel: 'Court 2', scheduledAt: AT(60) },
    ]);
    expect(placed).toMatchObject({ status: 'scheduled' });

    // The other way round: a team already playing at 17:00 cannot be given that hour's work.
    const bd = between(CAP_B, CAP_D);
    await h.matches.schedule(actor(ORGANIZER), t.id, [
      { matchId: bd.id, courtLabel: 'Court 1', scheduledAt: AT(120) },
    ]);
    const ac = between(CAP_A, CAP_C);
    const backwards = await rejection(async () =>
      h.matches.schedule(actor(ORGANIZER), t.id, [
        {
          matchId: ac.id,
          courtLabel: 'Court 2',
          scheduledAt: AT(120),
          workEntryId: entries[CAP_B] ?? '',
        },
      ]),
    );
    expect(backwards.details['problems']).toContainEqual(
      expect.objectContaining({ kind: 'work_conflict', entryId: entries[CAP_B] }),
    );
  });

  it('refuses a team working its own match, and a work team from outside the division', async () => {
    const { t, entries, between } = await drawnTeams(h);
    const ab = between(CAP_A, CAP_B);
    const own = await rejection(async () =>
      h.matches.schedule(actor(ORGANIZER), t.id, [
        {
          matchId: ab.id,
          courtLabel: 'Court 1',
          scheduledAt: AT(0),
          workEntryId: entries[CAP_A] ?? '',
        },
      ]),
    );
    expect(own.details['problems']).toContainEqual(
      expect.objectContaining({ kind: 'work_self', entryId: entries[CAP_A] }),
    );
    const stranger = await rejection(async () =>
      h.matches.schedule(actor(ORGANIZER), t.id, [
        {
          matchId: ab.id,
          courtLabel: 'Court 1',
          scheduledAt: AT(0),
          workEntryId: 'dddddddd-0000-4000-8000-000000024699',
        },
      ]),
    );
    expect(stranger.reason).toBe('work_team_invalid');
  });

  it('keeps a coach of two teams out of two matches at once', async () => {
    const { t, entries, between } = await drawnTeams(h);
    for (const captain of [CAP_A, CAP_C]) {
      const entryId = entries[captain] ?? '';
      // oxlint-disable-next-line no-await-in-loop -- one roster after the other
      await h.roster.add(
        actor(captain),
        t.id,
        entryId,
        { userId: COACH, role: 'coach' },
        REGISTERED_AT,
      );
      // oxlint-disable-next-line no-await-in-loop -- in order
      await h.roster.answer(entrant(COACH), t.id, entryId, true, REGISTERED_AT);
    }
    const ab = between(CAP_A, CAP_B);
    const cd = between(CAP_C, CAP_D);
    await h.matches.schedule(actor(ORGANIZER), t.id, [
      { matchId: ab.id, courtLabel: 'Court 1', scheduledAt: AT(0) },
    ]);
    const refused = await rejection(async () =>
      h.matches.schedule(actor(ORGANIZER), t.id, [
        { matchId: cd.id, courtLabel: 'Court 2', scheduledAt: AT(0) },
      ]),
    );
    expect(refused.details['problems']).toEqual([
      { kind: 'coach_overlap', matchId: cd.id, otherMatchId: ab.id, userId: COACH },
    ]);
    // A coach is on no side: they cannot report their team's score.
    const report = await rejection(async () =>
      h.matches.report(actor(COACH), t.id, ab.id, { outcome: 'walkover', games: [], winner: 'a' }),
    );
    expect(report.reason).toBe('not_found');
  });

  it('refuses a team’s matches past the ruleset’s per-day cap, in the tournament’s day', async () => {
    const { t, between } = await drawnTeams(h);
    await h.matches.schedule(actor(ORGANIZER), t.id, [
      { matchId: between(CAP_A, CAP_B).id, courtLabel: 'Court 1', scheduledAt: AT(0) },
      { matchId: between(CAP_A, CAP_C).id, courtLabel: 'Court 1', scheduledAt: AT(120) },
    ]);
    const ad = between(CAP_A, CAP_D);
    const third = await rejection(async () =>
      h.matches.schedule(actor(ORGANIZER), t.id, [
        { matchId: ad.id, courtLabel: 'Court 1', scheduledAt: AT(240) },
      ]),
    );
    expect(third.details['problems']).toContainEqual(
      expect.objectContaining({ kind: 'daily_cap', matchId: ad.id }),
    );
    // 03:00 UTC the next morning is still the 16th in New York: refused too.
    const lateNight = await rejection(async () =>
      h.matches.schedule(actor(ORGANIZER), t.id, [
        {
          matchId: ad.id,
          courtLabel: 'Court 1',
          scheduledAt: new Date('2027-01-17T03:00:00.000Z'),
        },
      ]),
    );
    expect(lateNight.details['problems']).toContainEqual(
      expect.objectContaining({ kind: 'daily_cap' }),
    );
    const [nextDay] = await h.matches.schedule(actor(ORGANIZER), t.id, [
      { matchId: ad.id, courtLabel: 'Court 1', scheduledAt: new Date('2027-01-17T15:00:00.000Z') },
    ]);
    expect(nextDay).toMatchObject({ status: 'scheduled' });
  });

  it('never uses two courts of one shared floor at once', async () => {
    const { t, between } = await drawnTeams(h);
    const groups = await h.matches.setCourtGroups(actor(ORGANIZER), t.id, [['Court 1', 'Court 2']]);
    expect(groups.courtGroups).toEqual([['Court 1', 'Court 2']]);
    await h.matches.schedule(actor(ORGANIZER), t.id, [
      { matchId: between(CAP_A, CAP_B).id, courtLabel: 'Court 1', scheduledAt: AT(0) },
    ]);
    const cd = between(CAP_C, CAP_D);
    const refused = await rejection(async () =>
      h.matches.schedule(actor(ORGANIZER), t.id, [
        { matchId: cd.id, courtLabel: 'court 2', scheduledAt: AT(30) },
      ]),
    );
    expect(refused.details['problems']).toEqual([
      expect.objectContaining({ kind: 'floor_overlap', matchId: cd.id }),
    ]);
    const [elsewhere] = await h.matches.schedule(actor(ORGANIZER), t.id, [
      { matchId: cd.id, courtLabel: 'Court 3', scheduledAt: AT(30) },
    ]);
    expect(elsewhere).toMatchObject({ status: 'scheduled' });
    const stranger = await rejection(async () =>
      h.matches.setCourtGroups(actor(OUTSIDER), t.id, []),
    );
    expect(stranger.reason).toBe('not_found');
  });
});
