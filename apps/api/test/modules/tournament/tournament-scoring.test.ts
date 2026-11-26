/**
 * Scoring, confirmation, disputes, standings and courts — TASK-244d (`TRN-6`,
 * `TRN-7`, `TRN-8`; PDD §8.14 "Scoring", PRD §12 q1370).
 *
 * The services over the in-memory stores (`FakeTournamentStore`,
 * `FakeMatchStore`), a scripted `can()` and flags, with real draws made by the
 * organizer service. The three acceptance cases: a pool correction after a
 * semifinal started stops advancement and asks for a ruling; a three-way tie
 * ranks per the configured order; a player in two divisions cannot be
 * double-booked. Around them: a score the snapshot refuses, who may report,
 * confirm and dispute, a dispute holding the next round, auto-confirmation,
 * advancement, re-seating, rest and court clashes. The SQL is the
 * integration suite's.
 */

import {
  PICKLEBALL_USAP_2026_PRESET,
  TournamentMatchDetailViewSchema,
  TournamentStandingsViewSchema,
  allow,
  configKey,
  deny,
  rankPool,
  type Decision,
  type FeatureKey,
  type FlagKey,
  type MatchReport,
  type TournamentFormat,
  type TournamentFormatSettings,
  type TournamentMatchDetailView,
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
import { matchesLockKey } from '../../../src/modules/tournament/tournament-match.store.js';
import { TournamentOrganizerService } from '../../../src/modules/tournament/tournament-organizer.service.js';
import { TournamentPaymentService } from '../../../src/modules/tournament/tournament-payment.service.js';
import { TournamentRegistrationService } from '../../../src/modules/tournament/tournament-registration.service.js';
import { FakeFeeBillStore } from './fake-fee-bill-store.js';
import { FakeMatchStore } from './fake-match-store.js';
import { FakeNotifier, FakeVault } from './fake-notifier.js';
import { FakeMoney } from './fake-payment-ports.js';
import { FakeTournamentStore } from './fake-tournament-store.js';

const ORGANIZER = 'aaaaaaaa-0000-4000-8000-0000000244d1';
const DIRECTOR = 'aaaaaaaa-0000-4000-8000-0000000244d2';
const SCORER = 'aaaaaaaa-0000-4000-8000-0000000244d3';
const OUTSIDER = 'aaaaaaaa-0000-4000-8000-0000000244d4';
const PLAYERS = Array.from(
  { length: 8 },
  (_, index) => `bbbbbbbb-0000-4000-8000-0000000244${String(index + 10)}`,
);
const [ANA, BEN, CY, DEE] = PLAYERS as [string, string, string, string];
const NOW = new Date('2027-01-16T13:00:00.000Z');
const HOUR = 3_600_000;
const MINUTE = 60_000;

/** `can()` grants the organizer everything; anything else is refused at `plan`. */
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
  readonly notifier: FakeNotifier;
  readonly organizer: TournamentOrganizerService;
  readonly registration: TournamentRegistrationService;
  readonly matches: TournamentMatchService;
  readonly queued: { name: string; key: string | undefined; delay: number | undefined }[];
}

function harness(): Harness {
  const store = new FakeTournamentStore();
  store.seedRuleset({
    sport: 'pickleball',
    key: 'pickleball_usap_2026',
    version: 1,
    name: 'USA Pickleball 2026',
    settings: PICKLEBALL_USAP_2026_PRESET,
    status: 'published',
    createdBy: null,
    publishedAt: new Date('2026-11-25T00:00:00.000Z'),
  });
  const flags = new Set<FlagKey>(['tournaments', 'tournaments_pickleball']);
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
  const queued: Harness['queued'] = [];
  const queues = {
    add: async (
      _queue: string,
      name: string,
      _data: unknown,
      options: { idempotencyKey?: string; delay?: number },
    ) => {
      queued.push({ name, key: options.idempotencyKey, delay: options.delay });
      return {};
    },
  };
  const matches = new TournamentMatchService(
    store.asStore(),
    matchStore.asStore(),
    gate,
    config as never,
    notifier.asNotifier(),
    queues as never,
  );
  return { store, matchStore, notifier, organizer, registration, matches, queued };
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

const SINGLES = {
  entryKind: 'singles' as const,
  capacity: 16,
  entryFeeMinor: 0,
};

const NO_POOLS: TournamentFormatSettings = {
  pools: null,
  qualifiersPerPool: null,
  thirdPlace: false,
};

/** A drawn tournament: divisions as given, the players entered, the draw locked. */
async function drawn(
  h: Harness,
  divisions: readonly {
    readonly format: TournamentFormat;
    readonly formatSettings?: TournamentFormatSettings;
    readonly players: readonly string[];
  }[],
  rulesetId?: string,
): Promise<{ id: string; divisionIds: string[] }> {
  const created = await h.organizer.create(actor(ORGANIZER), {
    sport: 'pickleball',
    title: 'Winter Classic',
    region: 'US',
    currency: 'USD',
    timezone: 'America/New_York',
    startsAt: new Date('2027-01-16T14:00:00.000Z'),
    endsAt: new Date('2027-01-16T23:00:00.000Z'),
    ...(rulesetId === undefined ? {} : { rulesetId }),
  });
  let divisionIds: string[] = [];
  for (const [index, division] of divisions.entries()) {
    // oxlint-disable-next-line no-await-in-loop -- divisions in order
    const view = await h.organizer.addDivision(actor(ORGANIZER), created.id, {
      ...SINGLES,
      name: `Division ${String(index + 1)}`,
      format: division.format,
      formatSettings: division.formatSettings ?? NO_POOLS,
    });
    divisionIds = view.divisions.map((row) => row.id);
  }
  await h.organizer.publish(actor(ORGANIZER), created.id, new Date('2026-12-01T12:00:00.000Z'));
  await h.organizer.openRegistration(actor(ORGANIZER), created.id);
  for (const [index, division] of divisions.entries()) {
    for (const player of division.players) {
      // oxlint-disable-next-line no-await-in-loop -- registration order is the seed order
      await h.registration.register(
        { userId: player, flags: { userId: player } },
        created.id,
        divisionIds[index] ?? '',
        {},
        new Date('2026-12-02T12:00:00.000Z'),
      );
    }
  }
  await h.organizer.closeRegistration(actor(ORGANIZER), created.id);
  await h.organizer.lockDraw(actor(ORGANIZER), created.id, new Date('2026-12-03T12:00:00.000Z'));
  return { id: created.id, divisionIds };
}

/** The account that captains an entry (singles: the player). */
function playerOf(h: Harness, entryId: string | null): string {
  const captain = entryId === null ? null : h.store.entries.get(entryId)?.captainUserId;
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

/** Side A's player reports `report`, side B's confirms it. */
async function play(
  h: Harness,
  tournamentId: string,
  matchId: string,
  report: MatchReport,
): Promise<void> {
  const match = await h.matches.matchView(actor(ORGANIZER), tournamentId, matchId, NOW);
  await h.matches.report(
    actor(playerOf(h, match.entryA?.id ?? null)),
    tournamentId,
    matchId,
    report,
    NOW,
  );
  await h.matches.confirm(actor(playerOf(h, match.entryB?.id ?? null)), tournamentId, matchId, NOW);
}

/** `entry` wins the match it is in against the other side. */
async function win(h: Harness, tournamentId: string, matchId: string, entry: string) {
  const match = await h.matches.matchView(actor(ORGANIZER), tournamentId, matchId, NOW);
  await play(h, tournamentId, matchId, winBy(match.entryA?.id === entry ? 'a' : 'b'));
}

async function matchesOf(h: Harness, tournamentId: string) {
  return h.matches.myMatches(actor(ORGANIZER), tournamentId, NOW);
}

describe('scoring and confirmation (TRN-7)', () => {
  let h: Harness;
  beforeEach(() => {
    h = harness();
  });

  it('refuses a score the frozen ruleset refuses, naming the problem', async () => {
    const t = await drawn(h, [{ format: 'round_robin', players: [ANA, BEN] }]);
    const [match] = await matchesOf(h, t.id);
    const refused = await rejection(async () =>
      h.matches.report(
        actor(playerOf(h, match?.entryA?.id ?? null)),
        t.id,
        match?.id ?? '',
        { outcome: 'played', games: [{ a: 11, b: 10 }], winner: null },
        NOW,
      ),
    );
    expect(refused.reason).toBe('invalid_score');
    expect(refused.details).toMatchObject({ problem: 'game_margin', game: 0 });
    expect(h.matchStore.results).toHaveLength(0);
  });

  it('lets only the match’s players and staff report; anybody else gets not found', async () => {
    const t = await drawn(h, [{ format: 'round_robin', players: [ANA, BEN, CY] }]);
    const all = await matchesOf(h, t.id);
    const withoutCy = all.find(
      (match) =>
        playerOf(h, match.entryA?.id ?? null) !== CY &&
        playerOf(h, match.entryB?.id ?? null) !== CY,
    );
    const outsider = await rejection(async () =>
      h.matches.report(actor(OUTSIDER), t.id, withoutCy?.id ?? '', winBy('a'), NOW),
    );
    expect(outsider.reason).toBe('not_found');
    const otherPlayer = await rejection(async () =>
      h.matches.report(actor(CY), t.id, withoutCy?.id ?? '', winBy('a'), NOW),
    );
    expect(otherPlayer.reason).toBe('not_found');

    await h.organizer.addStaff(actor(ORGANIZER), t.id, SCORER, 'scorer');
    const reported = await h.matches.report(
      actor(SCORER),
      t.id,
      withoutCy?.id ?? '',
      winBy('a'),
      NOW,
    );
    expect(TournamentMatchDetailViewSchema.parse(reported)).toMatchObject({
      status: 'awaiting_confirmation',
      reportedBySide: null,
      viewer: { staffRole: 'scorer', canConfirm: false },
    });
  });

  it('asks the other side to confirm; the reporter cannot confirm their own score', async () => {
    const t = await drawn(h, [{ format: 'round_robin', players: [ANA, BEN] }]);
    const [match] = await matchesOf(h, t.id);
    const reporter = playerOf(h, match?.entryA?.id ?? null);
    const opponent = playerOf(h, match?.entryB?.id ?? null);
    const reported = await h.matches.report(
      actor(reporter),
      t.id,
      match?.id ?? '',
      winBy('a'),
      NOW,
    );
    expect(reported).toMatchObject({
      status: 'awaiting_confirmation',
      reportedBySide: 'a',
      confirmDueAt: new Date(NOW.getTime() + 24 * HOUR).toISOString(),
    });
    expect(h.queued).toEqual([
      {
        name: 'tournament-score-confirm',
        key: expect.stringMatching(/^tournament-score-confirm:/u) as unknown as string,
        delay: expect.any(Number) as unknown as number,
      },
    ]);
    expect(h.notifier.kinds()).toContain('result_to_confirm');
    expect(h.store.tournaments.get(t.id)?.status).toBe('live');

    const own = await rejection(async () =>
      h.matches.confirm(actor(reporter), t.id, match?.id ?? '', NOW),
    );
    expect(own.reason).toBe('own_report');

    const confirmed = await h.matches.confirm(actor(opponent), t.id, match?.id ?? '', NOW);
    expect(confirmed).toMatchObject({
      status: 'final',
      winnerEntry: match?.entryA?.id,
      confirmDueAt: null,
      latestResult: { kind: 'confirmed' },
    });
    expect(h.matchStore.results.map((row) => row.kind)).toEqual(['reported', 'confirmed']);
    expect(h.store.locks).toContain(matchesLockKey(t.divisionIds[0] ?? ''));
  });

  it('confirms an unanswered report after tournament.score_confirm_hours, and not before', async () => {
    const t = await drawn(h, [{ format: 'round_robin', players: [ANA, BEN] }]);
    const [match] = await matchesOf(h, t.id);
    await h.matches.report(
      actor(playerOf(h, match?.entryA?.id ?? null)),
      t.id,
      match?.id ?? '',
      winBy('b'),
      NOW,
    );
    expect(await h.matches.autoConfirm(t.id, match?.id ?? '', new Date(NOW.getTime() + HOUR))).toBe(
      false,
    );
    expect(await h.matches.sweep(new Date(NOW.getTime() + 25 * HOUR), 10)).toBe(1);
    const [after] = await matchesOf(h, t.id);
    expect(after).toMatchObject({ status: 'final', winnerEntry: match?.entryB?.id });
    expect(h.matchStore.results.at(-1)).toMatchObject({ kind: 'confirmed', actorUserId: null });
    // The delayed job arriving after the sweep finds nothing to do.
    expect(
      await h.matches.autoConfirm(t.id, match?.id ?? '', new Date(NOW.getTime() + 26 * HOUR)),
    ).toBe(false);
  });

  it('refuses a dispute that arrives after the report confirmed itself, and keeps the confirmation', async () => {
    const t = await drawn(h, [{ format: 'round_robin', players: [ANA, BEN] }]);
    const [match] = await matchesOf(h, t.id);
    await h.matches.report(
      actor(playerOf(h, match?.entryA?.id ?? null)),
      t.id,
      match?.id ?? '',
      winBy('a'),
      NOW,
    );
    const late = await rejection(async () =>
      h.matches.dispute(
        actor(playerOf(h, match?.entryB?.id ?? null)),
        t.id,
        match?.id ?? '',
        'Wrong score',
        new Date(NOW.getTime() + 30 * HOUR),
      ),
    );
    expect(late.reason).toBe('confirm_window_closed');
    const [after] = await matchesOf(h, t.id);
    expect(after?.status).toBe('final');
  });
});

describe('disputes, advancement and corrections (TRN-7)', () => {
  let h: Harness;
  beforeEach(() => {
    h = harness();
  });

  async function bracket() {
    const t = await drawn(h, [{ format: 'single_elimination', players: [ANA, BEN, CY, DEE] }]);
    await h.organizer.addStaff(actor(ORGANIZER), t.id, DIRECTOR, 'director');
    const all = await matchesOf(h, t.id);
    const semi0 = all.find((match) => match.round === 1 && match.slot === 0);
    const semi1 = all.find((match) => match.round === 1 && match.slot === 1);
    const final = all.find((match) => match.round === 2);
    if (semi0 === undefined || semi1 === undefined || final === undefined) {
      throw new Error('a four-entry bracket has two semifinals and a final');
    }
    return { t, semi0, semi1, final };
  }

  it('holds the next round while a result is disputed, and advances the director’s ruling', async () => {
    const { t, semi0, final } = await bracket();
    await h.matches.report(
      actor(playerOf(h, semi0.entryA?.id ?? null)),
      t.id,
      semi0.id,
      winBy('a'),
      NOW,
    );
    const disputed = await h.matches.dispute(
      actor(playerOf(h, semi0.entryB?.id ?? null)),
      t.id,
      semi0.id,
      'The second game was 11–9 to us.',
      NOW,
    );
    expect(disputed.status).toBe('disputed');
    expect(h.notifier.kinds()).toContain('result_disputed');
    const held = (await matchesOf(h, t.id)).find((match) => match.id === final.id);
    expect(held).toMatchObject({ status: 'unassigned', entryA: null, entryB: null });

    const players = await rejection(async () =>
      h.matches.rule(
        actor(playerOf(h, semi0.entryA?.id ?? null)),
        t.id,
        semi0.id,
        winBy('b'),
        'x',
        NOW,
      ),
    );
    expect(players.reason).toBe('not_found');

    const ruled = await h.matches.rule(
      actor(DIRECTOR),
      t.id,
      semi0.id,
      winBy('b', 9),
      'Score sheet checked with both sides.',
      NOW,
    );
    expect(ruled).toMatchObject({ status: 'final', winnerEntry: semi0.entryB?.id });
    const seated = (await matchesOf(h, t.id)).find((match) => match.id === final.id);
    expect(seated?.entryA?.id).toBe(semi0.entryB?.id);
    expect(h.store.audit.at(-1)).toMatchObject({ action: 'result_ruled', actorUserId: DIRECTOR });
  });

  it('fills the next match from a confirmed result, and a correction re-seats it while unstarted', async () => {
    const { t, semi0, final } = await bracket();
    await play(h, t.id, semi0.id, winBy('a'));
    let next = (await matchesOf(h, t.id)).find((match) => match.id === final.id);
    expect(next?.entryA?.id).toBe(semi0.entryA?.id);

    const corrected = await h.matches.correct(
      actor(ORGANIZER),
      t.id,
      semi0.id,
      winBy('b', 7),
      'Scores were swapped on the sheet.',
      NOW,
    );
    expect(corrected).toMatchObject({ status: 'final', winnerEntry: semi0.entryB?.id });
    next = (await matchesOf(h, t.id)).find((match) => match.id === final.id);
    expect(next?.entryA?.id).toBe(semi0.entryB?.id);
    expect(h.matchStore.results.at(-1)).toMatchObject({
      kind: 'corrected',
      reason: 'Scores were swapped on the sheet.',
    });
    expect(h.store.audit.at(-1)).toMatchObject({
      action: 'result_corrected',
      detail: expect.objectContaining({ held: false }) as unknown as Record<string, unknown>,
    });
  });

  /*
   * Acceptance #1: a pool correction after a semifinal started stops
   * advancement and asks for a ruling — never an automatic re-draw.
   */
  it('stops at a pool correction once a semifinal has started, and asks for a ruling', async () => {
    const t = await drawn(h, [
      {
        format: 'pools_knockout',
        formatSettings: { pools: 2, qualifiersPerPool: 2, thirdPlace: false },
        players: PLAYERS,
      },
    ]);
    await h.organizer.addStaff(actor(ORGANIZER), t.id, DIRECTOR, 'director');
    const all = await matchesOf(h, t.id);
    const pools = [0, 1].map((pool) => all.filter((match) => match.pool === pool));
    // In each pool: p1 beats everyone, p2 beats p3 and p4, p3 beats p4.
    const orders = pools.map((matches) => {
      const ids = [
        ...new Set(matches.flatMap((match) => [match.entryA?.id, match.entryB?.id])),
      ].filter((id): id is string => id !== undefined);
      return ids;
    });
    for (const [pool, matches] of pools.entries()) {
      const order = orders[pool] ?? [];
      for (const match of matches) {
        const a = order.indexOf(match.entryA?.id ?? '');
        const b = order.indexOf(match.entryB?.id ?? '');
        // oxlint-disable-next-line no-await-in-loop -- one match after another
        await win(h, t.id, match.id, (a < b ? match.entryA?.id : match.entryB?.id) ?? '');
      }
    }
    let knockout = (await matchesOf(h, t.id)).filter(
      (match) => match.stageKind === 'single_elimination',
    );
    const semiWithA2 = knockout.find((match) => match.round === 1 && match.slot === 1);
    const otherSemi = knockout.find((match) => match.round === 1 && match.slot === 0);
    const a2 = orders[0]?.[1];
    const a3 = orders[0]?.[2];
    expect(semiWithA2?.entryB?.id).toBe(a2);
    expect(otherSemi?.entryA?.id).toBe(orders[0]?.[0]);

    // The semifinal with pool A's runner-up is scheduled, called and started.
    await h.matches.schedule(actor(DIRECTOR), t.id, [
      {
        matchId: semiWithA2?.id ?? '',
        courtLabel: 'Court 1',
        scheduledAt: new Date('2027-01-16T18:00:00.000Z'),
      },
    ]);
    await h.matches.call(actor(DIRECTOR), t.id, semiWithA2?.id ?? '');
    await h.matches.start(actor(DIRECTOR), t.id, semiWithA2?.id ?? '');

    // Correcting A2 v A3 to A3's win swaps pool A's second and third places.
    const poolMatch = pools[0]?.find(
      (match) =>
        new Set([match.entryA?.id, match.entryB?.id]).has(a2) &&
        new Set([match.entryA?.id, match.entryB?.id]).has(a3),
    );
    const a3Side = poolMatch?.entryA?.id === a3 ? 'a' : 'b';
    const refused = await rejection(async () =>
      h.matches.correct(
        actor(DIRECTOR),
        t.id,
        poolMatch?.id ?? '',
        winBy(a3Side),
        'The pool sheet had the names swapped.',
        NOW,
      ),
    );
    expect(refused.reason).toBe('ruling_required');
    expect(refused.details).toMatchObject({ affectedMatchIds: [semiWithA2?.id] });

    // Recorded, flagged, and nothing advanced: the semifinal keeps its players.
    const flagged = await h.matches.matchView(actor(DIRECTOR), t.id, poolMatch?.id ?? '', NOW);
    expect(flagged).toMatchObject({
      rulingRequired: true,
      latestResult: { kind: 'corrected' },
      viewer: { canRule: true, canCorrect: false },
    });
    expect(flagged.winnerEntry).toBe(a2);
    knockout = (await matchesOf(h, t.id)).filter(
      (match) => match.stageKind === 'single_elimination',
    );
    expect(knockout.find((match) => match.id === semiWithA2?.id)).toMatchObject({
      status: 'in_progress',
      entryB: { id: a2 },
    });
    expect(h.notifier.kinds().at(-1)).toBe('result_disputed');

    // The director upholds it: the correction is the result; the started semifinal stands.
    const upheld = await h.matches.upholdCorrection(
      actor(DIRECTOR),
      t.id,
      poolMatch?.id ?? '',
      'Confirmed with both players; the semifinal stands as played.',
    );
    expect(upheld).toMatchObject({ rulingRequired: false, winnerEntry: a3 });
    knockout = (await matchesOf(h, t.id)).filter(
      (match) => match.stageKind === 'single_elimination',
    );
    expect(knockout.find((match) => match.id === semiWithA2?.id)?.entryB?.id).toBe(a2);
    expect(h.store.audit.at(-1)).toMatchObject({
      action: 'result_ruled',
      detail: expect.objectContaining({
        decision: 'uphold',
        standingMatchIds: [semiWithA2?.id],
      }) as unknown as Record<string, unknown>,
    });
  });
});

describe('standings and tiebreaks (TRN-8)', () => {
  let h: Harness;
  beforeEach(() => {
    h = harness();
  });

  /** A beats B 11–0 11–0, B beats C 11–9 11–9, C beats A 11–5 11–5: one win each. */
  async function threeWayTie(rulesetId?: string) {
    const t = await drawn(h, [{ format: 'round_robin', players: [ANA, BEN, CY] }], rulesetId);
    const entryOf = (player: string) =>
      [...h.store.entries.values()].find((entry) => entry.captainUserId === player)?.id ?? '';
    const [a, b, c] = [entryOf(ANA), entryOf(BEN), entryOf(CY)];
    const results: [string, string, number][] = [
      [a, b, 0],
      [b, c, 9],
      [c, a, 5],
    ];
    for (const match of await matchesOf(h, t.id)) {
      const pair = new Set([match.entryA?.id, match.entryB?.id]);
      const [winner, , loser] = results.find(([x, y]) => pair.has(x) && pair.has(y)) ?? ['', '', 0];
      // oxlint-disable-next-line no-await-in-loop -- one match after another
      await play(h, t.id, match.id, winBy(match.entryA?.id === winner ? 'a' : 'b', loser));
    }
    return { t, a, b, c };
  }

  /* Acceptance #2: a three-way tie ranks per the configured order. */
  it('breaks a three-way tie by the snapshot’s order, each row saying why', async () => {
    const { t, a, b, c } = await threeWayTie();
    const view = TournamentStandingsViewSchema.parse(
      await h.matches.standings(t.id, t.divisionIds[0] ?? '', { userId: OUTSIDER }),
    );
    expect(view.tiebreakOrder).toEqual(PICKLEBALL_USAP_2026_PRESET.tiebreakOrder);
    const [pool] = view.pools;
    expect(pool?.complete).toBe(true);
    // Matches won, head-to-head and games are level; points won and lost decide.
    expect(pool?.rows.map((row) => row.entryId)).toEqual([a, c, b]);
    expect(pool?.rows.map((row) => row.decidedBy)).toEqual([
      'point_ratio',
      'point_ratio',
      'point_ratio',
    ]);
    expect(pool?.rows[0]).toMatchObject({ won: 1, lost: 1, pointsFor: 32, pointsAgainst: 22 });
    expect(pool?.rows[0]?.explanation).toContain('points won and lost (32–22)');
  });

  it('ranks the same tie by a different configured order (lot after matches won)', async () => {
    const custom = h.store.seedRuleset({
      sport: 'pickleball',
      key: 'pickleball_lot_first',
      version: 1,
      name: 'Lot after wins',
      settings: { ...PICKLEBALL_USAP_2026_PRESET, tiebreakOrder: ['matches_won', 'lot'] },
      status: 'published',
      createdBy: null,
      publishedAt: new Date('2026-11-25T00:00:00.000Z'),
    });
    const { t, a, b, c } = await threeWayTie(custom.id);
    const divisionId = t.divisionIds[0] ?? '';
    const view = await h.matches.standings(t.id, divisionId, { userId: OUTSIDER });
    const expected = rankPool({
      entries: [a, b, c],
      results: [],
      order: ['matches_won', 'lot'],
      lotSeed: `${divisionId}:0`,
    }).map((standing) => standing.entryId);
    expect(view.tiebreakOrder).toEqual(['matches_won', 'lot']);
    expect(view.pools[0]?.rows.map((row) => row.entryId)).toEqual(expected);
    expect(view.pools[0]?.rows.map((row) => row.decidedBy)).toEqual(['lot', 'lot', 'lot']);
  });

  it('removes a withdrawn entry’s pool results from the table', async () => {
    const { t, a, b, c } = await threeWayTie();
    const entry = h.store.entries.get(c);
    if (entry !== undefined) h.store.entries.set(c, { ...entry, admission: 'withdrawn' });
    const view = await h.matches.standings(t.id, t.divisionIds[0] ?? '', {});
    // Only A v B is left: A won it.
    expect(view.pools[0]?.rows.map((row) => [row.entryId, row.played])).toEqual([
      [a, 1],
      [b, 1],
    ]);
  });
});

describe('courts and times (TRN-6)', () => {
  let h: Harness;
  beforeEach(() => {
    h = harness();
  });

  const AT = (minutes: number) =>
    new Date(Date.parse('2027-01-16T15:00:00.000Z') + minutes * MINUTE);

  async function twoDivisions() {
    const t = await drawn(h, [
      { format: 'round_robin', players: [ANA, BEN, DEE] },
      { format: 'round_robin', players: [ANA, CY] },
    ]);
    const all = await matchesOf(h, t.id);
    const has = (match: (typeof all)[number], player: string) =>
      [match.entryA?.id, match.entryB?.id].some((id) => playerOf(h, id ?? null) === player);
    const anaBen = all.find((match) => has(match, ANA) && has(match, BEN));
    const benDee = all.find((match) => has(match, BEN) && has(match, DEE));
    const anaCy = all.find((match) => has(match, ANA) && has(match, CY));
    if (anaBen === undefined || benDee === undefined || anaCy === undefined) {
      throw new Error('the draw has these three matches');
    }
    return { t, anaBen, benDee, anaCy };
  }

  /* Acceptance #3: a player in two divisions cannot be double-booked. */
  it('refuses a player in two divisions at once', async () => {
    const { t, anaBen, anaCy } = await twoDivisions();
    await h.matches.schedule(actor(ORGANIZER), t.id, [
      { matchId: anaBen.id, courtLabel: 'Court 1', scheduledAt: AT(0) },
    ]);
    const refused = await rejection(async () =>
      h.matches.schedule(actor(ORGANIZER), t.id, [
        { matchId: anaCy.id, courtLabel: 'Court 2', scheduledAt: AT(10) },
      ]),
    );
    expect(refused.reason).toBe('schedule_conflict');
    expect(refused.details['problems']).toEqual([
      { kind: 'player_overlap', matchId: anaCy.id, otherMatchId: anaBen.id, userId: ANA },
    ]);
    const after = (await matchesOf(h, t.id)).find((match) => match.id === anaCy.id);
    expect(after).toMatchObject({ status: 'unassigned', scheduledAt: null });
  });

  it('refuses less than tournament.min_rest_minutes between a player’s matches', async () => {
    const { t, anaBen, anaCy } = await twoDivisions();
    await h.matches.schedule(actor(ORGANIZER), t.id, [
      { matchId: anaBen.id, courtLabel: 'Court 1', scheduledAt: AT(0) },
    ]);
    // 25-minute matches, 15 minutes' rest: 15:25 + 15 = 15:40 is the earliest.
    const short = await rejection(async () =>
      h.matches.schedule(actor(ORGANIZER), t.id, [
        { matchId: anaCy.id, courtLabel: 'Court 2', scheduledAt: AT(30) },
      ]),
    );
    expect(short.details['problems']).toEqual([
      expect.objectContaining({ kind: 'player_rest', userId: ANA }),
    ]);
    const [placed] = await h.matches.schedule(actor(ORGANIZER), t.id, [
      { matchId: anaCy.id, courtLabel: 'Court 2', scheduledAt: AT(40) },
    ]);
    expect(placed).toMatchObject({ status: 'scheduled', scheduleVersion: 1 });
  });

  it('refuses a court booked twice, and tells only the moved match’s players', async () => {
    const { t, benDee, anaCy } = await twoDivisions();
    await h.matches.schedule(actor(ORGANIZER), t.id, [
      { matchId: benDee.id, courtLabel: 'Court 1', scheduledAt: AT(0) },
    ]);
    const clash = await rejection(async () =>
      h.matches.schedule(actor(ORGANIZER), t.id, [
        { matchId: anaCy.id, courtLabel: ' court 1', scheduledAt: AT(20) },
      ]),
    );
    expect(clash.details['problems']).toEqual([
      { kind: 'court_overlap', matchId: anaCy.id, otherMatchId: benDee.id },
    ]);

    const before = h.notifier.sent.length;
    await h.matches.schedule(actor(ORGANIZER), t.id, [
      { matchId: benDee.id, courtLabel: 'Court 1', scheduledAt: AT(60) },
    ]);
    expect(h.notifier.sent.slice(before)).toEqual([
      { kind: 'match_scheduled', tournamentId: t.id, matchId: benDee.id, scheduleVersion: 2 },
    ]);
    expect(h.store.audit.at(-1)).toMatchObject({ action: 'match_scheduled' });
  });

  it('lets only the organizer or a director set courts', async () => {
    const { t, anaBen } = await twoDivisions();
    await h.organizer.addStaff(actor(ORGANIZER), t.id, SCORER, 'scorer');
    const scorer = await rejection(async () =>
      h.matches.schedule(actor(SCORER), t.id, [
        { matchId: anaBen.id, courtLabel: 'Court 1', scheduledAt: AT(0) },
      ]),
    );
    expect(scorer.reason).toBe('not_found');
    const player = await rejection(async () =>
      h.matches.schedule(actor(ANA), t.id, [
        { matchId: anaBen.id, courtLabel: 'Court 1', scheduledAt: AT(0) },
      ]),
    );
    expect(player.reason).toBe('not_found');
  });

  it('shows a player only their own matches, with what they may do', async () => {
    const { t, anaBen, anaCy } = await twoDivisions();
    const mine = await h.matches.myMatches(actor(ANA), t.id, NOW);
    // Every match Ana is in (Ben and Dee in the first division, Cy in the
    // second), and none of the others (Ben against Dee).
    const anas = (await matchesOf(h, t.id))
      .filter((match) =>
        [match.entryA?.id, match.entryB?.id].some((id) => playerOf(h, id ?? null) === ANA),
      )
      .map((match) => match.id);
    expect(anas).toHaveLength(3);
    expect(anas).toEqual(expect.arrayContaining([anaBen.id, anaCy.id]));
    expect(mine.map((match) => match.id).toSorted()).toEqual(anas.toSorted());
    for (const match of mine) {
      expect(TournamentMatchDetailViewSchema.parse(match).viewer).toMatchObject({
        staffRole: null,
        canReport: true,
        canSchedule: false,
      });
    }
    expect(await h.matches.myMatches(actor(OUTSIDER), t.id, NOW)).toEqual([]);
  });
});

/*
 * ---------------------------------------------------------------------------
 * TASK-245a · `TRN-3` (PRD §12 q1374, q1375): double elimination and USTA seeding
 * ---------------------------------------------------------------------------
 */

const isReset = (match: TournamentMatchDetailView) =>
  match.bracket === 'grand_final' && match.round === 2;
const isFirstFinal = (match: TournamentMatchDetailView) =>
  match.bracket === 'grand_final' && match.round === 1;

describe('double elimination (TASK-245a, q1375)', () => {
  let h: Harness;
  let rulesetId: string;
  beforeEach(() => {
    h = harness();
    // The seeded presets keep the R1 formats (q1378): a ruleset that offers it is a new row.
    rulesetId = h.store.seedRuleset({
      sport: 'pickleball',
      key: 'pickleball_double_elimination',
      version: 1,
      name: 'Double elimination',
      settings: {
        ...PICKLEBALL_USAP_2026_PRESET,
        formats: [...PICKLEBALL_USAP_2026_PRESET.formats, 'double_elimination'],
      },
      status: 'published',
      createdBy: null,
      publishedAt: new Date('2026-11-25T00:00:00.000Z'),
    }).id;
  });

  /** The registration order of a player's entry: 1 for Ana, … (the draw's seed). */
  const rankOf = (h0: Harness, entryId: string | undefined): number =>
    PLAYERS.indexOf(playerOf(h0, entryId ?? null));

  /** Plays every playable match: the earlier-registered player wins, except where `side` says. */
  async function playOut(
    t: { readonly id: string },
    side: (match: TournamentMatchDetailView) => 'a' | 'b' | null,
  ): Promise<string[]> {
    const played: string[] = [];
    for (let guard = 0; guard < 20; guard += 1) {
      // oxlint-disable-next-line no-await-in-loop -- one match after another
      const next = (await matchesOf(h, t.id)).find(
        (match) => match.status === 'unassigned' && match.entryA !== null && match.entryB !== null,
      );
      if (next === undefined) break;
      const forced = side(next);
      const winner =
        forced ?? (rankOf(h, next.entryA?.id) < rankOf(h, next.entryB?.id) ? 'a' : 'b');
      // oxlint-disable-next-line no-await-in-loop -- in order
      await play(h, t.id, next.id, winBy(winner));
      played.push(next.id);
    }
    return played;
  }

  const stageStatus = (divisionId: string) =>
    [...h.store.stages.values()].find((stage) => stage.divisionId === divisionId)?.status;

  it('draws one stage of brackets and plays it to a reset when the losers’ champion wins the first final', async () => {
    const t = await drawn(
      h,
      [{ format: 'double_elimination', players: [ANA, BEN, CY, DEE] }],
      rulesetId,
    );
    const all = await matchesOf(h, t.id);
    expect(all).toHaveLength(2 * 4 - 3 + 2);
    expect(new Set(all.map((match) => match.bracket))).toEqual(
      new Set(['winners', 'losers', 'grand_final']),
    );
    for (const match of all) {
      expect(TournamentMatchDetailViewSchema.parse(match).stageKind).toBe('double_elimination');
    }
    const played = await playOut(t, (match) => (isFirstFinal(match) ? 'b' : null));
    const after = await matchesOf(h, t.id);
    const first = after.find(isFirstFinal);
    const reset = after.find(isReset);
    expect(first).toMatchObject({ status: 'final', winnerEntry: first?.entryB?.id });
    expect(reset?.status).toBe('final');
    // The reset is the losers' champion (side a) against the winners' champion.
    expect(reset?.entryA?.id).toBe(first?.entryB?.id);
    expect(reset?.entryB?.id).toBe(first?.entryA?.id);
    expect(played.at(-1)).toBe(reset?.id);
    expect(after.every((match) => match.status === 'final')).toBe(true);
    expect(stageStatus(t.divisionIds[0] ?? '')).toBe('complete');
  });

  it('voids the reset when the winners’ champion wins, and re-opens it when a correction flips the final', async () => {
    const t = await drawn(
      h,
      [{ format: 'double_elimination', players: [ANA, BEN, CY, DEE] }],
      rulesetId,
    );
    await playOut(t, () => null);
    let after = await matchesOf(h, t.id);
    const first = after.find(isFirstFinal);
    const reset = after.find(isReset);
    expect(first?.winnerEntry).toBe(first?.entryA?.id);
    expect(reset).toMatchObject({ status: 'void', entryA: null, entryB: null });
    expect(stageStatus(t.divisionIds[0] ?? '')).toBe('complete');

    await h.matches.correct(
      actor(ORGANIZER),
      t.id,
      first?.id ?? '',
      winBy('b', 9),
      'The sheets were swapped.',
      NOW,
    );
    after = await matchesOf(h, t.id);
    const reopened = after.find(isReset);
    expect(reopened).toMatchObject({
      status: 'unassigned',
      entryA: { id: first?.entryB?.id },
      entryB: { id: first?.entryA?.id },
    });
    expect(stageStatus(t.divisionIds[0] ?? '')).toBe('generated');

    await play(h, t.id, reopened?.id ?? '', winBy('a'));
    after = await matchesOf(h, t.id);
    expect(after.find(isReset)).toMatchObject({ status: 'final', winnerEntry: first?.entryB?.id });
    expect(stageStatus(t.divisionIds[0] ?? '')).toBe('complete');
  });

  it('asks for a ruling when a correction would void a reset already called', async () => {
    const t2 = await drawn(
      h,
      [{ format: 'double_elimination', players: [ANA, BEN, CY, DEE] }],
      rulesetId,
    );
    // Everything up to the first final, which the losers' champion wins.
    for (let guard = 0; guard < 10; guard += 1) {
      // oxlint-disable-next-line no-await-in-loop -- one match after another
      const next = (await matchesOf(h, t2.id)).find(
        (match) =>
          match.status === 'unassigned' &&
          match.entryA !== null &&
          match.entryB !== null &&
          !isReset(match),
      );
      if (next === undefined) break;
      const winner = isFirstFinal(next)
        ? 'b'
        : rankOf(h, next.entryA?.id) < rankOf(h, next.entryB?.id)
          ? 'a'
          : 'b';
      // oxlint-disable-next-line no-await-in-loop -- in order
      await play(h, t2.id, next.id, winBy(winner));
    }
    const before = await matchesOf(h, t2.id);
    const first = before.find(isFirstFinal);
    const reset = before.find(isReset);
    await h.matches.schedule(actor(ORGANIZER), t2.id, [
      {
        matchId: reset?.id ?? '',
        courtLabel: 'Court 1',
        scheduledAt: new Date('2027-01-16T20:00:00.000Z'),
      },
    ]);
    await h.matches.call(actor(ORGANIZER), t2.id, reset?.id ?? '');
    const refused = await rejection(async () =>
      h.matches.correct(actor(ORGANIZER), t2.id, first?.id ?? '', winBy('a'), 'Swapped.', NOW),
    );
    expect(refused.reason).toBe('ruling_required');
    expect(refused.details).toMatchObject({ affectedMatchIds: [reset?.id] });
    const held = (await matchesOf(h, t2.id)).find(isReset);
    expect(held).toMatchObject({ status: 'called', entryA: { id: first?.entryB?.id } });
  });
});

describe('USTA seeding (TASK-245a, q1374)', () => {
  let h: Harness;
  beforeEach(() => {
    h = harness();
  });

  async function ustaDivision(players: readonly string[]) {
    const created = await h.organizer.create(actor(ORGANIZER), {
      sport: 'pickleball',
      title: 'USTA-style',
      region: 'US',
      currency: 'USD',
      timezone: 'America/New_York',
      startsAt: new Date('2027-01-16T14:00:00.000Z'),
      endsAt: new Date('2027-01-16T23:00:00.000Z'),
    });
    const view = await h.organizer.addDivision(actor(ORGANIZER), created.id, {
      ...SINGLES,
      name: 'Open',
      format: 'single_elimination',
      formatSettings: { ...NO_POOLS, seeding: 'usta' },
    });
    const divisionId = view.divisions[0]?.id ?? '';
    expect(view.divisions[0]?.formatSettings).toMatchObject({ seeding: 'usta' });
    await h.organizer.publish(actor(ORGANIZER), created.id, new Date('2026-12-01T12:00:00.000Z'));
    await h.organizer.openRegistration(actor(ORGANIZER), created.id);
    for (const player of players) {
      // oxlint-disable-next-line no-await-in-loop -- registration order
      await h.registration.register(
        { userId: player, flags: { userId: player } },
        created.id,
        divisionId,
        {},
        new Date('2026-12-02T12:00:00.000Z'),
      );
    }
    await h.organizer.closeRegistration(actor(ORGANIZER), created.id);
    const entryOf = (player: string) =>
      [...h.store.entries.values()].find((entry) => entry.captainUserId === player)?.id ?? '';
    return { id: created.id, divisionId, entryOf };
  }

  it('refuses a seed count USTA does not allow, then draws the sheet from the seeds set', async () => {
    const t = await ustaDivision(PLAYERS.slice(0, 6));
    // Six entrants allow two seeds; three are seeded.
    for (const [index, player] of [CY, DEE, BEN].entries()) {
      // oxlint-disable-next-line no-await-in-loop -- in order
      await h.organizer.setSeed(actor(ORGANIZER), t.id, t.entryOf(player), index + 1);
    }
    const refused = await rejection(async () =>
      h.organizer.lockDraw(actor(ORGANIZER), t.id, new Date('2026-12-03T12:00:00.000Z')),
    );
    expect(refused.reason).toBe('invalid_seed_count');
    expect(refused.details).toMatchObject({ seeded: 3, max: 2 });

    await h.organizer.setSeed(actor(ORGANIZER), t.id, t.entryOf(BEN), null);
    await h.organizer.lockDraw(actor(ORGANIZER), t.id, new Date('2026-12-03T12:00:00.000Z'));
    const matches = await matchesOf(h, t.id);
    // Six entrants: five matches, the two seeds' byes never a match.
    expect(matches).toHaveLength(5);
    // Seed 1 (Cy) is on the top line with a bye: first seen in round 2.
    const cy = t.entryOf(CY);
    const first = matches.filter((match) => match.entryA?.id === cy || match.entryB?.id === cy);
    expect(first.map((match) => match.round)).toEqual([2]);
    expect(h.store.entries.get(cy)?.seed).toBe(1);
  });
});
