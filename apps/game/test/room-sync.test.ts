/**
 * `RoomSync` — when a room looks, and what it announces (P59, ADR-067).
 *
 * Timers are a fake clock, so the deadline path — PDD §9.2's "the job decides,
 * the room goes and sees" — runs without waiting thirty minutes.
 */

import type { RpsRoomView } from '@jeiger/contracts';
import { describe, expect, it, vi } from 'vitest';

import {
  closesAtWhenOpen,
  DEADLINE_BACKOFF_MS,
  DEADLINE_SLACK_MS,
  RETRY_BACKOFF_MS,
  RoomSync,
  viewEvents,
  type SyncTimers,
} from '../src/rooms/room-sync.js';

const GAME = '0b7c3a52-7d4e-4d1c-9f7a-2d7b1c0e5a11';
const T0 = Date.parse('2026-09-17T10:00:00.000Z');

function view(overrides: Partial<RpsRoomView> = {}): RpsRoomView {
  return {
    gameId: GAME,
    eventId: '5f2d0a44-8a3b-4c61-b2b7-9e6f4c3d2a10',
    state: 'InProgress',
    bestOf: 3,
    score: { challenger: 0, challengee: 0 },
    openCycle: {
      cycleNo: 1,
      opensAt: new Date(T0).toISOString(),
      closesAt: new Date(T0 + 30 * 60_000).toISOString(),
      challenger: { committed: false, revealed: false },
      challengee: { committed: false, revealed: false },
    },
    cycles: [],
    winner: null,
    forfeitedBy: null,
    fallbackReason: null,
    decidedAt: null,
    ...overrides,
  };
}

const resolvedCycle = (cycleNo: number) => ({
  cycleNo,
  challengerPick: 'rock' as const,
  challengeePick: null,
  kind: 'forfeit' as const,
  reason: 'forfeit' as const,
  winner: 'challenger' as const,
  resolvedAt: new Date(T0 + 30 * 60_000 + 800).toISOString(),
  banter: null,
});

/** A clock and a timer queue the test advances by hand. */
function fakeTimers(start = T0) {
  let now = start;
  let nextId = 1;
  const pending = new Map<number, { at: number; callback: () => void }>();
  const timers: SyncTimers = {
    now: () => now,
    setTimeout: (callback, ms) => {
      const id = nextId++;
      pending.set(id, { at: now + ms, callback });
      return id;
    },
    clearTimeout: (handle) => void pending.delete(handle as number),
  };
  return {
    timers,
    pending,
    /** Move the clock and fire whatever fell due, in order. */
    advance(ms: number) {
      now += ms;
      const due = [...pending.entries()]
        .filter(([, timer]) => timer.at <= now)
        .toSorted((a, b) => a[1].at - b[1].at);
      for (const [id, timer] of due) {
        pending.delete(id);
        timer.callback();
      }
    },
    nextDelay: () => Math.min(...[...pending.values()].map((timer) => timer.at - now)),
  };
}

describe('viewEvents', () => {
  it('announces nothing for the first view — a rebuilt room does not replay the past', () => {
    expect(viewEvents(undefined, view({ state: 'Finished', cycles: [resolvedCycle(1)] }))).toEqual(
      [],
    );
  });

  it('announces each newly resolved cycle once', () => {
    const before = view({ cycles: [resolvedCycle(1)] });
    const after = view({ cycles: [resolvedCycle(1), resolvedCycle(2)] });
    expect(viewEvents(before, after)).toEqual([
      { type: 'cycle_resolved', cycle: resolvedCycle(2) },
    ]);
    expect(viewEvents(after, after)).toEqual([]);
  });

  it('announces the end of the match exactly once, by kind', () => {
    const live = view();
    expect(
      viewEvents(
        live,
        view({
          state: 'Finished',
          winner: 'challengee',
          forfeitedBy: 'challenger',
          openCycle: null,
        }),
      ),
    ).toEqual([{ type: 'match_decided', winner: 'challengee', forfeitedBy: 'challenger' }]);
    expect(viewEvents(live, view({ state: 'Cancelled', openCycle: null }))).toEqual([
      { type: 'cancelled' },
    ]);
    expect(
      viewEvents(
        live,
        view({ state: 'Fallback', fallbackReason: 'server_outage', openCycle: null }),
      ),
    ).toEqual([{ type: 'fallback', reason: 'server_outage' }]);
    const finished = view({ state: 'Finished', openCycle: null });
    expect(viewEvents(finished, finished)).toEqual([]);
  });
});

describe('closesAtWhenOpen', () => {
  it('is the deadline only if the previous view saw that cycle open', () => {
    const previous = view();
    expect(closesAtWhenOpen(previous, 1)).toBe(previous.openCycle?.closesAt);
    expect(closesAtWhenOpen(previous, 2)).toBeUndefined();
    expect(closesAtWhenOpen(undefined, 1)).toBeUndefined();
  });
});

describe('RoomSync', () => {
  it('looks at closes_at + slack, then backs off until the job has resolved the window', async () => {
    const clock = fakeTimers();
    const views: RpsRoomView[] = [view()];
    const read = vi.fn(async () => views.at(-1));
    const sync = new RoomSync({
      gameId: GAME,
      read,
      onView: vi.fn(),
      onError: vi.fn(),
      pollMs: 60 * 60_000,
      timers: clock.timers,
    });

    await sync.refresh('create');
    expect(read).toHaveBeenCalledTimes(1);
    expect(clock.nextDelay()).toBe(30 * 60_000 + DEADLINE_SLACK_MS);

    // The deadline passes; the job has not run yet, so the window is still open.
    clock.advance(30 * 60_000 + DEADLINE_SLACK_MS);
    await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(2));
    expect(clock.nextDelay()).toBe(DEADLINE_BACKOFF_MS[0]);

    clock.advance(DEADLINE_BACKOFF_MS[0]);
    await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(3));
    expect(clock.nextDelay()).toBe(DEADLINE_BACKOFF_MS[1]);

    // The job ran: the window is resolved and the next one is open.
    views.push(
      view({
        cycles: [resolvedCycle(1)],
        openCycle: {
          ...view().openCycle!,
          cycleNo: 2,
          closesAt: new Date(T0 + 62 * 60_000).toISOString(),
        },
      }),
    );
    clock.advance(DEADLINE_BACKOFF_MS[1]);
    await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(4));
    // A new window resets the backoff to a single look at its own deadline.
    expect(clock.nextDelay()).toBeGreaterThan(20 * 60_000);
    sync.stop();
  });

  it('stops watching deadlines once the game is over', async () => {
    const clock = fakeTimers();
    const sync = new RoomSync({
      gameId: GAME,
      read: async () => view({ state: 'Finished', openCycle: null }),
      onView: vi.fn(),
      onError: vi.fn(),
      pollMs: 20_000,
      timers: clock.timers,
    });
    await sync.refresh('create');
    // Only the safety poll remains.
    expect(clock.pending.size).toBe(1);
    expect(clock.nextDelay()).toBe(20_000);
    sync.stop();
    expect(clock.pending.size).toBe(0);
  });

  it('coalesces nudges during a read into one follow-up read', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let calls = 0;
    const read = vi.fn(async () => {
      calls += 1;
      if (calls === 1) await gate;
      return view();
    });
    const sync = new RoomSync({
      gameId: GAME,
      read,
      onView: vi.fn(),
      onError: vi.fn(),
      pollMs: 60_000,
      timers: fakeTimers().timers,
    });

    const first = sync.refresh('join');
    const nudges = Array.from({ length: 10 }, () => sync.refresh('nudge'));
    release();
    await Promise.all([first, ...nudges]);

    expect(read).toHaveBeenCalledTimes(2);
    sync.stop();
  });

  it('keeps the last good view and reports, when a later read fails', async () => {
    const onError = vi.fn();
    const onView = vi.fn();
    let fail = false;
    const sync = new RoomSync({
      gameId: GAME,
      read: async () => {
        if (fail) throw new Error('api down');
        return view();
      },
      onView,
      onError,
      pollMs: 60_000,
      timers: fakeTimers().timers,
    });
    await sync.refresh('create');
    fail = true;
    await sync.refresh('nudge');
    expect(onView).toHaveBeenCalledTimes(1);
    expect(onError).toHaveBeenCalledWith(expect.any(Error), 'nudge');
    expect(sync.view?.gameId).toBe(GAME);
    sync.stop();
  });

  it('retries a failed read within seconds instead of waiting for the poll', async () => {
    const clock = fakeTimers();
    let fail = false;
    const read = vi.fn(async () => {
      if (fail) throw new Error('ECONNREFUSED');
      return view({ state: 'Finished', openCycle: null });
    });
    const sync = new RoomSync({
      gameId: GAME,
      read,
      onView: vi.fn(),
      onError: vi.fn(),
      pollMs: 20_000,
      timers: clock.timers,
    });
    await sync.refresh('create');

    fail = true;
    await sync.refresh('nudge');
    expect(clock.nextDelay()).toBe(RETRY_BACKOFF_MS[0]);

    fail = false;
    clock.advance(RETRY_BACKOFF_MS[0]);
    await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(3));
    // Recovered: only the poll is left.
    await vi.waitFor(() => expect(clock.nextDelay()).toBe(20_000));
    sync.stop();
  });

  it('rejects create when the game cannot be read — there is nothing to show', async () => {
    const sync = new RoomSync({
      gameId: GAME,
      read: async () => undefined,
      onView: vi.fn(),
      onError: vi.fn(),
      pollMs: 60_000,
      timers: fakeTimers().timers,
    });
    await expect(sync.refresh('create')).rejects.toThrow(/does not exist/u);
  });

  it('does nothing after stop', async () => {
    const read = vi.fn(async () => view());
    const sync = new RoomSync({
      gameId: GAME,
      read,
      onView: vi.fn(),
      onError: vi.fn(),
      pollMs: 60_000,
      timers: fakeTimers().timers,
    });
    sync.stop();
    await sync.refresh('poll');
    expect(read).not.toHaveBeenCalled();
  });
});
