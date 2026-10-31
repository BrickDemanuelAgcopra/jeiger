/**
 * `GameService` — the RPS domain against the real service (`RPS-3`, `RPS-5`,
 * `RPS-6`; PDD §9.1, §9.2; P58).
 *
 * Four of the task's acceptance criteria are discharged here, and the fifth
 * (the schema's own constraints) in the integration suite:
 *
 *  - **every forfeit permutation** — both/one/neither picking, against each
 *    `rps.double_no_pick` policy, played through the service rather than
 *    through `resolveCycle` alone (which `contracts/test/rps.test.ts` sweeps);
 *  - **a forged reveal is rejected** — and, just as importantly, *logged*;
 *  - **the timer job resolves with no room** — nothing is connected, the
 *    deadline passes, and the match still decides and binds;
 *  - **the fallback path** — a stale heartbeat, a 50-50 binding, a confirmed
 *    event, and a game that cannot then un-fall-back.
 *
 * The clock is a parameter throughout, so a thirty-minute window costs nothing.
 */

import { beforeEach, describe, expect, it } from 'vitest';
import { RpsRoomViewSchema, type RpsDoubleNoPickPolicy } from '@jeiger/contracts';
import { rpsCommitHash } from '@jeiger/contracts/crypto';

import { GameEvents } from '../../../src/modules/game/game.events.js';
import { RpsBanterService } from '../../../src/modules/game/banter/rps-banter.service.js';
import { GameRefusedError, GameService } from '../../../src/modules/game/game.service.js';
import { RpsGameLogService } from '../../../src/modules/game/rps-game-log.service.js';
import { RpsGameStore } from '../../../src/modules/game/rps-game.store.js';
import { GameHeartbeatService } from '../../../src/modules/game/outage/game-heartbeat.service.js';
import { RpsReminders } from '../../../src/modules/game/reminders/rps-reminders.service.js';
import { jobIdFor } from '../../../src/infra/queue/job-options.js';
import {
  CHALLENGEE,
  CHALLENGER,
  EVENT_ID,
  FakeGameEvents,
  FakeGameMetrics,
  FakeHeartbeat,
  FakeQueues,
  ANSWER_BY,
  FakeRpsBinding,
  FakeRpsGameLog,
  FakeRpsGameStore,
  fakeGameConfig,
  fakeRedisKv,
  GAME_ID,
  gameRow,
} from './support/game-fakes.js';

const NONCE = 'a'.repeat(64);
const T0 = new Date('2026-09-17T09:00:00.000Z');
/** A minute after the window opened — inside it. */
const INSIDE = new Date('2026-09-17T09:01:00.000Z');
/** After the thirty-minute window. */
const AFTER = new Date('2026-09-17T09:31:00.000Z');

function build(
  options: {
    readonly config?: Record<string, unknown>;
    readonly lastHeartbeat?: Date | null;
    readonly brokenRedis?: boolean;
    /** P84c: whether `rps_trash_talk` is on. Off is what ships. */
    readonly trashTalk?: boolean;
  } = {},
) {
  const store = new FakeRpsGameStore();
  const log = new FakeRpsGameLog();
  const queues = new FakeQueues();
  const events = new FakeGameEvents();
  const binding = new FakeRpsBinding();
  const heartbeat = new FakeHeartbeat();
  heartbeat.lastSeen = options.lastHeartbeat ?? null;
  const redis = fakeRedisKv({ broken: options.brokenRedis === true });
  const config = fakeGameConfig(options.config);
  const metrics = new FakeGameMetrics();
  // The real reminders service over the same fakes: scheduling and cancelling
  // are decisions this suite should see, not stubs of them.
  const reminders = new RpsReminders(
    store as unknown as RpsGameStore,
    queues as never,
    config as never,
    events as unknown as GameEvents,
    metrics as never,
  );

  const service = new GameService(
    store as unknown as RpsGameStore,
    log as unknown as RpsGameLogService,
    config as never,
    queues as never,
    events as unknown as GameEvents,
    heartbeat as unknown as GameHeartbeatService,
    binding as never,
    redis as never,
    reminders,
    metrics as never,
    /*
     * The real banter service over the same fakes, for `RpsReminders`' reason:
     * whether a resolved cycle's line is rendered is a decision this suite
     * should see rather than a stub of one. `rps_trash_talk` answers **off**,
     * which is the state a fresh deployment is in — `rps-banter.test.ts` is
     * where the on path is driven.
     */
    new RpsBanterService(
      store as unknown as RpsGameStore,
      config as never,
      { isOn: async (): Promise<boolean> => options.trashTalk === true } as never,
      null,
    ),
  );

  return { service, store, log, queues, events, binding, heartbeat, redis, reminders, metrics };
}

/** A game already in progress with one open cycle. */
function playing(harness: ReturnType<typeof build>, overrides = {}) {
  harness.store.seed(
    gameRow({ state: 'InProgress', currentCycle: 1, startedAt: T0, ...overrides }),
  );
  harness.store.seedCycle({ gameId: GAME_ID, cycleNo: 1, opensAt: T0, closesAt: AFTER });
}

/** Commit and reveal, for one seat, honestly. */
async function play(
  harness: ReturnType<typeof build>,
  userId: string,
  pick: 'rock' | 'paper' | 'scissors',
  now = INSIDE,
) {
  await harness.service.commit({
    gameId: GAME_ID,
    userId,
    commit: rpsCommitHash(pick, NONCE),
    now,
  });
  return harness.service.reveal({ gameId: GAME_ID, userId, pick, nonce: NONCE, now });
}

async function refusal(promise: Promise<unknown>): Promise<GameRefusedError> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof GameRefusedError) return error;
    throw error;
  }
  throw new Error('expected a GameRefusedError');
}

describe('creating and starting a game (PDD §9.1)', () => {
  it('freezes best_of and cycle_minutes onto the row', async () => {
    const harness = build({ config: { 'rps.best_of': 5, 'rps.cycle_minutes': 10 } });
    const game = await harness.service.create({
      eventId: EVENT_ID,
      challengerId: CHALLENGER,
      challengeeId: CHALLENGEE,
    });

    expect(game.bestOf).toBe(5);
    expect(game.cycleMinutes).toBe(10);
    expect(harness.log.kinds()).toContain('game_created');
    expect(harness.events.created).toHaveBeenCalled();
  });

  /*
   * P60 · PRD §12 q341: accepting opens the first window, so a player who never
   * opens the room still has a deadline, still gets reminded and still forfeits.
   */
  it('opens cycle 1 when the game is created, with its close job, mirror and reminders', async () => {
    const harness = build();
    const game = await harness.service.create(
      { eventId: EVENT_ID, challengerId: CHALLENGER, challengeeId: CHALLENGEE },
      T0,
    );

    expect(game.state).toBe('InProgress');
    expect(game.currentCycle).toBe(1);
    expect(game.startedAt).toEqual(T0);
    const cycle = await harness.store.cycle(GAME_ID, 1);
    expect(cycle?.closesAt.toISOString()).toBe('2026-09-17T09:30:00.000Z');
    expect(harness.redis.values.get(`rps:deadline:${GAME_ID}`)).toBe('2026-09-17T09:30:00.000Z');

    expect(harness.queues.added.map((job) => job.name)).toEqual([
      'cycle-close',
      'cycle-reminder',
      'cycle-reminder',
      'cycle-reminder',
      'cycle-reminder',
    ]);
    // `rps.reminders = [10, 1]`, both seats, T-10 before T-1.
    const reminders = harness.queues.added.filter((job) => job.name === 'cycle-reminder');
    expect(reminders.map((job) => job.data)).toEqual([
      expect.objectContaining({ seat: 'challenger', offsetMinutes: 10, cycleNo: 1 }),
      expect.objectContaining({ seat: 'challengee', offsetMinutes: 10, cycleNo: 1 }),
      expect.objectContaining({ seat: 'challenger', offsetMinutes: 1, cycleNo: 1 }),
      expect.objectContaining({ seat: 'challengee', offsetMinutes: 1, cycleNo: 1 }),
    ]);
    expect(reminders.map((job) => (job.options as { delay: number }).delay)).toEqual([
      20 * 60_000,
      20 * 60_000,
      29 * 60_000,
      29 * 60_000,
    ]);

    // Announced once, by `accepted`: the cycle's own event is published but
    // not notified (q342).
    expect(harness.events.created).toHaveBeenCalledTimes(1);
    expect(harness.events.cycleOpened).toHaveBeenCalledWith(
      expect.objectContaining({ id: GAME_ID }),
      1,
      new Date('2026-09-17T09:30:00.000Z'),
      { notify: false, now: T0 },
    );
    // The log keeps its order by seq: game_created is 0, the window 1.
    const bySeq = harness.log.entries.toSorted((a, b) => a.seq - b.seq).map((e) => e.kind);
    expect(bySeq).toEqual(['game_created', 'cycle_opened']);
  });

  it('a second accept opens nothing and announces nothing', async () => {
    const harness = build();
    const input = { eventId: EVENT_ID, challengerId: CHALLENGER, challengeeId: CHALLENGEE };
    await harness.service.create(input, T0);
    const scheduled = harness.queues.added.length;

    await harness.service.create(input, INSIDE);

    expect(harness.store.cycles).toHaveLength(1);
    expect(harness.queues.added).toHaveLength(scheduled);
    expect(harness.events.created).toHaveBeenCalledTimes(1);
  });

  it('the room joining afterwards is a no-op: one window, not two', async () => {
    const harness = build();
    await harness.service.create(
      { eventId: EVENT_ID, challengerId: CHALLENGER, challengeeId: CHALLENGEE },
      T0,
    );

    await harness.service.start(GAME_ID, INSIDE);

    expect(harness.store.cycles).toHaveLength(1);
  });

  it('is one game per event — a second accept returns the first', async () => {
    const harness = build();
    const first = await harness.service.create({
      eventId: EVENT_ID,
      challengerId: CHALLENGER,
      challengeeId: CHALLENGEE,
    });
    const second = await harness.service.create({
      eventId: EVENT_ID,
      challengerId: CHALLENGER,
      challengeeId: CHALLENGEE,
    });

    expect(second.id).toBe(first.id);
    expect(harness.store.games.size).toBe(1);
  });

  it('opens the first cycle, moves to InProgress and schedules its close', async () => {
    const harness = build();
    harness.store.seed(gameRow());

    const game = await harness.service.start(GAME_ID, T0);

    expect(game?.state).toBe('InProgress');
    expect(harness.store.games.get(GAME_ID)?.currentCycle).toBe(1);
    const cycle = await harness.store.cycle(GAME_ID, 1);
    expect(cycle?.closesAt.toISOString()).toBe('2026-09-17T09:30:00.000Z');
    // PDD §9.2's delayed job, carrying the deadline it was scheduled for —
    // first, before the four reminders.
    expect(harness.queues.added[0]?.name).toBe('cycle-close');
    expect(harness.queues.added[0]?.data).toMatchObject({
      cycleNo: 1,
      closesAt: cycle?.closesAt.toISOString(),
    });
    // …and the Redis TTL mirror beside it.
    expect(harness.redis.values.get(`rps:deadline:${GAME_ID}`)).toBe(cycle?.closesAt.toISOString());
    // A window the room opened is announced as a cycle, not an acceptance.
    expect(harness.events.cycleOpened).toHaveBeenCalledWith(expect.anything(), 1, cycle?.closesAt, {
      notify: true,
      now: T0,
    });
  });

  it('is idempotent: two players joining at once open one window', async () => {
    const harness = build();
    harness.store.seed(gameRow());

    await harness.service.start(GAME_ID, T0);
    await harness.service.start(GAME_ID, INSIDE);

    expect(harness.store.cycles).toHaveLength(1);
  });

  it('a mirror that could not be written costs nothing', async () => {
    const harness = build({ brokenRedis: true });
    harness.store.seed(gameRow());

    await expect(harness.service.start(GAME_ID, T0)).resolves.toBeDefined();
    expect(harness.store.games.get(GAME_ID)?.state).toBe('InProgress');
  });
});

describe('commit and reveal (RPS-6)', () => {
  it('a sealed pick, then a verified reveal', async () => {
    const harness = build();
    playing(harness);

    const committed = await harness.service.commit({
      gameId: GAME_ID,
      userId: CHALLENGER,
      commit: rpsCommitHash('rock', NONCE),
      now: INSIDE,
    });
    expect(committed).toEqual({ cycleNo: 1, bothCommitted: false });

    const revealed = await harness.service.reveal({
      gameId: GAME_ID,
      userId: CHALLENGER,
      pick: 'rock',
      nonce: NONCE,
      now: INSIDE,
    });
    expect(revealed).toEqual({ cycleNo: 1, resolved: false });
    expect(harness.log.kinds()).toEqual(expect.arrayContaining(['commit', 'reveal']));
  });

  it('REJECTS A FORGED REVEAL, and logs the attempt', async () => {
    const harness = build();
    playing(harness);

    await harness.service.commit({
      gameId: GAME_ID,
      userId: CHALLENGER,
      commit: rpsCommitHash('rock', NONCE),
      now: INSIDE,
    });

    const error = await refusal(
      harness.service.reveal({
        gameId: GAME_ID,
        userId: CHALLENGER,
        // Committed rock; now claiming paper, which would have beaten it.
        pick: 'paper',
        nonce: NONCE,
        now: INSIDE,
      }),
    );

    expect(error.reason).toBe('forged_reveal');
    // The rejected attempt is in the immutable log — the entry somebody
    // reviewing a match wants to find.
    expect(harness.log.kinds()).toContain('reveal_rejected');
    // …and nothing was written to the row.
    expect((await harness.store.cycle(GAME_ID, 1))?.p1Reveal).toBeNull();
  });

  it('refuses a reveal after the window closed — a late reveal is not a reveal', async () => {
    const harness = build();
    playing(harness);
    await harness.service.commit({
      gameId: GAME_ID,
      userId: CHALLENGER,
      commit: rpsCommitHash('rock', NONCE),
      now: INSIDE,
    });

    const error = await refusal(
      harness.service.reveal({
        gameId: GAME_ID,
        userId: CHALLENGER,
        pick: 'rock',
        nonce: NONCE,
        now: AFTER,
      }),
    );
    expect(error.reason).toBe('window_closed');
  });

  it('refuses a second commit, a reveal with no commit, and a second reveal', async () => {
    const harness = build();
    playing(harness);
    const commit = rpsCommitHash('rock', NONCE);

    await harness.service.commit({ gameId: GAME_ID, userId: CHALLENGER, commit, now: INSIDE });
    expect(
      (
        await refusal(
          harness.service.commit({ gameId: GAME_ID, userId: CHALLENGER, commit, now: INSIDE }),
        )
      ).reason,
    ).toBe('already_committed');

    expect(
      (
        await refusal(
          harness.service.reveal({
            gameId: GAME_ID,
            userId: CHALLENGEE,
            pick: 'rock',
            nonce: NONCE,
            now: INSIDE,
          }),
        )
      ).reason,
    ).toBe('not_committed');

    await harness.service.reveal({
      gameId: GAME_ID,
      userId: CHALLENGER,
      pick: 'rock',
      nonce: NONCE,
      now: INSIDE,
    });
    expect(
      (
        await refusal(
          harness.service.reveal({
            gameId: GAME_ID,
            userId: CHALLENGER,
            pick: 'rock',
            nonce: NONCE,
            now: INSIDE,
          }),
        )
      ).reason,
    ).toBe('already_revealed');
  });

  it('refuses somebody who is not in the game, and an unknown game', async () => {
    const harness = build();
    playing(harness);
    const commit = rpsCommitHash('rock', NONCE);

    expect(
      (
        await refusal(
          harness.service.commit({
            gameId: GAME_ID,
            userId: '9a999999-0000-4000-8000-00000000000f',
            commit,
            now: INSIDE,
          }),
        )
      ).reason,
    ).toBe('not_a_player');

    expect(
      (
        await refusal(
          harness.service.commit({
            gameId: '9a000000-0000-4000-8000-00000000000f',
            userId: CHALLENGER,
            commit,
            now: INSIDE,
          }),
        )
      ).reason,
    ).toBe('not_found');
  });

  it('every decision takes the parent row’s lock', async () => {
    const harness = build();
    playing(harness);
    harness.store.locks = 0;

    await harness.service.commit({
      gameId: GAME_ID,
      userId: CHALLENGER,
      commit: rpsCommitHash('rock', NONCE),
      now: INSIDE,
    });
    expect(harness.store.locks).toBe(1);
  });
});

describe('a cycle resolves when the second reveal lands', () => {
  it('both picked: the winner scores and the next window opens', async () => {
    const harness = build();
    playing(harness);

    await play(harness, CHALLENGER, 'rock');
    const second = await play(harness, CHALLENGEE, 'scissors');

    expect(second.resolved).toBe(true);
    expect(harness.store.games.get(GAME_ID)?.score).toEqual({ challenger: 1, challengee: 0 });
    // Best of three, so the match is not over and cycle 2 is open.
    expect(harness.store.games.get(GAME_ID)?.currentCycle).toBe(2);
    expect(harness.store.games.get(GAME_ID)?.state).toBe('InProgress');
  });

  it('a draw replays: nobody scores and a new cycle opens', async () => {
    const harness = build();
    playing(harness);

    await play(harness, CHALLENGER, 'paper');
    await play(harness, CHALLENGEE, 'paper');

    expect(harness.store.games.get(GAME_ID)?.score).toEqual({ challenger: 0, challengee: 0 });
    expect(harness.store.games.get(GAME_ID)?.currentCycle).toBe(2);
  });

  it('two wins take the match, bind the cost share and finish the game (RPS-5)', async () => {
    const harness = build();
    playing(harness);

    await play(harness, CHALLENGER, 'rock');
    await play(harness, CHALLENGEE, 'scissors');
    await play(harness, CHALLENGER, 'rock', INSIDE);
    await play(harness, CHALLENGEE, 'scissors', INSIDE);

    const game = harness.store.games.get(GAME_ID);
    expect(game?.state).toBe('Finished');
    expect(game?.winnerId).toBe(CHALLENGER);
    expect(game?.forfeitedBy).toBeNull();
    expect(harness.binding.bound).toEqual([
      { eventId: EVENT_ID, winnerUserId: CHALLENGER, loserUserId: CHALLENGEE },
    ]);
    expect(harness.log.kinds()).toContain('match_decided');
    expect(harness.events.result).toHaveBeenCalled();
    // TASK-211: the result asks the loser, so nothing is confirmed or announced
    // yet; the question's expiry is scheduled once, after commit.
    expect(harness.binding.announced).toEqual([]);
    expect(harness.binding.scheduled).toEqual([{ eventId: EVENT_ID, answerBy: ANSWER_BY }]);
    // The deadline mirror is cleared: there is nothing left to close.
    expect(harness.redis.values.has(`rps:deadline:${GAME_ID}`)).toBe(false);
  });
});

/**
 * The acceptance criterion's "timer job resolves with no room": nothing is
 * connected, nothing reveals, and the deadline job decides anyway.
 */
describe('the deadline job, with no room connected (PDD §9.2)', () => {
  const dueJob = { gameId: GAME_ID, cycleNo: 1, closesAt: AFTER.toISOString() };

  it('one picked, the other did not: the cycle forfeits to the picker', async () => {
    const harness = build({ lastHeartbeat: AFTER });
    playing(harness);
    await play(harness, CHALLENGER, 'rock');

    await harness.service.closeCycle(dueJob, AFTER);

    expect(harness.store.games.get(GAME_ID)?.score).toEqual({ challenger: 1, challengee: 0 });
    const cycle = await harness.store.cycle(GAME_ID, 1);
    expect((cycle?.result as { reason: string } | undefined)?.reason).toBe('forfeit');
  });

  it('a forfeit can take the whole match, and records who forfeited', async () => {
    const harness = build({ lastHeartbeat: AFTER });
    playing(harness, { score: { challenger: 1, challengee: 0 } });
    await play(harness, CHALLENGER, 'rock');

    await harness.service.closeCycle(dueJob, AFTER);

    const game = harness.store.games.get(GAME_ID);
    expect(game?.state).toBe('Finished');
    expect(game?.winnerId).toBe(CHALLENGER);
    expect(game?.forfeitedBy).toBe(CHALLENGEE);
    expect(harness.binding.bound).toHaveLength(1);
  });

  it('does nothing when the cycle already resolved — a superseded job', async () => {
    const harness = build({ lastHeartbeat: AFTER });
    playing(harness);
    await play(harness, CHALLENGER, 'rock');
    await play(harness, CHALLENGEE, 'scissors');
    const scoreBefore = harness.store.games.get(GAME_ID)?.score;

    await harness.service.closeCycle(dueJob, AFTER);

    expect(harness.store.games.get(GAME_ID)?.score).toEqual(scoreBefore);
  });

  it('does nothing when the deadline it carries is not the row’s', async () => {
    const harness = build({ lastHeartbeat: AFTER });
    playing(harness);

    await harness.service.closeCycle({ ...dueJob, closesAt: '2026-09-17T08:00:00.000Z' }, AFTER);

    expect((await harness.store.cycle(GAME_ID, 1))?.resolvedAt).toBeNull();
  });

  it('does nothing before the deadline actually passes', async () => {
    const harness = build({ lastHeartbeat: INSIDE });
    playing(harness);

    await harness.service.closeCycle(dueJob, INSIDE);

    expect((await harness.store.cycle(GAME_ID, 1))?.resolvedAt).toBeNull();
  });
});

/** Every double-no-pick policy, through the service. */
describe('neither player picks — every policy (PDD §9.1)', () => {
  const dueJob = { gameId: GAME_ID, cycleNo: 1, closesAt: AFTER.toISOString() };

  const run = async (policy: RpsDoubleNoPickPolicy) => {
    const harness = build({ config: { 'rps.double_no_pick': policy }, lastHeartbeat: AFTER });
    playing(harness);
    await harness.service.closeCycle(dueJob, AFTER);
    return harness;
  };

  it('replay: the cycle is recorded and a new window opens', async () => {
    const harness = await run('replay');

    expect((await harness.store.cycle(GAME_ID, 1))?.result).toMatchObject({
      kind: 'replay',
      reason: 'double_no_pick',
    });
    expect(harness.store.games.get(GAME_ID)?.currentCycle).toBe(2);
    expect(harness.store.games.get(GAME_ID)?.state).toBe('InProgress');
  });

  it('replay, a second time: the game cancels — "replay once, then cancel"', async () => {
    const harness = await run('replay');
    // The replayed window closes with nobody picking either.
    await harness.service.closeCycle(
      {
        gameId: GAME_ID,
        cycleNo: 2,
        closesAt: (await harness.store.cycle(GAME_ID, 2))?.closesAt.toISOString() ?? '',
      },
      new Date(AFTER.getTime() + 31 * 60_000),
    );

    expect(harness.store.games.get(GAME_ID)?.state).toBe('Cancelled');
    expect(harness.log.kinds()).toContain('cancelled');
    // Nothing was bound: nobody won, so nobody pays.
    expect(harness.binding.bound).toHaveLength(0);
  });

  it('cancel: the first double no-pick ends it', async () => {
    const harness = await run('cancel');

    expect(harness.store.games.get(GAME_ID)?.state).toBe('Cancelled');
    expect(harness.binding.bound).toHaveLength(0);
  });

  it('challengee_wins: the MATCH forfeits, and the cost share binds', async () => {
    const harness = await run('challengee_wins');

    const game = harness.store.games.get(GAME_ID);
    expect(game?.state).toBe('Finished');
    expect(game?.winnerId).toBe(CHALLENGEE);
    expect(game?.forfeitedBy).toBe(CHALLENGER);
    expect(harness.binding.bound).toEqual([
      { eventId: EVENT_ID, winnerUserId: CHALLENGEE, loserUserId: CHALLENGER },
    ]);
  });
});

/** PDD §9.2's availability rule. */
describe('the outage fallback', () => {
  it('a window closing during an outage falls back rather than forfeiting', async () => {
    /*
     * A match on a later cycle: started at 07:00, its current window closing at
     * 09:31, and nothing heard from the game server since 07:30. The grace is
     * an hour, so the outage clock — the later of the heartbeat and the start —
     * has run for two.
     *
     * The dates matter, and they say something about the design worth stating:
     * with the defaults (30-minute cycles, a 60-minute grace) the *first*
     * cycle's deadline arrives 31 minutes into a game's life and can never
     * exceed the grace. Falling back at a deadline is therefore a later-cycle
     * behaviour, and the scheduled sweep is what covers the rest.
     */
    const harness = build({ lastHeartbeat: new Date('2026-09-17T07:30:00.000Z') });
    playing(harness, { startedAt: new Date('2026-09-17T07:00:00.000Z') });
    await play(harness, CHALLENGER, 'rock');

    await harness.service.closeCycle(
      { gameId: GAME_ID, cycleNo: 1, closesAt: AFTER.toISOString() },
      AFTER,
    );

    const game = harness.store.games.get(GAME_ID);
    expect(game?.state).toBe('Fallback');
    expect(game?.fallbackReason).toBe('server_outage');
    expect(harness.binding.fallbacks).toEqual([{ eventId: EVENT_ID, reason: 'server_outage' }]);
    // Nobody was declared the winner of a window they could not play.
    expect(harness.binding.bound).toHaveLength(0);
    expect(game?.winnerId).toBeNull();
    expect(harness.log.kinds()).toContain('fallback');
    // TASK-211: the 50-50 is proposed, not confirmed — nothing is announced
    // until both say yes; the question's expiry is scheduled after commit.
    expect(harness.binding.announced).toEqual([]);
    expect(harness.binding.scheduled).toEqual([{ eventId: EVENT_ID, answerBy: ANSWER_BY }]);
  });

  it('a recent heartbeat means no outage, so the window forfeits normally', async () => {
    const harness = build({ lastHeartbeat: new Date('2026-09-17T09:29:00.000Z') });
    playing(harness);
    await play(harness, CHALLENGER, 'rock');

    await harness.service.closeCycle(
      { gameId: GAME_ID, cycleNo: 1, closesAt: AFTER.toISOString() },
      AFTER,
    );

    expect(harness.store.games.get(GAME_ID)?.state).toBe('InProgress');
    expect(harness.binding.fallbacks).toHaveLength(0);
  });

  /*
   * The case every deployment is in until P59 ships a game server: no heartbeat
   * has ever been recorded. The clock runs from the game's start, so a young
   * game is fine and an old one falls back.
   */
  it('with no heartbeat ever, the clock runs from the game’s start', async () => {
    const young = build({ lastHeartbeat: null });
    playing(young, { startedAt: T0 });
    expect(await young.service.outageExceedsGrace(young.store.games.get(GAME_ID)!, INSIDE)).toBe(
      false,
    );

    const old = build({ lastHeartbeat: null });
    playing(old, { startedAt: T0 });
    expect(
      await old.service.outageExceedsGrace(
        old.store.games.get(GAME_ID)!,
        new Date('2026-09-17T10:30:00.000Z'),
      ),
    ).toBe(true);
  });

  it('the sweep falls back every live game whose server has been away too long', async () => {
    const harness = build({ lastHeartbeat: null });
    playing(harness, { startedAt: T0 });

    const fellBack = await harness.service.sweepOutages(new Date('2026-09-17T10:30:00.000Z'));

    expect(fellBack).toBe(1);
    expect(harness.store.games.get(GAME_ID)?.state).toBe('Fallback');
  });

  it('a fallen-back game cannot un-fall-back, and a finished one cannot fall back', async () => {
    const fallen = build({ lastHeartbeat: null });
    fallen.store.seed(
      gameRow({ state: 'Fallback', fallbackReason: 'server_outage', fallbackAt: T0 }),
    );
    expect(await fallen.service.sweepOutages(new Date('2026-09-17T23:00:00.000Z'))).toBe(0);

    const finished = build({ lastHeartbeat: null });
    finished.store.seed(gameRow({ state: 'Finished', winnerId: CHALLENGER, decidedAt: T0 }));
    expect(await finished.service.sweepOutages(new Date('2026-09-17T23:00:00.000Z'))).toBe(0);
    expect(finished.binding.fallbacks).toHaveLength(0);
  });
});

describe('the immutable log records the whole match', () => {
  beforeEach(() => undefined);

  it('every commit, reveal and resolution, in order', async () => {
    const harness = build();
    playing(harness);

    await play(harness, CHALLENGER, 'rock');
    await play(harness, CHALLENGEE, 'scissors');

    expect(harness.log.kinds()).toEqual([
      'commit',
      'reveal',
      'commit',
      'reveal',
      'cycle_resolved',
      'cycle_opened',
    ]);
    // The sequence only ever increases, which is what makes a gap visible.
    const seqs = harness.log.entries.map((entry) => entry.seq);
    expect(seqs.toSorted((a, b) => a - b)).toEqual(seqs);
  });
});

describe('what the Colyseus room is told (P59, ADR-067)', () => {
  it('says whether a seat moved in the open cycle, never the hash or the pick', async () => {
    const harness = build();
    playing(harness);
    await harness.service.commit({
      gameId: GAME_ID,
      userId: CHALLENGER,
      commit: rpsCommitHash('rock', NONCE),
      now: INSIDE,
    });
    await harness.service
      .reveal({
        gameId: GAME_ID,
        userId: CHALLENGER,
        pick: 'rock',
        nonce: NONCE,
        now: INSIDE,
      })
      .catch(() => undefined);

    const view = await harness.service.roomView(GAME_ID);
    expect(RpsRoomViewSchema.parse(view)).toEqual(view);
    expect(view?.openCycle?.challenger).toEqual({ committed: true, revealed: true });
    expect(view?.openCycle?.challengee).toEqual({ committed: false, revealed: false });
    expect(view?.cycles).toEqual([]);

    const wire = JSON.stringify(view);
    expect(wire).not.toContain(rpsCommitHash('rock', NONCE));
    expect(wire).not.toContain('rock');
    expect(wire).not.toContain(NONCE);
  });

  it('shows both picks of a resolved cycle, seat-named, and the score that followed', async () => {
    const harness = build();
    playing(harness);
    await play(harness, CHALLENGER, 'paper');
    await play(harness, CHALLENGEE, 'rock');

    const view = await harness.service.roomView(GAME_ID);
    expect(view?.score).toEqual({ challenger: 1, challengee: 0 });
    expect(view?.cycles).toEqual([
      expect.objectContaining({
        cycleNo: 1,
        challengerPick: 'paper',
        challengeePick: 'rock',
        kind: 'played',
        reason: 'played',
        winner: 'challenger',
      }),
    ]);
    // The next window opened in the same transaction, and nobody has moved in it.
    expect(view?.openCycle).toEqual(
      expect.objectContaining({
        cycleNo: 2,
        challenger: { committed: false, revealed: false },
        challengee: { committed: false, revealed: false },
      }),
    );
  });

  it('names the winner by seat once the match is decided', async () => {
    const harness = build();
    playing(harness);
    await play(harness, CHALLENGER, 'rock');
    await play(harness, CHALLENGEE, 'paper');
    await play(harness, CHALLENGER, 'rock');
    await play(harness, CHALLENGEE, 'paper');

    const view = await harness.service.roomView(GAME_ID);
    expect(view?.state).toBe('Finished');
    expect(view?.winner).toBe('challengee');
    expect(view?.forfeitedBy).toBeNull();
    expect(view?.openCycle).toBeNull();
    expect(view?.decidedAt).not.toBeNull();
  });

  it('is undefined for a game that does not exist', async () => {
    expect(await build().service.roomView(GAME_ID)).toBeUndefined();
  });

  /*
   * P84c's read gate. The line survives in the column whatever the flag says —
   * an incident control that destroyed a column would be irreversible — so
   * what the switch changes is whether the room is told about it.
   */
  describe('the trash-talk line (P84c)', () => {
    const resolved = (harness: ReturnType<typeof build>, banter: string | null) => {
      harness.store.seed(gameRow({ state: 'InProgress', currentCycle: 2 }));
      harness.store.seedCycle({
        gameId: GAME_ID,
        cycleNo: 1,
        resolvedAt: T0,
        result: { kind: 'played', reason: 'played', winner: 'challenger' },
        banter,
        banterAt: banter === null ? null : T0,
      } as never);
    };

    it('is carried while the flag is on', async () => {
      const harness = build({ trashTalk: true });
      resolved(harness, 'Rock, meet paper.');

      expect((await harness.service.roomView(GAME_ID))?.cycles[0]?.banter).toBe(
        'Rock, meet paper.',
      );
    });

    it('is withheld while the flag is off, whatever is stored', async () => {
      const harness = build();
      resolved(harness, 'Rock, meet paper.');

      expect((await harness.service.roomView(GAME_ID))?.cycles[0]?.banter).toBeNull();
      // The row survives: turning it back on brings the line back.
      expect(harness.store.cycles[0]?.banter).toBe('Rock, meet paper.');
    });

    it('is null for a cycle nobody wrote one for', async () => {
      const harness = build({ trashTalk: true });
      resolved(harness, null);

      expect((await harness.service.roomView(GAME_ID))?.cycles[0]?.banter).toBeNull();
    });
  });
});

describe('countdown reminders are cancelled on commit (RPS-4, PDD §9.2)', () => {
  it("a commit removes that seat's reminders and leaves the opponent's", async () => {
    const harness = build();
    await harness.service.create(
      { eventId: EVENT_ID, challengerId: CHALLENGER, challengeeId: CHALLENGEE },
      T0,
    );

    await harness.service.commit({
      gameId: GAME_ID,
      userId: CHALLENGER,
      commit: rpsCommitHash('rock', NONCE),
      now: INSIDE,
    });

    const scheduled = harness.queues.added.filter((job) => job.name === 'cycle-reminder');
    const ids = (seat: string) =>
      scheduled
        .filter((job) => (job.data as { seat: string }).seat === seat)
        .map((job) => jobIdFor((job.options as { idempotencyKey: string }).idempotencyKey))
        .toSorted();

    expect(harness.queues.removed.toSorted()).toEqual(ids('challenger'));
    for (const id of ids('challengee')) expect(harness.queues.removed).not.toContain(id);
    expect(harness.metrics.values('reminder')).toContain('cancelled');
  });

  it('a refused commit cancels nothing', async () => {
    const harness = build();
    playing(harness);

    await expect(
      harness.service.commit({
        gameId: GAME_ID,
        userId: CHALLENGER,
        commit: rpsCommitHash('rock', NONCE),
        now: AFTER,
      }),
    ).rejects.toBeInstanceOf(GameRefusedError);
    expect(harness.queues.removed).toEqual([]);
  });

  it('a removal that fails does not fail the commit', async () => {
    const harness = build();
    playing(harness);
    harness.queues.queueFor.mockImplementation(() => {
      throw new Error('redis down');
    });

    await expect(
      harness.service.commit({
        gameId: GAME_ID,
        userId: CHALLENGER,
        commit: rpsCommitHash('rock', NONCE),
        now: INSIDE,
      }),
    ).resolves.toEqual({ cycleNo: 1, bothCommitted: false });
  });

  it('the next window schedules its own reminders and is announced', async () => {
    const harness = build();
    playing(harness);
    await play(harness, CHALLENGER, 'rock');
    await play(harness, CHALLENGEE, 'scissors');

    const second = harness.queues.added.filter(
      (job) => job.name === 'cycle-reminder' && (job.data as { cycleNo: number }).cycleNo === 2,
    );
    expect(second).toHaveLength(4);
    expect(harness.events.cycleOpened).toHaveBeenLastCalledWith(
      expect.objectContaining({ score: { challenger: 1, challengee: 0 } }),
      2,
      expect.any(Date),
      { notify: true, now: INSIDE },
    );
  });
});

describe('what the game module counts (PDD §17 Game row)', () => {
  it('a played cycle, a decided match', async () => {
    const harness = build();
    playing(harness, { score: { challenger: 1, challengee: 0 } });
    await play(harness, CHALLENGER, 'rock');
    await play(harness, CHALLENGEE, 'scissors');

    expect(harness.metrics.values('cycle')).toEqual(['played']);
    expect(harness.metrics.values('match')).toEqual(['decided']);
  });

  it('the deadline job records how late it ran, and a forfeit ending', async () => {
    const harness = build({ lastHeartbeat: INSIDE });
    playing(harness, { score: { challenger: 1, challengee: 0 } });
    await harness.service.commit({
      gameId: GAME_ID,
      userId: CHALLENGER,
      commit: rpsCommitHash('rock', NONCE),
      now: INSIDE,
    });
    await harness.service.reveal({
      gameId: GAME_ID,
      userId: CHALLENGER,
      pick: 'rock',
      nonce: NONCE,
      now: INSIDE,
    });

    await harness.service.closeCycle(
      { gameId: GAME_ID, cycleNo: 1, closesAt: AFTER.toISOString() },
      new Date(AFTER.getTime() + 4_000),
    );

    expect(harness.metrics.values('cycle')).toEqual(['forfeit']);
    expect(harness.metrics.values('match')).toEqual(['forfeit']);
    expect(harness.metrics.values('lag')).toEqual([[4, 'decided']]);
  });

  it('a fallback', async () => {
    const harness = build({ lastHeartbeat: null });
    playing(harness, { startedAt: new Date('2026-09-17T07:00:00.000Z') });

    await harness.service.sweepOutages(INSIDE);

    expect(harness.metrics.values('fallback')).toEqual(['server_outage']);
  });
});

/*
 * P60's burst run: a notification composed inside a transaction reads the
 * event's title through a second pooled connection, and a hundred such
 * transactions starved a twenty-connection pool. So nothing is announced, and
 * no reminder scheduled, while the game's transaction is open.
 */
describe('announcements run after the transaction commits (ADR-068 §2)', () => {
  function instrumented() {
    const harness = build();
    let open = false;
    const original = harness.store.transaction.bind(harness.store);
    harness.store.transaction = async (work) => {
      open = true;
      try {
        return await original(work);
      } finally {
        open = false;
      }
    };
    const seen: { what: string; inside: boolean }[] = [];
    const note = (what: string) => async (): Promise<undefined> => {
      seen.push({ what, inside: open });
      return undefined;
    };
    harness.events.cycleOpened.mockImplementation(note('cycleOpened'));
    harness.events.result.mockImplementation(note('result'));
    harness.events.fellBack.mockImplementation(note('fellBack'));
    harness.events.created.mockImplementation(note('created'));
    const add = harness.queues.add.getMockImplementation();
    harness.queues.add.mockImplementation(async (queue, name, data, options) => {
      if (name === 'cycle-reminder') seen.push({ what: 'reminder', inside: open });
      return add?.(queue, name, data, options) as never;
    });
    return { harness, seen };
  }

  it('opening, deciding and falling back announce nothing inside the transaction', async () => {
    const { harness, seen } = instrumented();
    await harness.service.create(
      { eventId: EVENT_ID, challengerId: CHALLENGER, challengeeId: CHALLENGEE },
      T0,
    );
    await play(harness, CHALLENGER, 'rock');
    await play(harness, CHALLENGEE, 'scissors');
    harness.heartbeat.lastSeen = null;
    await harness.service.sweepOutages(new Date('2026-09-17T11:00:00.000Z'));

    expect(seen.map((entry) => entry.what)).toEqual(
      expect.arrayContaining(['cycleOpened', 'reminder', 'created', 'fellBack']),
    );
    expect(seen.filter((entry) => entry.inside)).toEqual([]);
  });

  it('a transaction that throws announces nothing at all', async () => {
    const { harness, seen } = instrumented();
    harness.store.seed(gameRow());
    harness.store.insertCycle = async () => {
      throw new Error('constraint violated');
    };

    await expect(harness.service.start(GAME_ID, T0)).rejects.toThrow('constraint violated');
    expect(seen).toEqual([]);
  });
});
