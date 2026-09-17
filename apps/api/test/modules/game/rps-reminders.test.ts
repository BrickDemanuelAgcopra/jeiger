/**
 * `RpsReminders` — `RPS-4`'s countdown reminders and PDD §9.2's "cancelled when
 * a pick is committed" (P60).
 *
 * The scheduling and the removal on commit are exercised through the real
 * `GameService` in `game.service.test.ts`. This suite is the half that is the
 * actual guarantee: **delivery re-checks** everything a removal could have
 * missed, under the lock a commit takes, and sends nothing for a reminder that
 * is no longer true.
 */

import { describe, expect, it, vi } from 'vitest';

import type { GameEvents } from '../../../src/modules/game/game.events.js';
import { GameForfeitProcessor } from '../../../src/modules/game/game-forfeit.processor.js';
import {
  CYCLE_REMINDER_JOB,
  reminderKey,
  type CycleReminderJob,
} from '../../../src/modules/game/game.jobs.js';
import type { GameService } from '../../../src/modules/game/game.service.js';
import { RpsReminders } from '../../../src/modules/game/reminders/rps-reminders.service.js';
import type { RpsGameStore } from '../../../src/modules/game/rps-game.store.js';
import {
  FakeGameEvents,
  FakeGameMetrics,
  FakeQueues,
  FakeRpsGameStore,
  fakeGameConfig,
  GAME_ID,
  gameRow,
} from './support/game-fakes.js';

const OPENS = new Date('2026-09-17T09:00:00.000Z');
const CLOSES = new Date('2026-09-17T09:30:00.000Z');
/** T-10. */
const DUE = new Date('2026-09-17T09:20:00.000Z');

const job = (overrides: Partial<CycleReminderJob> = {}): CycleReminderJob => ({
  gameId: GAME_ID,
  cycleNo: 1,
  closesAt: CLOSES.toISOString(),
  offsetMinutes: 10,
  seat: 'challengee',
  ...overrides,
});

function build(config: Record<string, unknown> = {}) {
  const store = new FakeRpsGameStore();
  const queues = new FakeQueues();
  const events = new FakeGameEvents();
  const metrics = new FakeGameMetrics();
  const reminders = new RpsReminders(
    store as unknown as RpsGameStore,
    queues as never,
    fakeGameConfig(config) as never,
    events as unknown as GameEvents,
    metrics as never,
  );
  return { store, queues, events, metrics, reminders };
}

/** A game in cycle 1, with whatever the cycle row should say. */
function inCycle(
  harness: ReturnType<typeof build>,
  cycle: Record<string, unknown> = {},
  game: Record<string, unknown> = {},
) {
  harness.store.seed(gameRow({ state: 'InProgress', currentCycle: 1, ...game }));
  harness.store.seedCycle({
    gameId: GAME_ID,
    cycleNo: 1,
    opensAt: OPENS,
    closesAt: CLOSES,
    ...cycle,
  });
}

describe('delivery sends a reminder only while it is true', () => {
  it('sends to the seat that has not committed, with the minutes really left', async () => {
    const harness = build();
    inCycle(harness);

    const late = new Date(DUE.getTime() + 90_000); // ran 90 s late: 8.5 min left
    await expect(harness.reminders.deliver(job(), late)).resolves.toBe('sent');

    expect(harness.store.locks).toBe(1);
    expect(harness.events.countdown).toHaveBeenCalledWith(
      expect.objectContaining({ id: GAME_ID }),
      { seat: 'challengee', cycleNo: 1, minutesLeft: 9, idempotencyKey: reminderKey(job()) },
    );
    expect(harness.metrics.values('reminder')).toEqual(['sent']);
  });

  it.each([
    ['challenger', { p1Commit: 'c'.repeat(64) }],
    ['challengee', { p2Commit: 'c'.repeat(64) }],
  ] as const)('skips the %s once they have committed', async (seat, cycle) => {
    const harness = build();
    inCycle(harness, cycle);

    await expect(harness.reminders.deliver(job({ seat }), DUE)).resolves.toBe('skipped_committed');
    expect(harness.events.countdown).not.toHaveBeenCalled();
  });

  it('still reminds the opponent of a player who committed', async () => {
    const harness = build();
    inCycle(harness, { p1Commit: 'c'.repeat(64) });

    await expect(harness.reminders.deliver(job({ seat: 'challengee' }), DUE)).resolves.toBe('sent');
  });

  it.each([
    ['the game is gone', (h: ReturnType<typeof build>) => h.store.games.clear()],
    [
      'the game is finished',
      (h: ReturnType<typeof build>) =>
        h.store.games.set(GAME_ID, gameRow({ state: 'Finished', currentCycle: 1 })),
    ],
    [
      'the game fell back',
      (h: ReturnType<typeof build>) =>
        h.store.games.set(GAME_ID, gameRow({ state: 'Fallback', currentCycle: 1 })),
    ],
    [
      'a later cycle is open',
      (h: ReturnType<typeof build>) =>
        h.store.games.set(GAME_ID, gameRow({ state: 'InProgress', currentCycle: 2 })),
    ],
    [
      'the cycle resolved early',
      (h: ReturnType<typeof build>) =>
        Object.assign(h.store.cycles[0] ?? {}, { resolvedAt: DUE, result: { kind: 'played' } }),
    ],
    [
      'the window was replaced',
      (h: ReturnType<typeof build>) =>
        Object.assign(h.store.cycles[0] ?? {}, { closesAt: new Date('2026-09-17T10:00:00.000Z') }),
    ],
  ])('skips as stale when %s', async (_label, mutate) => {
    const harness = build();
    inCycle(harness);
    mutate(harness);

    await expect(harness.reminders.deliver(job(), DUE)).resolves.toBe('skipped_stale');
    expect(harness.events.countdown).not.toHaveBeenCalled();
    expect(harness.metrics.values('reminder')).toEqual(['skipped_stale']);
  });

  it('skips as stale when it runs after the window closed', async () => {
    const harness = build();
    inCycle(harness);

    await expect(harness.reminders.deliver(job(), CLOSES)).resolves.toBe('skipped_stale');
  });
});

describe('scheduling and cancelling', () => {
  it('schedules nothing, and counts nothing, when rps.reminders is empty', async () => {
    const harness = build({ 'rps.reminders': [] });

    await expect(
      harness.reminders.schedule({
        game: { id: GAME_ID },
        cycleNo: 1,
        opensAt: OPENS,
        closesAt: CLOSES,
        now: OPENS,
      }),
    ).resolves.toBe(0);
    expect(harness.queues.added).toEqual([]);
  });

  it('a queue that refuses scheduling costs the reminders, never the window', async () => {
    const harness = build();
    harness.queues.add.mockRejectedValueOnce(new Error('redis down'));

    await expect(
      harness.reminders.schedule({
        game: { id: GAME_ID },
        cycleNo: 1,
        opensAt: OPENS,
        closesAt: CLOSES,
        now: OPENS,
      }),
    ).resolves.toBe(0);
  });

  it('computes the same keys it scheduled, for every configured offset', async () => {
    const harness = build({ 'rps.reminders': [10, 1, 10] });
    await harness.reminders.schedule({
      game: { id: GAME_ID },
      cycleNo: 1,
      opensAt: OPENS,
      closesAt: CLOSES,
      now: OPENS,
    });

    await harness.reminders.cancelFor({
      gameId: GAME_ID,
      cycleNo: 1,
      closesAt: CLOSES,
      seat: 'challenger',
    });

    expect(harness.queues.removed).toHaveLength(2);
    expect(harness.metrics.counted).toContainEqual({
      name: 'reminder',
      value: 'cancelled',
      count: 2,
    });
  });
});

describe('GameForfeitProcessor routes a reminder', () => {
  it('delivers a cycle-reminder job and still fails a name it does not know', async () => {
    const deliver = vi.fn(async () => 'sent' as const);
    const processor = new GameForfeitProcessor(
      {} as never,
      {} as unknown as GameService,
      { deliver } as unknown as RpsReminders,
    );
    const handle = (processor as unknown as { handle: (j: unknown) => Promise<void> }).handle.bind(
      processor,
    );

    await handle({ name: CYCLE_REMINDER_JOB, data: job(), id: 'j1' });
    expect(deliver).toHaveBeenCalledWith(job());

    await expect(handle({ name: 'something-else', data: undefined })).rejects.toThrow(
      /unknown job name/u,
    );
  });
});
