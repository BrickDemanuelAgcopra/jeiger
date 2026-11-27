/**
 * R5 — Swiss rounds, offline score replay and season circuits — TASK-248
 * (`TRN-3`, `TRN-6`, `TRN-7`; PDD §8.14, PRD §12 q1396–q1402).
 *
 * The services over the in-memory stores (`FakeTournamentStore`,
 * `FakeMatchStore`, the small offline and circuit fakes below), a scripted
 * `can()` and flags, with real draws made by the organizer service. Swiss: a
 * division paired round by round never repeats a pairing while another exists,
 * a round waits for the one before, the bye moves on, the standings carry the
 * tie-breaks. Offline: a replay is applied, matched or kept as a conflict, a
 * second copy of an item records nothing, and the organizer dismisses or
 * applies a conflict. Circuits: a finished stop scores its players from the
 * circuit's own schedule. The SQL (and the rollback of a refused item) is the
 * integration suite's.
 */

import { randomUUID } from 'node:crypto';

import {
  PICKLEBALL_USAP_2026_PRESET,
  TOURNAMENT_CIRCUIT_POINTS_DEFAULT,
  TournamentCircuitViewSchema,
  TournamentOfflineReplayViewSchema,
  TournamentRotatingViewSchema,
  TournamentSwissViewSchema,
  allow,
  configKey,
  deny,
  pairKey,
  type Decision,
  type FeatureKey,
  type FlagKey,
  type MatchReport,
  type TournamentFormat,
  type TournamentFormatSettings,
  type TournamentMatchDetailView,
  type TournamentOfflineScoreItem,
  type TournamentOfflineScoreStatus,
} from '@jeiger/contracts';
import { beforeEach, describe, expect, it } from 'vitest';

import type { Db } from '../../../src/modules/tournament/tournament.store.js';
import { TournamentRejectedError } from '../../../src/modules/tournament/tournament.errors.js';
import { TournamentAdmissionService } from '../../../src/modules/tournament/tournament-admission.service.js';
import { TournamentCircuitService } from '../../../src/modules/tournament/tournament-circuit.service.js';
import type {
  CircuitInput,
  CircuitRow,
  CircuitStopRow,
  TournamentCircuitStore,
} from '../../../src/modules/tournament/tournament-circuit.store.js';
import { TournamentFeeBillService } from '../../../src/modules/tournament/tournament-fee-bill.service.js';
import {
  TournamentGate,
  type TournamentActor,
} from '../../../src/modules/tournament/tournament-gate.service.js';
import { TournamentMatchService } from '../../../src/modules/tournament/tournament-match.service.js';
import { matchesLockKey } from '../../../src/modules/tournament/tournament-match.store.js';
import { TournamentOfflineScoreService } from '../../../src/modules/tournament/tournament-offline.service.js';
import type {
  NewOfflineScore,
  OfflineScoreRow,
  TournamentOfflineStore,
} from '../../../src/modules/tournament/tournament-offline.store.js';
import { TournamentOrganizerService } from '../../../src/modules/tournament/tournament-organizer.service.js';
import { TournamentPaymentService } from '../../../src/modules/tournament/tournament-payment.service.js';
import { TournamentRegistrationService } from '../../../src/modules/tournament/tournament-registration.service.js';
import { TournamentRotatingService } from '../../../src/modules/tournament/tournament-rotating.service.js';
import { TournamentSwissService } from '../../../src/modules/tournament/tournament-swiss.service.js';
import { FakeFeeBillStore } from './fake-fee-bill-store.js';
import { FakeMatchStore } from './fake-match-store.js';
import { FakeNotifier, FakeVault } from './fake-notifier.js';
import { FakeMoney } from './fake-payment-ports.js';
import { FakeTournamentStore } from './fake-tournament-store.js';

const ORGANIZER = 'aaaaaaaa-0000-4000-8000-000000024801';
const OUTSIDER = 'aaaaaaaa-0000-4000-8000-000000024802';
const PLAYERS = Array.from(
  { length: 8 },
  (_, index) => `bbbbbbbb-0000-4000-8000-0000000248${String(index + 10)}`,
);
const NOW = new Date('2027-02-06T13:00:00.000Z');
const DB = { query: async () => [] } as unknown as Db;

/* ------------------------------------------------------------------ fakes */

class FakeOfflineStore {
  readonly rows: OfflineScoreRow[] = [];
  private tick = Date.parse('2027-02-06T00:00:00.000Z');

  get pool(): Db {
    return DB;
  }

  asStore(): TournamentOfflineStore {
    return this as unknown as TournamentOfflineStore;
  }

  async insertScore(_db: Db, input: NewOfflineScore): Promise<OfflineScoreRow | null> {
    if (this.rows.some((row) => row.clientId === input.clientId)) return null;
    this.tick += 1000;
    const row: OfflineScoreRow = {
      ...input,
      id: randomUUID(),
      resolvedBy: null,
      resolvedAt: null,
      createdAt: new Date(this.tick),
    };
    this.rows.push(row);
    return row;
  }

  async scoreByClientId(_db: Db, clientId: string): Promise<OfflineScoreRow | null> {
    return this.rows.find((row) => row.clientId === clientId) ?? null;
  }

  async scoreById(_db: Db, tournamentId: string, id: string): Promise<OfflineScoreRow | null> {
    return this.rows.find((row) => row.id === id && row.tournamentId === tournamentId) ?? null;
  }

  async scoresOf(
    _db: Db,
    tournamentId: string,
    status: TournamentOfflineScoreStatus | null,
  ): Promise<OfflineScoreRow[]> {
    return this.rows.filter(
      (row) => row.tournamentId === tournamentId && (status === null || row.status === status),
    );
  }

  async closeScore(
    _db: Db,
    id: string,
    status: 'resolved' | 'dismissed',
    by: string,
    at: Date,
  ): Promise<OfflineScoreRow | null> {
    const index = this.rows.findIndex((row) => row.id === id && row.status === 'conflict');
    const row = this.rows[index];
    if (row === undefined) return null;
    const closed = { ...row, status, resolvedBy: by, resolvedAt: at };
    this.rows[index] = closed;
    return closed;
  }
}

class FakeCircuitStore {
  readonly circuits = new Map<string, CircuitRow>();
  readonly stops: { id: string; circuitId: string; tournamentId: string; divisionId: string }[] =
    [];

  constructor(private readonly base: FakeTournamentStore) {}

  get pool(): Db {
    return DB;
  }

  asStore(): TournamentCircuitStore {
    return this as unknown as TournamentCircuitStore;
  }

  async transaction<T>(run: (db: Db) => Promise<T>): Promise<T> {
    return run(DB);
  }

  async insertCircuit(_db: Db, organizerUserId: string, input: CircuitInput): Promise<CircuitRow> {
    const row: CircuitRow = { ...input, id: randomUUID(), organizerUserId, createdAt: NOW };
    this.circuits.set(row.id, row);
    return row;
  }

  async updateCircuit(_db: Db, id: string, input: CircuitInput): Promise<CircuitRow | null> {
    const row = this.circuits.get(id);
    if (row === undefined) return null;
    const next = { ...row, ...input };
    this.circuits.set(id, next);
    return next;
  }

  async circuitById(_db: Db, id: string): Promise<CircuitRow | null> {
    return this.circuits.get(id) ?? null;
  }

  async stopsOf(_db: Db, circuitId: string): Promise<CircuitStopRow[]> {
    return this.stops
      .filter((stop) => stop.circuitId === circuitId)
      .flatMap((stop) => {
        const tournament = this.base.tournaments.get(stop.tournamentId);
        const division = this.base.divisions.get(stop.divisionId);
        if (tournament === undefined || division === undefined) return [];
        return [
          {
            ...stop,
            tournamentTitle: tournament.title,
            divisionName: division.name,
            format: division.format,
            startsAt: tournament.startsAt,
            tournamentStatus: tournament.status,
          },
        ];
      });
  }

  async insertStop(
    _db: Db,
    circuitId: string,
    tournamentId: string,
    divisionId: string,
  ): Promise<string | null> {
    if (this.stops.some((stop) => stop.circuitId === circuitId && stop.divisionId === divisionId)) {
      return null;
    }
    const id = randomUUID();
    this.stops.push({ id, circuitId, tournamentId, divisionId });
    return id;
  }

  async deleteStop(_db: Db, circuitId: string, stopId: string): Promise<boolean> {
    const index = this.stops.findIndex((s) => s.id === stopId && s.circuitId === circuitId);
    if (index === -1) return false;
    this.stops.splice(index, 1);
    return true;
  }
}

/* ---------------------------------------------------------------- harness */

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
  readonly matchStore: FakeMatchStore;
  readonly offlineStore: FakeOfflineStore;
  readonly circuitStore: FakeCircuitStore;
  readonly flags: Set<FlagKey>;
  readonly organizer: TournamentOrganizerService;
  readonly registration: TournamentRegistrationService;
  readonly matches: TournamentMatchService;
  readonly swiss: TournamentSwissService;
  readonly offline: TournamentOfflineScoreService;
  readonly circuits: TournamentCircuitService;
  readonly leagues: Map<string, string>;
  readonly rotating: TournamentRotatingService;
}

function harness(): Harness {
  const store = new FakeTournamentStore();
  store.seedRuleset({
    sport: 'pickleball',
    key: 'pickleball_swiss',
    version: 1,
    name: 'USA Pickleball 2026 with Swiss',
    settings: {
      ...PICKLEBALL_USAP_2026_PRESET,
      // TASK-248a: rotating partners too.
      formats: ['round_robin', 'single_elimination', 'swiss', 'rotating_partners'],
    },
    status: 'published',
    createdBy: null,
    publishedAt: new Date('2026-11-25T00:00:00.000Z'),
  });
  const flags = new Set<FlagKey>([
    'tournaments',
    'tournaments_pickleball',
    'tournaments_swiss',
    'tournaments_offline_scoring',
    'tournaments_circuits',
    'tournaments_rotating',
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
  const matchStore = new FakeMatchStore(store);
  const matches = new TournamentMatchService(
    store.asStore(),
    matchStore.asStore(),
    gate,
    config as never,
    notifier.asNotifier(),
    null,
  );
  const swiss = new TournamentSwissService(store.asStore(), matchStore.asStore(), gate);
  const offlineStore = new FakeOfflineStore();
  const offline = new TournamentOfflineScoreService(
    store.asStore(),
    matchStore.asStore(),
    offlineStore.asStore(),
    matches,
    gate,
  );
  const circuitStore = new FakeCircuitStore(store);
  // League id → its organizer, as the restaurant module's port answers it.
  const leagues = new Map<string, string>();
  const rotating = new TournamentRotatingService(store.asStore(), matchStore.asStore(), gate);
  const circuits = new TournamentCircuitService(
    circuitStore.asStore(),
    store.asStore(),
    matchStore.asStore(),
    gate,
    rotating,
    // TASK-248a: no aggregate stop is linked in this suite.
    { aggregatePlacesOf: async () => null } as never,
    {
      leagueFor: async (leagueId: string) => {
        const organizerUserId = leagues.get(leagueId);
        return organizerUserId === undefined
          ? null
          : {
              leagueId,
              seriesId: randomUUID(),
              businessId: randomUUID(),
              organizerUserId,
              status: 'active' as const,
              weeks: 8,
            };
      },
    },
  );
  return {
    store,
    matchStore,
    offlineStore,
    circuitStore,
    flags,
    organizer,
    registration,
    matches,
    swiss,
    offline,
    circuits,
    leagues,
    rotating,
  };
}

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

const NO_POOLS: TournamentFormatSettings = {
  pools: null,
  qualifiersPerPool: null,
  thirdPlace: false,
};
const SWISS = (rounds: number, byeScore: 0 | 1 = 1): TournamentFormatSettings => ({
  ...NO_POOLS,
  swiss: { rounds, byeScore, tiebreaks: ['buchholz', 'sonneborn_berger'] },
});

/** A drawn tournament with one division of `players`. */
async function drawn(
  h: Harness,
  format: TournamentFormat,
  formatSettings: TournamentFormatSettings,
  players: readonly string[],
): Promise<{ id: string; divisionId: string }> {
  const created = await h.organizer.create(actor(ORGANIZER), {
    sport: 'pickleball',
    title: 'Winter Swiss',
    region: 'US',
    currency: 'USD',
    timezone: 'America/New_York',
    startsAt: new Date('2027-02-06T14:00:00.000Z'),
    endsAt: new Date('2027-02-06T23:00:00.000Z'),
    rulesetId: [...h.store.rulesets.values()][0]?.id ?? '',
  });
  const view = await h.organizer.addDivision(actor(ORGANIZER), created.id, {
    entryKind: 'singles',
    capacity: 16,
    entryFeeMinor: 0,
    name: 'Open',
    format,
    formatSettings,
  });
  const divisionId = view.divisions[0]?.id ?? '';
  await h.organizer.publish(actor(ORGANIZER), created.id, new Date('2026-12-01T12:00:00.000Z'));
  await h.organizer.openRegistration(actor(ORGANIZER), created.id);
  for (const player of players) {
    // oxlint-disable-next-line no-await-in-loop -- registration order is the seed order
    await h.registration.register(
      { userId: player, flags: { userId: player } },
      created.id,
      divisionId,
      {},
      new Date('2026-12-02T12:00:00.000Z'),
    );
  }
  await h.organizer.closeRegistration(actor(ORGANIZER), created.id);
  await h.organizer.lockDraw(actor(ORGANIZER), created.id, new Date('2026-12-03T12:00:00.000Z'));
  return { id: created.id, divisionId };
}

function playerOf(h: Harness, entryId: string | null | undefined): string {
  const captain =
    entryId === null || entryId === undefined ? null : h.store.entries.get(entryId)?.captainUserId;
  if (captain === null || captain === undefined) throw new Error('no player on that entry');
  return captain;
}

const winBy = (side: 'a' | 'b', loser = 5): MatchReport => ({
  outcome: 'played',
  games:
    side === 'a'
      ? [
          { a: 11, b: loser },
          { a: 11, b: loser },
        ]
      : [
          { a: loser, b: 11 },
          { a: loser, b: 11 },
        ],
  winner: null,
});

/** Side A reports `report`, side B confirms it. */
async function play(h: Harness, tournamentId: string, matchId: string, report: MatchReport) {
  const match = await h.matches.matchView(actor(ORGANIZER), tournamentId, matchId, NOW);
  await h.matches.report(actor(playerOf(h, match.entryA?.id)), tournamentId, matchId, report, NOW);
  await h.matches.confirm(actor(playerOf(h, match.entryB?.id)), tournamentId, matchId, NOW);
}

/** Every open match of the tournament won by its higher draw seed. */
async function playOpen(h: Harness, tournamentId: string): Promise<void> {
  const open = (await h.matches.myMatches(actor(ORGANIZER), tournamentId, NOW)).filter(
    (match) => match.status !== 'final' && match.status !== 'void',
  );
  for (const match of open) {
    const seedOf = (id: string | undefined) => h.store.entries.get(id ?? '')?.seed ?? 99;
    const side = seedOf(match.entryA?.id) < seedOf(match.entryB?.id) ? 'a' : 'b';
    // oxlint-disable-next-line no-await-in-loop -- one match at a time, as players would
    await play(h, tournamentId, match.id, winBy(side));
  }
}

/* ------------------------------------------------- rotating partners (248a) */

const ROTATING = (rounds: number): TournamentFormatSettings => ({
  ...NO_POOLS,
  rotating: { rounds, courts: null },
});

describe('rotating-partner divisions (TRN-3, q1420)', () => {
  let h: Harness;
  beforeEach(() => {
    h = harness();
  });

  it('generates games of four round by round, lets a partner report, and ranks individuals', async () => {
    const t = await drawn(h, 'rotating_partners', ROTATING(3), PLAYERS);
    const before = TournamentRotatingViewSchema.parse(
      await h.rotating.view(t.id, t.divisionId, {}),
    );
    expect(before).toMatchObject({ rounds: 3, roundsPaired: 0, nextRoundReady: true });

    const partnered = new Set<string>();
    for (let round = 1; round <= 3; round += 1) {
      // oxlint-disable-next-line no-await-in-loop -- rounds in order
      const view = await h.rotating.generateRound(actor(ORGANIZER), t.id, t.divisionId);
      expect(view.roundsPaired).toBe(round);
      expect(view.nextRoundReady).toBe(false);
      // oxlint-disable-next-line no-await-in-loop -- rounds in order
      const refused = await rejection(async () =>
        h.rotating.generateRound(actor(ORGANIZER), t.id, t.divisionId),
      );
      expect(refused.reason).toBe('rotating_round_not_ready');
      const games = view.schedule[round - 1]?.games ?? [];
      // Eight players, no court limit: two games, nobody sitting out.
      expect(games).toHaveLength(2);
      expect(view.schedule[round - 1]?.sitOut).toEqual([]);
      for (const game of games) {
        for (const team of [game.teamA, game.teamB]) {
          const key = pairKey(team[0].entryId, team[1].entryId);
          // Eight players, three rounds: a fresh partner always exists, so none repeats.
          expect(partnered.has(key)).toBe(false);
          partnered.add(key);
        }
        // Side B's second player reports a win for side B; side A's first player confirms.
        // oxlint-disable-next-line no-await-in-loop -- one game at a time
        await h.matches.report(
          actor(playerOf(h, game.teamB[1].entryId)),
          t.id,
          game.matchId,
          winBy('b'),
          NOW,
        );
        // oxlint-disable-next-line no-await-in-loop -- one game at a time
        await h.matches.confirm(actor(playerOf(h, game.teamA[0].entryId)), t.id, game.matchId, NOW);
      }
    }
    const done = TournamentRotatingViewSchema.parse(await h.rotating.view(t.id, t.divisionId, {}));
    expect(done).toMatchObject({ complete: true, nextRoundReady: false, roundsPaired: 3 });
    expect(done.rows.map((row) => row.played)).toEqual([3, 3, 3, 3, 3, 3, 3, 3]);
    // Six games, two winners each: twelve wins between the eight.
    expect(done.rows.reduce((total, row) => total + row.won, 0)).toBe(12);
    expect(done.schedule.flatMap((round) => round.games).every((g) => g.winnerSide === 'b')).toBe(
      true,
    );
    // A partner's match view names both partners.
    const [first] = done.schedule[0]?.games ?? [];
    const seen = await h.matches.matchView(
      actor(playerOf(h, first?.teamA[1].entryId)),
      t.id,
      first?.matchId ?? '',
      NOW,
    );
    expect(seen.partners?.a.id).toBe(first?.teamA[1].entryId);
    expect(seen.viewer.side).toBe('a');
  });

  it('refuses doubles entries, and a round while its flag is off', async () => {
    const created = await h.organizer.create(actor(ORGANIZER), {
      sport: 'pickleball',
      title: 'Mixer',
      region: 'US',
      currency: 'USD',
      timezone: 'America/New_York',
      startsAt: new Date('2027-02-06T14:00:00.000Z'),
      endsAt: new Date('2027-02-06T23:00:00.000Z'),
      rulesetId: [...h.store.rulesets.values()][0]?.id ?? '',
    });
    const doubles = await rejection(async () =>
      h.organizer.addDivision(actor(ORGANIZER), created.id, {
        entryKind: 'doubles',
        capacity: 16,
        entryFeeMinor: 0,
        name: 'Pairs',
        format: 'rotating_partners',
        formatSettings: ROTATING(3),
      }),
    );
    expect(doubles.reason).toBe('ruleset_mismatch');
    expect(doubles.details).toMatchObject({ problem: 'individuals_required' });

    const t = await drawn(h, 'rotating_partners', ROTATING(2), PLAYERS.slice(0, 5));
    h.flags.delete('tournaments_rotating');
    const off = await rejection(async () =>
      h.rotating.generateRound(actor(ORGANIZER), t.id, t.divisionId),
    );
    expect(off.reason).toBe('capability');
  });

  it('places a finished rotating stop on a circuit', async () => {
    const circuit = await h.circuits.create(actor(ORGANIZER), input());
    const t = await drawn(h, 'rotating_partners', ROTATING(1), PLAYERS.slice(0, 4));
    const view = await h.rotating.generateRound(actor(ORGANIZER), t.id, t.divisionId);
    const [game] = view.schedule[0]?.games ?? [];
    await h.matches.report(
      actor(playerOf(h, game?.teamA[0].entryId)),
      t.id,
      game?.matchId ?? '',
      winBy('a'),
      NOW,
    );
    await h.matches.confirm(
      actor(playerOf(h, game?.teamB[0].entryId)),
      t.id,
      game?.matchId ?? '',
      NOW,
    );
    const table = TournamentCircuitViewSchema.parse(
      await h.circuits.addStop(actor(ORGANIZER), circuit.id, {
        tournamentId: t.id,
        divisionId: t.divisionId,
      }),
    );
    expect(table.stops.map((stop) => stop.scored)).toEqual([true]);
    // The two winners rank 1 and 2 (100, 70), the two losers 3 and 4 (50, 50).
    expect(table.table.map((row) => row.points)).toEqual([100, 70, 50, 50]);
  });
});

/* ------------------------------------------------------------------ Swiss */

describe('Swiss divisions (TRN-3, q1396)', () => {
  let h: Harness;
  beforeEach(() => {
    h = harness();
  });

  it('pairs round by round with no rematch, waits for each round, and ranks with tie-breaks', async () => {
    const t = await drawn(h, 'swiss', SWISS(3), PLAYERS.slice(0, 6));
    const before = await h.swiss.view(t.id, t.divisionId, {});
    expect(TournamentSwissViewSchema.parse(before)).toMatchObject({
      rounds: 3,
      roundsPaired: 0,
      nextRoundReady: true,
      complete: false,
    });

    const seen = new Set<string>();
    for (let round = 1; round <= 3; round += 1) {
      // oxlint-disable-next-line no-await-in-loop -- rounds in order
      const view = await h.swiss.pairRound(actor(ORGANIZER), t.id, t.divisionId);
      expect(view.roundsPaired).toBe(round);
      expect(view.nextRoundReady).toBe(false);
      // oxlint-disable-next-line no-await-in-loop -- rounds in order
      const refused = await rejection(async () =>
        h.swiss.pairRound(actor(ORGANIZER), t.id, t.divisionId),
      );
      expect(refused.reason).toBe('swiss_round_not_ready');
      // oxlint-disable-next-line no-await-in-loop -- rounds in order
      const inRound = (await h.matches.myMatches(actor(ORGANIZER), t.id, NOW)).filter(
        (match) => match.round === round,
      );
      expect(inRound).toHaveLength(3);
      for (const match of inRound) {
        const key = pairKey(match.entryA?.id ?? '', match.entryB?.id ?? '');
        expect(seen.has(key)).toBe(false);
        seen.add(key);
        expect(match.stageKind).toBe('swiss');
      }
      // oxlint-disable-next-line no-await-in-loop -- rounds in order
      await playOpen(h, t.id);
    }
    expect(h.store.locks).toContain(matchesLockKey(t.divisionId));

    const done = TournamentSwissViewSchema.parse(await h.swiss.view(t.id, t.divisionId, {}));
    expect(done).toMatchObject({ roundsPaired: 3, complete: true, nextRoundReady: false });
    expect(done.rows.map((row) => row.rank)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(done.rows.reduce((total, row) => total + row.won, 0)).toBe(9);
    // The top seed won every game it played.
    expect(done.rows[0]).toMatchObject({ score: 3, won: 3, lost: 0 });
    const stage = [...h.store.stages.values()].find((row) => row.divisionId === t.divisionId);
    expect(stage?.status).toBe('complete');
    expect(h.store.audit.filter((row) => row.action === 'swiss_round_paired')).toHaveLength(3);
    const last = await rejection(async () =>
      h.swiss.pairRound(actor(ORGANIZER), t.id, t.divisionId),
    );
    expect(last.reason).toBe('swiss_round_not_ready');
  });

  it('gives each round’s bye to a different entry and scores it as a win', async () => {
    const t = await drawn(h, 'swiss', SWISS(3, 1), PLAYERS.slice(0, 5));
    for (let round = 1; round <= 3; round += 1) {
      // oxlint-disable-next-line no-await-in-loop -- rounds in order
      await h.swiss.pairRound(actor(ORGANIZER), t.id, t.divisionId);
      // oxlint-disable-next-line no-await-in-loop -- rounds in order
      await playOpen(h, t.id);
    }
    const view = await h.swiss.view(t.id, t.divisionId, {});
    expect(view.byes).toHaveLength(3);
    expect(new Set(view.byes.map((bye) => bye.entryId)).size).toBe(3);
    const byed = view.rows.filter((row) => row.byes === 1);
    expect(byed).toHaveLength(3);
    for (const row of byed) expect(row.score).toBe(row.won + 1);
  });

  it('refuses a Swiss division while its flag is off, and pairing to anybody but staff', async () => {
    const t = await drawn(h, 'swiss', SWISS(2), PLAYERS.slice(0, 4));
    const outsider = await rejection(async () =>
      h.swiss.pairRound(actor(OUTSIDER), t.id, t.divisionId),
    );
    expect(outsider.reason).toBe('not_found');
    h.flags.delete('tournaments_swiss');
    const off = await rejection(async () => drawn(h, 'swiss', SWISS(2), PLAYERS.slice(0, 4)));
    expect(off.reason).toBe('capability');
    expect(off.details).toMatchObject({ reason: 'flag', flag: 'tournaments_swiss' });
  });

  it('refuses Swiss settings on another format and a Swiss division without them', async () => {
    const wrong = await rejection(async () =>
      drawn(h, 'round_robin', SWISS(2), PLAYERS.slice(0, 4)),
    );
    expect(wrong.details).toMatchObject({ problem: 'swiss_not_allowed' });
    const missing = await rejection(async () => drawn(h, 'swiss', NO_POOLS, PLAYERS.slice(0, 4)));
    expect(missing.details).toMatchObject({ problem: 'swiss_required' });
  });
});

/* ---------------------------------------------------------------- offline */

/** A score queued on the phone against the match as it showed it. */
const itemFor = (
  match: TournamentMatchDetailView,
  report: MatchReport,
): TournamentOfflineScoreItem => ({
  clientId: randomUUID(),
  matchId: match.id,
  seenResultId: match.latestResult?.id ?? null,
  entryA: match.entryA?.id ?? '',
  entryB: match.entryB?.id ?? '',
  report,
  recordedAt: '2027-02-06T12:30:00.000Z',
});

describe('offline score replay (TRN-6, q1402)', () => {
  let h: Harness;
  beforeEach(() => {
    h = harness();
  });

  async function firstMatch(tournamentId: string): Promise<TournamentMatchDetailView> {
    const [match] = await h.matches.myMatches(actor(ORGANIZER), tournamentId, NOW);
    if (match?.entryA === null || match?.entryB === null || match === undefined) {
      throw new Error('no match');
    }
    return match;
  }

  it('applies a queued score, and a replay of the same item records nothing twice', async () => {
    const t = await drawn(h, 'round_robin', NO_POOLS, PLAYERS.slice(0, 2));
    const match = await firstMatch(t.id);
    const player = actor(playerOf(h, match.entryA?.id));
    const item = itemFor(match, winBy('a'));
    const first = TournamentOfflineReplayViewSchema.parse(
      await h.offline.replay(player, t.id, { items: [item] }, NOW),
    );
    expect(first.results[0]).toMatchObject({ status: 'applied', conflict: null, error: null });
    expect(first.results[0]?.match?.status).toBe('awaiting_confirmation');
    const again = await h.offline.replay(player, t.id, { items: [item] }, NOW);
    expect(again.results[0]).toMatchObject({ status: 'applied' });
    expect(h.matchStore.results).toHaveLength(1);
    expect(h.offlineStore.rows).toHaveLength(1);
  });

  it('matches a result already recorded, and keeps a different one as a conflict', async () => {
    const t = await drawn(h, 'round_robin', NO_POOLS, PLAYERS.slice(0, 2));
    const match = await firstMatch(t.id);
    const sideA = actor(playerOf(h, match.entryA?.id));
    const sideB = actor(playerOf(h, match.entryB?.id));
    await h.matches.report(sideB, t.id, match.id, winBy('a', 7), NOW);
    const replay = await h.offline.replay(
      sideA,
      t.id,
      { items: [itemFor(match, winBy('a', 7)), itemFor(match, winBy('b'))] },
      NOW,
    );
    expect(replay.results.map((result) => [result.status, result.conflict])).toEqual([
      ['matched', null],
      ['conflict', 'stale_version'],
    ]);
    // Nothing was overwritten: the match still holds the other side's report.
    expect(h.matchStore.results).toHaveLength(1);

    const conflicts = await h.offline.list(actor(ORGANIZER), t.id, 'conflict');
    expect(conflicts).toHaveLength(1);
    const dismissed = await h.offline.resolve(
      actor(ORGANIZER),
      t.id,
      conflicts[0]?.id ?? '',
      { action: 'dismiss', reason: null },
      NOW,
    );
    expect(dismissed.status).toBe('dismissed');
    const twice = await rejection(async () =>
      h.offline.resolve(
        actor(ORGANIZER),
        t.id,
        conflicts[0]?.id ?? '',
        { action: 'dismiss', reason: null },
        NOW,
      ),
    );
    expect(twice.reason).toBe('offline_score_closed');
    expect(h.store.audit.filter((row) => row.action === 'offline_score_resolved')).toHaveLength(1);
  });

  it('applies a conflict on a final match as a correction, with its reason', async () => {
    const t = await drawn(h, 'round_robin', NO_POOLS, PLAYERS.slice(0, 2));
    const match = await firstMatch(t.id);
    await play(h, t.id, match.id, winBy('a'));
    const replay = await h.offline.replay(
      actor(playerOf(h, match.entryB?.id)),
      t.id,
      { items: [itemFor(match, winBy('b'))] },
      NOW,
    );
    expect(replay.results[0]).toMatchObject({ status: 'conflict', conflict: 'already_final' });
    const [conflict] = await h.offline.list(actor(ORGANIZER), t.id, 'conflict');
    const noReason = await rejection(async () =>
      h.offline.resolve(
        actor(ORGANIZER),
        t.id,
        conflict?.id ?? '',
        { action: 'apply', reason: null },
        NOW,
      ),
    );
    expect(noReason.reason).toBe('invalid_offline_score');
    const resolved = await h.offline.resolve(
      actor(ORGANIZER),
      t.id,
      conflict?.id ?? '',
      { action: 'apply', reason: 'The scoresheet shows B won.' },
      NOW,
    );
    expect(resolved.status).toBe('resolved');
    const after = await h.matches.matchView(actor(ORGANIZER), t.id, match.id, NOW);
    expect(after.winnerEntry).toBe(match.entryB?.id);
    expect(h.matchStore.results.at(-1)?.kind).toBe('corrected');
  });

  it('refuses an illegal queued score and anybody not on the match', async () => {
    const t = await drawn(h, 'round_robin', NO_POOLS, PLAYERS.slice(0, 2));
    const match = await firstMatch(t.id);
    const illegal = await h.offline.replay(
      actor(playerOf(h, match.entryA?.id)),
      t.id,
      {
        items: [itemFor(match, { outcome: 'played', games: [{ a: 11, b: 10 }], winner: null })],
      },
      NOW,
    );
    expect(illegal.results[0]).toMatchObject({
      status: 'refused',
      error: 'invalid_score',
      match: null,
    });
    const outsider = await h.offline.replay(
      actor(OUTSIDER),
      t.id,
      { items: [itemFor(match, winBy('a'))] },
      NOW,
    );
    expect(outsider.results[0]).toMatchObject({ status: 'refused', error: 'not_found' });
  });

  it('refuses the replay while its flag is off', async () => {
    const t = await drawn(h, 'round_robin', NO_POOLS, PLAYERS.slice(0, 2));
    const match = await firstMatch(t.id);
    h.flags.delete('tournaments_offline_scoring');
    const off = await rejection(async () =>
      h.offline.replay(
        actor(playerOf(h, match.entryA?.id)),
        t.id,
        { items: [itemFor(match, winBy('a'))] },
        NOW,
      ),
    );
    expect(off.reason).toBe('capability');
  });
});

/* --------------------------------------------------------------- circuits */

const input = (venueLeagueId: string | null = null) => ({
  name: 'Winter Ladder',
  description: null,
  points: TOURNAMENT_CIRCUIT_POINTS_DEFAULT,
  venueLeagueId,
});

describe('season circuits (TRN-3, q1400, q1401)', () => {
  let h: Harness;
  beforeEach(() => {
    h = harness();
  });

  it('scores a finished stop’s players from the circuit’s schedule, and waits for an unfinished one', async () => {
    const circuit = await h.circuits.create(actor(ORGANIZER), input());
    const done = await drawn(h, 'single_elimination', NO_POOLS, PLAYERS.slice(0, 4));
    await playOpen(h, done.id);
    await playOpen(h, done.id);
    const open = await drawn(h, 'round_robin', NO_POOLS, PLAYERS.slice(0, 3));
    await h.circuits.addStop(actor(ORGANIZER), circuit.id, {
      tournamentId: done.id,
      divisionId: done.divisionId,
    });
    const view = TournamentCircuitViewSchema.parse(
      await h.circuits.addStop(actor(ORGANIZER), circuit.id, {
        tournamentId: open.id,
        divisionId: open.divisionId,
      }),
    );
    expect(view.stops.map((stop) => stop.scored)).toEqual([true, false]);
    // Seed 1 beat everybody: 100; the finalist 70; the two semifinal losers share third (50).
    expect(view.table.map((row) => [row.rank, row.points])).toEqual([
      [1, 100],
      [2, 70],
      [3, 50],
      [3, 50],
    ]);
    const twice = await rejection(async () =>
      h.circuits.addStop(actor(ORGANIZER), circuit.id, {
        tournamentId: done.id,
        divisionId: done.divisionId,
      }),
    );
    expect(twice.details).toMatchObject({ problem: 'already_linked' });
    expect((await h.circuits.view(circuit.id, {})).table).toHaveLength(4);
  });

  it('links only the organizer’s own venue league and tournaments', async () => {
    const mine = randomUUID();
    const theirs = randomUUID();
    h.leagues.set(mine, ORGANIZER);
    h.leagues.set(theirs, OUTSIDER);
    const circuit = await h.circuits.create(actor(ORGANIZER), input(mine));
    expect(circuit.venueLeagueId).toBe(mine);
    const refused = await rejection(async () => h.circuits.create(actor(ORGANIZER), input(theirs)));
    expect(refused.reason).toBe('venue_league_invalid');
    const t = await drawn(h, 'round_robin', NO_POOLS, PLAYERS.slice(0, 2));
    const notOwn = await rejection(async () =>
      h.circuits.create(actor(OUTSIDER), input()).then(async (other) =>
        h.circuits.addStop(actor(OUTSIDER), other.id, {
          tournamentId: t.id,
          divisionId: t.divisionId,
        }),
      ),
    );
    expect(notOwn.details).toMatchObject({ problem: 'not_your_tournament' });
    const elsewhere = await rejection(async () =>
      h.circuits.addStop(actor(OUTSIDER), circuit.id, {
        tournamentId: t.id,
        divisionId: t.divisionId,
      }),
    );
    expect(elsewhere.reason).toBe('not_found');
  });

  it('hides circuits while their flag is off', async () => {
    const circuit = await h.circuits.create(actor(ORGANIZER), input());
    h.flags.delete('tournaments_circuits');
    expect((await rejection(async () => h.circuits.view(circuit.id, {}))).reason).toBe('not_found');
    expect(await h.circuits.mine(actor(ORGANIZER))).toEqual([]);
  });
});
