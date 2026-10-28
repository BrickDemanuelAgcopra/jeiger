/**
 * `GameService` at its edges (`RPS-3`, `RPS-6`; PDD §9.1, §9.2; P58, P60).
 *
 * `game.service.test.ts` plays matches. This file pins what a match looks like
 * when something around it is missing or failing, because each of these is a
 * case a release could break without any played match noticing:
 *
 *  - a player's cycle view is **seat-relative** and never carries the other
 *    seat's commit;
 *  - a move against a game that is not being played, or has no open window,
 *    is refused with a reason that says which;
 *  - `start` opens the next window only when the current one has resolved, and
 *    leaves a finished game alone;
 *  - an after-commit effect, a deadline mirror or a close job that fails never
 *    turns a committed decision into a 500;
 *  - a log sequence the database cannot allocate is **refused**, not guessed.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { rpsCommitHash } from '@jeiger/contracts/crypto';

import { GameEvents } from '../../../src/modules/game/game.events.js';
import { RpsBanterService } from '../../../src/modules/game/banter/rps-banter.service.js';
import { GameRefusedError, GameService } from '../../../src/modules/game/game.service.js';
import { RpsGameLogService } from '../../../src/modules/game/rps-game-log.service.js';
import { RpsGameStore } from '../../../src/modules/game/rps-game.store.js';
import { GameHeartbeatService } from '../../../src/modules/game/outage/game-heartbeat.service.js';
import { RpsReminders } from '../../../src/modules/game/reminders/rps-reminders.service.js';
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

const NONCE = 'b'.repeat(64);
const T0 = new Date('2026-09-17T09:00:00.000Z');
const INSIDE = new Date('2026-09-17T09:01:00.000Z');
const AFTER = new Date('2026-09-17T09:31:00.000Z');

function build(options: { readonly lastHeartbeat?: Date | null } = {}) {
  const store = new FakeRpsGameStore();
  const log = new FakeRpsGameLog();
  const queues = new FakeQueues();
  const events = new FakeGameEvents();
  const binding = new FakeRpsBinding();
  const heartbeat = new FakeHeartbeat();
  heartbeat.lastSeen = options.lastHeartbeat ?? null;
  const redis = fakeRedisKv();
  const config = fakeGameConfig();
  const metrics = new FakeGameMetrics();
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
      { isOn: async (): Promise<boolean> => false } as never,
      null,
    ),
  );
  return { service, store, log, queues, events, binding, heartbeat, redis, metrics };
}

type Harness = ReturnType<typeof build>;

function playing(harness: Harness, overrides = {}, closesAt = AFTER) {
  harness.store.seed(
    gameRow({ state: 'InProgress', currentCycle: 1, startedAt: T0, ...overrides }),
  );
  return harness.store.seedCycle({ gameId: GAME_ID, cycleNo: 1, opensAt: T0, closesAt });
}

async function refusal(promise: Promise<unknown>): Promise<GameRefusedError> {
  const error = await promise.then(
    () => null,
    (caught: unknown) => caught,
  );
  expect(error).toBeInstanceOf(GameRefusedError);
  return error as GameRefusedError;
}

afterEach(() => {
  vi.useRealTimers();
});

describe('a cycle as one player’s screen reads it', () => {
  it('is undefined for a cycle that does not exist', async () => {
    const harness = build();
    playing(harness);
    const game = (await harness.service.byId(GAME_ID))!;
    expect(await harness.service.cycleView(game, 'challenger', 7)).toBeUndefined();
  });

  it('reports only the caller’s own seat, and no result while the window is open', async () => {
    const harness = build();
    playing(harness);
    await harness.service.commit({
      gameId: GAME_ID,
      userId: CHALLENGER,
      commit: rpsCommitHash('rock', NONCE),
      now: INSIDE,
    });
    const game = (await harness.service.byId(GAME_ID))!;

    const mine = await harness.service.cycleView(game, 'challenger', 1);
    const theirs = await harness.service.cycleView(game, 'challengee', 1);

    expect(mine).toEqual({
      cycleNo: 1,
      opensAt: T0.toISOString(),
      closesAt: AFTER.toISOString(),
      committed: true,
      revealed: false,
    });
    // The challengee is told nothing about the challenger's seal.
    expect(theirs).toMatchObject({ committed: false, revealed: false });
    expect(theirs).not.toHaveProperty('result');
    expect(JSON.stringify(theirs)).not.toContain(rpsCommitHash('rock', NONCE));
  });

  it('carries the result once the cycle has resolved', async () => {
    const harness = build();
    const cycle = playing(harness);
    Object.assign(cycle, {
      p2Commit: 'x',
      p2Reveal: 'paper',
      result: { kind: 'forfeit', winner: 'challengee', reason: 'no_pick' },
      resolvedAt: AFTER,
    });
    const game = (await harness.service.byId(GAME_ID))!;

    expect(await harness.service.cycleView(game, 'challengee', 1)).toMatchObject({
      committed: true,
      revealed: true,
      result: { kind: 'forfeit', winner: 'challengee' },
    });
  });
});

describe('moves the game cannot take', () => {
  it('refuses a move on a game that is not being played', async () => {
    const harness = build();
    harness.store.seed(gameRow({ state: 'Finished', currentCycle: 3 }));

    const error = await refusal(
      harness.service.commit({ gameId: GAME_ID, userId: CHALLENGER, commit: 'c', now: INSIDE }),
    );
    expect(error.reason).toBe('not_in_progress');
  });

  it('refuses a move when no window has ever been opened', async () => {
    const harness = build();
    harness.store.seed(gameRow({ state: 'InProgress', currentCycle: 0 }));

    const error = await refusal(
      harness.service.reveal({
        gameId: GAME_ID,
        userId: CHALLENGEE,
        pick: 'rock',
        nonce: NONCE,
        now: INSIDE,
      }),
    );
    expect(error.reason).toBe('no_open_cycle');
  });

  it('refuses a move when the current cycle row is missing or already resolved', async () => {
    const missing = build();
    missing.store.seed(gameRow({ state: 'InProgress', currentCycle: 2 }));
    expect(
      (
        await refusal(
          missing.service.commit({
            gameId: GAME_ID,
            userId: CHALLENGER,
            commit: 'c',
            now: INSIDE,
          }),
        )
      ).reason,
    ).toBe('no_open_cycle');

    const resolved = build();
    const cycle = playing(resolved);
    cycle.resolvedAt = INSIDE;
    expect(
      (
        await refusal(
          resolved.service.commit({
            gameId: GAME_ID,
            userId: CHALLENGER,
            commit: 'c',
            now: INSIDE,
          }),
        )
      ).reason,
    ).toBe('no_open_cycle');
  });

  it('reads the clock itself when the caller passes none', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(INSIDE);
    const harness = build();
    playing(harness);

    await harness.service.commit({
      gameId: GAME_ID,
      userId: CHALLENGER,
      commit: rpsCommitHash('scissors', NONCE),
    });
    const revealed = await harness.service.reveal({
      gameId: GAME_ID,
      userId: CHALLENGER,
      pick: 'scissors',
      nonce: NONCE,
    });
    expect(revealed).toEqual({ cycleNo: 1, resolved: false });

    // After the deadline, the same call with no clock is a late move.
    vi.setSystemTime(AFTER);
    const late = await refusal(
      harness.service.commit({ gameId: GAME_ID, userId: CHALLENGEE, commit: 'c' }),
    );
    expect(late.reason).toBe('window_closed');
  });
});

describe('start', () => {
  it('is undefined for a game that does not exist', async () => {
    const harness = build();
    expect(await harness.service.start(GAME_ID, T0)).toBeUndefined();
  });

  it('leaves a finished game exactly as it is', async () => {
    const harness = build();
    harness.store.seed(gameRow({ state: 'Finished', currentCycle: 3 }));

    const game = await harness.service.start(GAME_ID, T0);
    expect(game?.state).toBe('Finished');
    expect(harness.store.cycles).toHaveLength(0);
    expect(harness.queues.added).toHaveLength(0);
  });

  it('opens the next window when the current one has resolved but nothing opened another', async () => {
    const harness = build();
    const cycle = playing(harness);
    cycle.resolvedAt = INSIDE;

    const game = await harness.service.start(GAME_ID, INSIDE);

    expect(game).toMatchObject({ state: 'InProgress', currentCycle: 2 });
    expect(harness.store.cycles.map((row) => row.cycleNo)).toEqual([1, 2]);
  });
});

describe('creating when the lock read comes back empty', () => {
  it('opens cycle 1 on the row it just inserted', async () => {
    const harness = build();
    vi.spyOn(harness.store, 'lockGame').mockResolvedValue(undefined);

    const game = await harness.service.create(
      { eventId: EVENT_ID, challengerId: CHALLENGER, challengeeId: CHALLENGEE },
      T0,
    );

    expect(game).toMatchObject({ id: GAME_ID, state: 'InProgress', currentCycle: 1 });
    expect(harness.log.kinds()).toContain('game_created');
  });
});

describe('the deadline job on a game that has moved on', () => {
  it('does nothing for a game that no longer exists, or has finished', async () => {
    const harness = build();
    const job = { gameId: GAME_ID, cycleNo: 1, closesAt: AFTER.toISOString() };
    await harness.service.closeCycle(job, AFTER);
    expect(harness.log.entries).toHaveLength(0);

    harness.store.seed(gameRow({ state: 'Finished', currentCycle: 1 }));
    harness.store.seedCycle({ gameId: GAME_ID, cycleNo: 1, closesAt: AFTER });
    await harness.service.closeCycle(job, AFTER);
    expect(harness.log.entries).toHaveLength(0);
    expect(harness.binding.bound).toHaveLength(0);
  });
});

describe('outages', () => {
  it('measures a never-started game from when it was created', async () => {
    const harness = build();
    const created = new Date('2026-09-17T09:00:00.000Z');
    const game = gameRow({ state: 'Created', startedAt: null, createdAt: created });

    expect(await harness.service.outageExceedsGrace(game, new Date('2026-09-17T09:59:00Z'))).toBe(
      false,
    );
    expect(await harness.service.outageExceedsGrace(game, new Date('2026-09-17T10:00:00Z'))).toBe(
      true,
    );
  });

  it('refuses to fall back a game that has already finished', async () => {
    const harness = build();
    const game = harness.store.seed(gameRow({ state: 'Finished' }));

    expect(
      await harness.service.fallBack(game, 'server_outage', harness.store.manager, AFTER),
    ).toBe(false);
    expect(harness.binding.fallbacks).toHaveLength(0);
  });

  it('runs its announcements at once for a caller that owns the transaction', async () => {
    const harness = build();
    const game = harness.store.seed(gameRow({ state: 'InProgress', startedAt: T0 }));

    await harness.service.fallBack(game, 'server_outage', harness.store.manager, AFTER);

    // Not queued behind a commit this service never opened. TASK-211: the
    // 50/50 is asked of both, so it schedules the question's expiry, not a
    // confirmation.
    expect(harness.events.fellBack).toHaveBeenCalledTimes(1);
    expect(harness.binding.scheduled).toEqual([{ eventId: EVENT_ID, answerBy: ANSWER_BY }]);
    expect(harness.binding.announced).toEqual([]);
    expect(harness.metrics.values('fallback')).toEqual(['server_outage']);
  });

  it('does not announce a confirmation the binding did not apply', async () => {
    const harness = build();
    harness.binding.fallBackToFiftyFifty.mockResolvedValueOnce({
      state: 'Confirmed',
      applied: false,
    });
    const game = harness.store.seed(gameRow({ state: 'InProgress', startedAt: T0 }));

    expect(
      await harness.service.fallBack(game, 'server_outage', harness.store.manager, AFTER),
    ).toBe(true);
    expect(harness.binding.announced).toEqual([]);
    expect(harness.binding.scheduled).toEqual([]);
  });

  it('refuses to guess a log sequence when the game row cannot be bumped', async () => {
    const harness = build();
    // Never seeded: the sequence UPDATE touches no row.
    const ghost = gameRow({ state: 'InProgress', startedAt: T0 });

    await expect(
      harness.service.fallBack(ghost, 'server_outage', harness.store.manager, AFTER),
    ).rejects.toThrow(`cannot allocate a log sequence for game ${GAME_ID}`);
    expect(harness.log.entries).toHaveLength(0);
  });

  it('sweeps only games past the grace, and skips one that vanished before its lock', async () => {
    const harness = build({ lastHeartbeat: new Date('2026-09-17T11:30:00.000Z') });
    harness.store.seed(gameRow({ state: 'InProgress', startedAt: T0 }));

    // A heartbeat thirty minutes ago: inside the sixty-minute grace.
    expect(await harness.service.sweepOutages(new Date('2026-09-17T12:00:00.000Z'))).toBe(0);

    vi.spyOn(harness.store, 'lockGame').mockResolvedValue(undefined);
    expect(await harness.service.sweepOutages(new Date('2026-09-17T13:00:00.000Z'))).toBe(0);
    expect(harness.binding.fallbacks).toHaveLength(0);
  });
});

describe('failures around a committed decision', () => {
  it('logs and swallows an after-commit effect that throws, whatever it throws', async () => {
    const harness = build();
    playing(harness);
    const cycle = harness.store.cycles[0]!;
    cycle.resolvedAt = INSIDE;
    harness.events.cycleOpened.mockRejectedValueOnce(new Error('bus down'));

    expect(await harness.service.start(GAME_ID, INSIDE)).toMatchObject({ currentCycle: 2 });

    harness.store.cycles[1]!.resolvedAt = INSIDE;
    harness.events.cycleOpened.mockImplementationOnce(() => Promise.reject('plain string'));
    expect(await harness.service.start(GAME_ID, INSIDE)).toMatchObject({ currentCycle: 3 });
  });

  it('opens the window even when the deadline mirror rejects with a non-Error', async () => {
    const harness = build();
    harness.redis.set.mockImplementationOnce(() => Promise.reject('READONLY'));
    playing(harness);
    harness.store.cycles[0]!.resolvedAt = INSIDE;

    expect(await harness.service.start(GAME_ID, INSIDE)).toMatchObject({ currentCycle: 2 });
  });

  it('opens the window even when its close job cannot be scheduled', async () => {
    const harness = build();
    playing(harness);
    harness.store.cycles[0]!.resolvedAt = INSIDE;
    harness.queues.add.mockRejectedValueOnce(new Error('queue down'));

    expect(await harness.service.start(GAME_ID, INSIDE)).toMatchObject({ currentCycle: 2 });

    harness.store.cycles[1]!.resolvedAt = INSIDE;
    harness.queues.add.mockImplementationOnce(() => Promise.reject('queue down'));
    expect(await harness.service.start(GAME_ID, INSIDE)).toMatchObject({ currentCycle: 3 });
  });
});
