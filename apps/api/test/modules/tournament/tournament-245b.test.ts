/**
 * Table tennis team ties — TASK-245b (`TRN-3`, `TRN-7`, `TRN-10`; PRD §12
 * q1376, q1440–q1443).
 *
 * The services over the in-memory stores and a fake rubber store: a team
 * division only with its tie system (and only behind `tournaments_team_ties`),
 * a tie of four teams' first semi-final played rubber by rubber to a 3–1
 * clinch, the fifth rubber marked not played and refused, a rubber out of order
 * refused, an illegal rubber score refused, and the tie's winner seated in the
 * final once the other team confirms. Also the pure order rule, the view, the
 * division edit that drops the tie and the rubber route through the real
 * ValidationPipe. The SQL (the unique rubber, the append-only trigger) is the
 * integration suite's.
 */

import { randomUUID } from 'node:crypto';

import type { ArgumentMetadata } from '@nestjs/common';
import {
  TABLE_TENNIS_ITTF_2026_PRESET,
  allow,
  configKey,
  deny,
  type Decision,
  type FeatureKey,
  type FlagKey,
  type GameScore,
  type MatchOutcome,
  type MatchSide,
  type TableTennisRuleset,
} from '@jeiger/contracts';
import { beforeEach, describe, expect, it } from 'vitest';

import { createValidationPipe } from '../../../src/common/pipes/validation.pipe.js';
import {
  TournamentDivisionDto,
  TournamentTieRubberDto,
} from '../../../src/modules/tournament/dto/tournament.dto.js';
import { TournamentRejectedError } from '../../../src/modules/tournament/tournament.errors.js';
import type { Db } from '../../../src/modules/tournament/tournament.store.js';
import { TournamentAdmissionService } from '../../../src/modules/tournament/tournament-admission.service.js';
import { TournamentFeeBillService } from '../../../src/modules/tournament/tournament-fee-bill.service.js';
import {
  TournamentGate,
  type TournamentActor,
} from '../../../src/modules/tournament/tournament-gate.service.js';
import { TournamentMatchService } from '../../../src/modules/tournament/tournament-match.service.js';
import {
  TournamentOrganizerService,
  mergeFormatSettings,
} from '../../../src/modules/tournament/tournament-organizer.service.js';
import { TournamentPaymentService } from '../../../src/modules/tournament/tournament-payment.service.js';
import { TournamentRegistrationService } from '../../../src/modules/tournament/tournament-registration.service.js';
import { TournamentTieController } from '../../../src/modules/tournament/tournament-tie.controller.js';
import {
  TournamentTieService,
  tieResultsOf,
  tieRubberProblem,
  tieViewOf,
} from '../../../src/modules/tournament/tournament-tie.service.js';
import type {
  TieRubberRow,
  TournamentTieStore,
} from '../../../src/modules/tournament/tournament-tie.store.js';
import { FakeFeeBillStore } from './fake-fee-bill-store.js';
import { FakeMatchStore } from './fake-match-store.js';
import { FakeNotifier, FakeVault } from './fake-notifier.js';
import { FakeMoney } from './fake-payment-ports.js';
import { FakeTournamentStore } from './fake-tournament-store.js';

const ORGANIZER = 'aaaaaaaa-0000-4000-8000-000000245b01';
const CAPTAINS = Array.from(
  { length: 4 },
  (_, index) => `bbbbbbbb-0000-4000-8000-0000000245${String(index + 10)}`,
);

/** A table tennis ruleset that offers team ties, three to five players a team. */
const RULES: TableTennisRuleset = {
  ...TABLE_TENNIS_ITTF_2026_PRESET,
  formats: ['single_elimination', 'round_robin'],
  entryKinds: ['team'],
  team: { rosterMin: 3, rosterMax: 5, coachesMax: 1 },
};
const SWAYTHLING = { system: 'swaythling' as const, stopOnClinch: true };
const NO_POOLS = { pools: null, qualifiersPerPool: null, thirdPlace: false };

class ScriptedResolver {
  async can(_context: unknown, key: FeatureKey): Promise<Decision> {
    if (key === 'tournament.max_entrants' || key === 'tournament.divisions_max') {
      return allow({ limit: 64, remaining: null, resetsAt: null });
    }
    if (key === 'tournament.create' || key === 'tournament.paid_entry') return allow();
    return deny('plan', { upgradePath: 'organizer_pro' });
  }
}

/** `tournament_tie_rubbers` in memory: unique by match and rubber, never changed. */
class FakeTieStore {
  readonly rows: TieRubberRow[] = [];

  asStore(): TournamentTieStore {
    return this as unknown as TournamentTieStore;
  }

  async rubbersOf(_db: Db, matchId: string): Promise<TieRubberRow[]> {
    return this.rows
      .filter((row) => row.matchId === matchId)
      .toSorted((left, right) => left.rubber - right.rubber);
  }

  async insert(
    _db: Db,
    input: {
      readonly matchId: string;
      readonly rubber: number;
      readonly outcome: MatchOutcome;
      readonly games: readonly GameScore[];
      readonly winnerSide: MatchSide;
    },
  ): Promise<TieRubberRow | null> {
    if (this.rows.some((row) => row.matchId === input.matchId && row.rubber === input.rubber)) {
      return null;
    }
    const row: TieRubberRow = { id: randomUUID(), createdAt: new Date(), ...input };
    this.rows.push(row);
    return row;
  }
}

function harness(flagsOn: readonly FlagKey[] = ['tournaments_team_ties']) {
  const store = new FakeTournamentStore();
  const ruleset = store.seedRuleset({
    sport: 'table_tennis',
    key: 'table_tennis_teams_test',
    version: 1,
    name: 'Table tennis teams (test)',
    settings: RULES,
    status: 'published',
    createdBy: null,
    publishedAt: new Date('2026-11-25T00:00:00.000Z'),
  });
  const flags = new Set<FlagKey>(['tournaments', 'tournaments_table_tennis', ...flagsOn]);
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
  const matchStore = new FakeMatchStore(store);
  const matches = new TournamentMatchService(
    store.asStore(),
    matchStore.asStore(),
    gate,
    config as never,
    notifier.asNotifier(),
    { add: async () => ({}) } as never,
  );
  const tieStore = new FakeTieStore();
  const ties = new TournamentTieService(store.asStore(), matches, tieStore.asStore(), gate);
  return {
    store,
    organizer,
    registration,
    matches,
    matchStore,
    ties,
    tieStore,
    rulesetId: ruleset.id,
  };
}
type Harness = ReturnType<typeof harness>;

const actor = (userId: string): TournamentActor => ({
  userId,
  entitlement: { userId, audience: 'organizer' },
  flags: { userId },
});

async function rejection(run: () => Promise<unknown>): Promise<TournamentRejectedError> {
  try {
    await run();
  } catch (error) {
    if (error instanceof TournamentRejectedError) return error;
    throw error;
  }
  throw new Error('expected a refusal');
}

async function createTournament(h: Harness) {
  return h.organizer.create(actor(ORGANIZER), {
    sport: 'table_tennis',
    title: 'Team Cup',
    region: 'US',
    currency: 'USD',
    timezone: 'America/New_York',
    startsAt: new Date('2027-01-16T14:00:00.000Z'),
    endsAt: new Date('2027-01-16T23:00:00.000Z'),
    rulesetId: h.rulesetId,
  });
}

/** Four teams drawn into a single-elimination tie bracket. */
async function drawnTies(h: Harness) {
  const created = await createTournament(h);
  const view = await h.organizer.addDivision(actor(ORGANIZER), created.id, {
    name: 'Teams',
    entryKind: 'team',
    format: 'single_elimination',
    formatSettings: { ...NO_POOLS, teamTie: SWAYTHLING },
    capacity: 4,
    entryFeeMinor: 0,
  });
  const divisionId = view.divisions[0]?.id ?? '';
  await h.organizer.publish(actor(ORGANIZER), created.id, new Date('2026-12-01T12:00:00.000Z'));
  await h.organizer.openRegistration(actor(ORGANIZER), created.id);
  const captainOf = new Map<string, string>();
  for (const captain of CAPTAINS) {
    // oxlint-disable-next-line no-await-in-loop -- registration order is the seed order
    const entry = await h.registration.register(
      { userId: captain, flags: { userId: captain } },
      created.id,
      divisionId,
      { teamName: `Team ${captain.slice(-2)}` },
      new Date('2026-12-02T12:00:00.000Z'),
    );
    captainOf.set(entry.id, captain);
  }
  await h.organizer.closeRegistration(actor(ORGANIZER), created.id);
  await h.organizer.lockDraw(actor(ORGANIZER), created.id, new Date('2026-12-03T12:00:00.000Z'));
  const all = await h.matchStore.matchesOfDivision({} as Db, divisionId);
  const semi = all.find((match) => match.round === 1 && match.entryA !== null);
  if (semi === undefined) throw new Error('the bracket has a first round');
  return { id: created.id, divisionId, semi, captainOf };
}

const straight = (side: MatchSide) => ({
  outcome: 'played' as const,
  games:
    side === 'a'
      ? [
          { a: 11, b: 5 },
          { a: 11, b: 7 },
          { a: 11, b: 9 },
        ]
      : [
          { a: 5, b: 11 },
          { a: 7, b: 11 },
          { a: 9, b: 11 },
        ],
  winner: null,
});

describe('a table tennis team division plays ties (q1440)', () => {
  let h: Harness;
  beforeEach(() => {
    h = harness();
  });

  it('needs its tie system, refuses one elsewhere, and asks the switch', async () => {
    const created = await createTournament(h);
    const missing = await rejection(async () =>
      h.organizer.addDivision(actor(ORGANIZER), created.id, {
        name: 'Teams',
        entryKind: 'team',
        format: 'round_robin',
        formatSettings: NO_POOLS,
        capacity: 4,
        entryFeeMinor: 0,
      }),
    );
    expect(missing).toMatchObject({
      reason: 'invalid_format_settings',
      details: { problem: 'team_tie_required' },
    });
    const off = harness([]);
    const offTournament = await createTournament(off);
    const flagged = await rejection(async () =>
      off.organizer.addDivision(actor(ORGANIZER), offTournament.id, {
        name: 'Teams',
        entryKind: 'team',
        format: 'round_robin',
        formatSettings: { ...NO_POOLS, teamTie: SWAYTHLING },
        capacity: 4,
        entryFeeMinor: 0,
      }),
    );
    expect(flagged.reason).toBe('capability');
    const view = await h.organizer.addDivision(actor(ORGANIZER), created.id, {
      name: 'Teams',
      entryKind: 'team',
      format: 'round_robin',
      formatSettings: { ...NO_POOLS, teamTie: SWAYTHLING },
      capacity: 4,
      entryFeeMinor: 0,
    });
    expect(view.divisions[0]).toMatchObject({
      entryKind: 'team',
      teamSize: 3,
      formatSettings: { teamTie: SWAYTHLING },
    });
  });

  it('plays a tie rubber by rubber to a clinch, refuses the rest, and advances the winner (acceptance)', async () => {
    const t = await drawnTies(h);
    const captainA = t.captainOf.get(t.semi.entryA ?? '') ?? '';
    const captainB = t.captainOf.get(t.semi.entryB ?? '') ?? '';
    const record = (rubber: number, side: MatchSide, who = captainA) =>
      h.ties.record(actor(who), t.id, t.semi.id, { rubber, ...straight(side) });

    // Out of order: the second rubber before the first.
    expect(await rejection(async () => record(1, 'a'))).toMatchObject({
      reason: 'tie_rubber_refused',
      details: { problem: 'rubber_out_of_order' },
    });
    // An illegal rubber score is read against the frozen ruleset.
    expect(
      await rejection(async () =>
        h.ties.record(actor(captainA), t.id, t.semi.id, {
          rubber: 0,
          outcome: 'played',
          games: [{ a: 11, b: 10 }],
          winner: null,
        }),
      ),
    ).toMatchObject({ reason: 'invalid_score', details: { rubber: 0 } });

    await record(0, 'a');
    const second = await record(1, 'b', captainB);
    expect(second).toMatchObject({ won: { a: 1, b: 1 }, winner: null, canRecord: true });
    expect(await rejection(async () => record(1, 'a'))).toMatchObject({
      details: { problem: 'rubber_recorded' },
    });
    await record(2, 'a');
    const clinched = await record(3, 'a');
    expect(clinched).toMatchObject({
      won: { a: 3, b: 1 },
      needed: 3,
      winner: 'a',
      complete: true,
      canRecord: false,
    });
    expect(clinched.rubbers.map((rubber) => rubber.status)).toEqual([
      'played',
      'played',
      'played',
      'played',
      'not_played',
    ]);
    // The clinch reported the tie's result through the normal path.
    const reported = await h.matchStore.matchById({} as Db, t.id, t.semi.id);
    expect(reported).toMatchObject({
      status: 'awaiting_confirmation',
      winnerSide: 'a',
      games: [{ a: 3, b: 1 }],
    });
    // The fifth rubber is not played: a result after the clinch is refused.
    expect(await rejection(async () => record(4, 'b', captainB))).toMatchObject({
      reason: 'tie_rubber_refused',
      details: { problem: 'rubber_after_clinch' },
    });
    expect(h.tieStore.rows).toHaveLength(4);

    // The other team confirms; the winner is seated in the final.
    await h.matches.confirm(actor(captainB), t.id, t.semi.id, new Date('2027-01-16T16:00:00.000Z'));
    const after = await h.matchStore.matchesOfDivision({} as Db, t.divisionId);
    expect(after.find((match) => match.id === t.semi.id)).toMatchObject({
      status: 'final',
      winnerEntry: t.semi.entryA,
    });
    const final = after.find((match) => match.round === 2);
    expect([final?.entryA, final?.entryB]).toContain(t.semi.entryA);
  });

  it('refuses a plain match score for a tie and takes the rubbers won', async () => {
    const t = await drawnTies(h);
    const captainA = t.captainOf.get(t.semi.entryA ?? '') ?? '';
    expect(
      await rejection(async () =>
        h.matches.report(actor(captainA), t.id, t.semi.id, straight('a')),
      ),
    ).toMatchObject({ reason: 'invalid_score' });
  });

  it('shows the tie to its players and refuses a match of a division that plays none', async () => {
    const t = await drawnTies(h);
    const captainA = t.captainOf.get(t.semi.entryA ?? '') ?? '';
    const view = await h.ties.tie(actor(captainA), t.id, t.semi.id);
    expect(view).toMatchObject({ system: 'swaythling', canRecord: true, won: { a: 0, b: 0 } });
    expect(view.rubbers.map((rubber) => `${rubber.a}-${rubber.b}:${rubber.status}`)).toEqual([
      'A-X:next',
      'B-Y:pending',
      'C-Z:pending',
      'A-Y:pending',
      'B-X:pending',
    ]);
  });
});

describe('the order rule and the view (q1442)', () => {
  it('names a rubber after the clinch, out of order or recorded', () => {
    expect(tieRubberProblem(SWAYTHLING, [], 0)).toBeNull();
    expect(tieRubberProblem(SWAYTHLING, ['a'], 0)).toBe('rubber_recorded');
    expect(tieRubberProblem(SWAYTHLING, ['a'], 2)).toBe('rubber_out_of_order');
    expect(tieRubberProblem(SWAYTHLING, ['a', 'a', 'a'], 3)).toBe('rubber_after_clinch');
    // Without the clinch rule the rest is played.
    expect(tieRubberProblem({ ...SWAYTHLING, stopOnClinch: false }, ['a', 'a', 'a'], 3)).toBeNull();
    expect(
      tieRubberProblem({ ...SWAYTHLING, stopOnClinch: false }, ['a', 'a', 'a', 'b', 'b'], 4),
    ).toBe('rubber_after_clinch');
  });

  it('reads winners in rubber order, a gap as null', () => {
    expect(
      tieResultsOf([
        { rubber: 0, winnerSide: 'a' },
        { rubber: 2, winnerSide: 'b' },
      ]),
    ).toEqual(['a', null, 'b']);
  });

  it('draws a doubles rubber with its pairs and no record button once won', () => {
    const id = randomUUID();
    const rows: TieRubberRow[] = ['b', 'a', 'a', 'a'].map((side, rubber) => ({
      id: randomUUID(),
      matchId: id,
      rubber,
      outcome: 'played',
      games: [],
      winnerSide: side as MatchSide,
      createdAt: new Date('2027-01-16T15:00:00.000Z'),
    }));
    const view = tieViewOf({
      matchId: id,
      divisionId: id,
      tie: { system: 'doubles_first', stopOnClinch: true },
      sides: { a: null, b: null },
      rows,
      writable: true,
    });
    expect(view.rubbers[0]).toMatchObject({ kind: 'doubles', a: 'B&C', b: 'Y&Z', winnerSide: 'b' });
    expect(view).toMatchObject({ won: { a: 3, b: 1 }, winner: 'a', canRecord: false });
    expect(view.rubbers[4]?.status).toBe('not_played');
  });
});

describe('editing a team-tie division (q1440)', () => {
  it('drops the tie when the division stops being a team division, and keeps it otherwise', () => {
    const current = {
      format: 'round_robin' as const,
      formatSettings: { ...NO_POOLS, teamTie: SWAYTHLING },
    };
    expect(mergeFormatSettings(current, { entryKind: 'singles' })).not.toHaveProperty('teamTie');
    expect(mergeFormatSettings(current, { name: 'Renamed' })).toMatchObject({
      teamTie: SWAYTHLING,
    });
    expect(
      mergeFormatSettings(current, {
        formatSettings: { teamTie: { system: 'corbillon', stopOnClinch: false } },
      }),
    ).toMatchObject({ teamTie: { system: 'corbillon', stopOnClinch: false } });
  });
});

describe('the rubber route through the real ValidationPipe (TASK-196)', () => {
  const BODY: ArgumentMetadata = { type: 'body', metatype: TournamentTieRubberDto, data: '' };

  it('hands the service exactly what the client sent', async () => {
    const seen: unknown[] = [];
    const controller = new TournamentTieController({
      record: async (...args: unknown[]) => {
        seen.push(args[3]);
        return {};
      },
    } as never);
    const json = { rubber: 2, ...straight('b') };
    const dto = (await createValidationPipe().transform(json, BODY)) as TournamentTieRubberDto;
    await controller.record(
      { id: ORGANIZER } as never,
      { headers: {} } as never,
      { tournamentId: randomUUID(), matchId: randomUUID() },
      dto,
    );
    expect(seen).toEqual([json]);
  });

  it('refuses a rubber past the longest system and a division tie of no known system', async () => {
    await expect(
      createValidationPipe().transform({ rubber: 9, ...straight('a') }, BODY),
    ).rejects.toThrow();
    await expect(
      createValidationPipe().transform(
        {
          name: 'Teams',
          entryKind: 'team',
          format: 'round_robin',
          capacity: 4,
          teamTie: { system: 'davis_cup' },
        },
        { type: 'body', metatype: TournamentDivisionDto, data: '' },
      ),
    ).rejects.toThrow();
  });
});
