/**
 * When a room re-reads its game, and what changed when it did (P59, ADR-067).
 *
 * The room never decides and never keeps state it could not rebuild, so its
 * whole job is *looking at the right moments*:
 *
 * | trigger | why |
 * |---|---|
 * | create / rehydrate | a room is built from the API, nothing else |
 * | join, reconnect | a returning player sees the present, not the past |
 * | a `commit` / `reveal` nudge | the player just moved on the API |
 * | `closes_at` + slack, then backoff | the BullMQ job decides a lapsed window; the room goes and sees |
 * | a slow safety poll | anything else — the outage sweep, a move from another device |
 *
 * Reads are **single-flight**: every nudge that arrives while a read is running
 * shares one follow-up read, so ten nudges cost two reads and the last read
 * always starts after the last nudge. A failed read is retried within seconds
 * (`RETRY_BACKOFF_MS`) rather than left to the poll.
 *
 * `viewEvents` is the pure half — what a room announces when one view replaces
 * another — and is tested without timers or a server.
 */

import {
  isTerminalRpsGameState,
  type RpsFallbackReason,
  type RpsRoomResolvedCycle,
  type RpsRoomView,
  type RpsSeat,
} from '@jeiger/contracts';

/*
 * ---------------------------------------------------------------------------
 * The pure half
 * ---------------------------------------------------------------------------
 */

export type RoomEvent =
  | { readonly type: 'cycle_resolved'; readonly cycle: RpsRoomResolvedCycle }
  | {
      readonly type: 'match_decided';
      readonly winner: RpsSeat | null;
      readonly forfeitedBy: RpsSeat | null;
    }
  | { readonly type: 'cancelled' }
  | { readonly type: 'fallback'; readonly reason: RpsFallbackReason | null };

/**
 * What happened between two views.
 *
 * With no previous view — a room being built, or rebuilt after a restart —
 * nothing is announced: the state already shows the past, and replaying a
 * result animation for a match decided an hour ago would be a lie about *when*.
 */
export function viewEvents(previous: RpsRoomView | undefined, next: RpsRoomView): RoomEvent[] {
  if (previous === undefined) return [];

  const events: RoomEvent[] = [];
  const seen = new Set(previous.cycles.map((cycle) => cycle.cycleNo));
  for (const cycle of next.cycles) {
    if (!seen.has(cycle.cycleNo)) events.push({ type: 'cycle_resolved', cycle });
  }

  if (!isTerminalRpsGameState(previous.state)) {
    if (next.state === 'Finished') {
      events.push({ type: 'match_decided', winner: next.winner, forfeitedBy: next.forfeitedBy });
    } else if (next.state === 'Cancelled') {
      events.push({ type: 'cancelled' });
    } else if (next.state === 'Fallback') {
      events.push({ type: 'fallback', reason: next.fallbackReason });
    }
  }
  return events;
}

/**
 * The `closes_at` a now-resolved cycle had while it was open, if the previous
 * view saw it open — the start of the `deadline` latency stage.
 */
export function closesAtWhenOpen(
  previous: RpsRoomView | undefined,
  cycleNo: number,
): string | undefined {
  const open = previous?.openCycle;
  return open !== null && open !== undefined && open.cycleNo === cycleNo
    ? open.closesAt
    : undefined;
}

/*
 * ---------------------------------------------------------------------------
 * The scheduling half
 * ---------------------------------------------------------------------------
 */

export interface SyncTimers {
  setTimeout(callback: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
  now(): number;
}

export const NODE_TIMERS: SyncTimers = {
  setTimeout: (callback, ms) => setTimeout(callback, ms),
  clearTimeout: (handle) => clearTimeout(handle as NodeJS.Timeout),
  now: () => Date.now(),
};

export type SyncReason = 'create' | 'join' | 'reconnect' | 'nudge' | 'deadline' | 'poll' | 'retry';

/** How long after `closes_at` the first look happens — room for the job to run. */
export const DEADLINE_SLACK_MS = 1_500;
/**
 * After a failed read, look again soon rather than at the next poll.
 *
 * The 1,000-room load run found why: a burst of failed reads left players
 * waiting ~20 s — a whole poll interval — to see a cycle they had just decided.
 * Three quick tries, then the poll takes over.
 */
export const RETRY_BACKOFF_MS = [250, 1_000, 3_000] as const;

/** The backoff while a lapsed window is still unresolved, capped. */
export const DEADLINE_BACKOFF_MS = [2_000, 4_000, 8_000, 15_000, 30_000] as const;

export class RoomSync {
  private current: RpsRoomView | undefined;
  private inFlight: Promise<void> | undefined;
  private queued: Promise<void> | undefined;
  private stopped = false;
  private pollHandle: unknown;
  private deadlineHandle: unknown;
  private retryHandle: unknown;
  private failures = 0;
  /** Which deadline the pending timer is for, and how many looks it has had. */
  private deadline: { readonly closesAt: string; attempts: number } | undefined;

  constructor(
    private readonly options: {
      readonly gameId: string;
      readonly read: (gameId: string) => Promise<RpsRoomView | undefined>;
      /** Called with every successful read and what changed since the last one. */
      readonly onView: (
        view: RpsRoomView,
        events: readonly RoomEvent[],
        previous: RpsRoomView | undefined,
      ) => void;
      readonly onError: (error: unknown, reason: SyncReason) => void;
      readonly pollMs: number;
      readonly timers?: SyncTimers;
    },
  ) {}

  get view(): RpsRoomView | undefined {
    return this.current;
  }

  /**
   * Read the game now, or once more after the read in progress.
   *
   * Resolves when a read that started after this call has finished. Rejects only
   * for `create`, where there is nothing to show without it; every other reason
   * reports through `onError` and keeps the last good view.
   */
  refresh(reason: SyncReason): Promise<void> {
    if (this.stopped) return Promise.resolve();

    if (this.inFlight === undefined) {
      this.inFlight = this.readOnce(reason).finally(() => {
        this.inFlight = undefined;
      });
      return this.inFlight;
    }

    // A read is running, and it started before this call. Every caller that
    // arrives meanwhile shares one follow-up read, which starts once it ends.
    this.queued ??= this.inFlight
      .catch(() => undefined)
      .then(() => {
        this.queued = undefined;
        return this.refresh(reason);
      });
    return this.queued;
  }

  /** Stop every timer. A room calls this in `onDispose`. */
  stop(): void {
    this.stopped = true;
    this.clear(this.pollHandle);
    this.clear(this.deadlineHandle);
    this.clear(this.retryHandle);
    this.pollHandle = undefined;
    this.deadlineHandle = undefined;
    this.retryHandle = undefined;
  }

  private async readOnce(reason: SyncReason): Promise<void> {
    let view: RpsRoomView | undefined;
    try {
      view = await this.options.read(this.options.gameId);
      if (view === undefined) throw new Error(`game ${this.options.gameId} does not exist`);
    } catch (error) {
      if (reason === 'create') throw error;
      this.options.onError(error, reason);
      this.schedulePoll();
      this.scheduleRetry();
      if (reason === 'deadline') this.scheduleDeadline();
      return;
    }
    if (this.stopped) return;

    this.failures = 0;
    this.clear(this.retryHandle);
    this.retryHandle = undefined;

    const previous = this.current;
    this.current = view;
    this.options.onView(view, viewEvents(previous, view), previous);
    this.scheduleDeadline();
    this.schedulePoll();
  }

  /** One look at `closes_at` + slack, then backoff until the window resolves. */
  private scheduleDeadline(): void {
    if (this.stopped) return;
    const open = this.current?.openCycle ?? null;
    const terminal = this.current !== undefined && isTerminalRpsGameState(this.current.state);

    if (open === null || terminal) {
      this.clear(this.deadlineHandle);
      this.deadlineHandle = undefined;
      this.deadline = undefined;
      return;
    }

    const now = this.timers.now();
    const closesAt = Date.parse(open.closesAt);
    let delay: number;
    if (this.deadline?.closesAt !== open.closesAt) {
      // A new window.
      this.deadline = { closesAt: open.closesAt, attempts: 0 };
      delay = Math.max(0, closesAt - now) + DEADLINE_SLACK_MS;
    } else if (now < closesAt) {
      // The same window, still open — re-read before its close was a nudge or a poll.
      delay = closesAt - now + DEADLINE_SLACK_MS;
    } else {
      // The window has lapsed and the job has not been seen to resolve it yet.
      const step = Math.min(this.deadline.attempts, DEADLINE_BACKOFF_MS.length - 1);
      delay = DEADLINE_BACKOFF_MS[step] ?? DEADLINE_BACKOFF_MS[0];
      this.deadline.attempts += 1;
    }

    this.clear(this.deadlineHandle);
    this.deadlineHandle = this.timers.setTimeout(() => {
      this.deadlineHandle = undefined;
      void this.refresh('deadline');
    }, delay);
  }

  private scheduleRetry(): void {
    if (this.stopped || this.retryHandle !== undefined) return;
    const delay = RETRY_BACKOFF_MS[this.failures];
    this.failures += 1;
    if (delay === undefined) return; // out of quick tries: the poll and the deadline timer carry on
    this.retryHandle = this.timers.setTimeout(() => {
      this.retryHandle = undefined;
      void this.refresh('retry');
    }, delay);
  }

  private schedulePoll(): void {
    if (this.stopped) return;
    this.clear(this.pollHandle);
    this.pollHandle = this.timers.setTimeout(() => {
      this.pollHandle = undefined;
      void this.refresh('poll');
    }, this.options.pollMs);
  }

  private clear(handle: unknown): void {
    if (handle !== undefined) this.timers.clearTimeout(handle);
  }

  private get timers(): SyncTimers {
    return this.options.timers ?? NODE_TIMERS;
  }
}
