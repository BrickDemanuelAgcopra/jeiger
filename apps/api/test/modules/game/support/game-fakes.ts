/**
 * In-memory stand-ins for everything `modules/game` reaches for (P58).
 *
 * The **real** `GameService` runs on top of these, so what the tests exercise is
 * the service's own decisions — the lock order, the re-checks, the pure rules it
 * defers to — and not a mock of them. Only the edges are faked: the two tables,
 * the Cassandra log, Redis, the queue, the config rows and the two ports.
 *
 * `FakeRpsGameStore` keeps the game and its cycles and counts the locks, so a
 * test can assert that a decision took one. It is deliberately not a database:
 * the SQL is exercised in `test/integration/rps.integration.test.ts`, against a
 * real PostgreSQL with the real constraints.
 */

import { vi } from 'vitest';
import type { EntityManager } from 'typeorm';
import type {
  EventState,
  RpsCycleResolution,
  RpsFallbackReason,
  RpsHandKind,
  RpsScore,
  RpsSeat,
} from '@jeiger/contracts';

import type {
  RpsCycleRow,
  RpsGameRow,
} from '../../../../src/modules/game/entities/rps-game.entity.js';
import type { GamePatch, NewRpsGame } from '../../../../src/modules/game/rps-game.store.js';
import { seatColumns } from '../../../../src/modules/game/rps-game.store.js';

export const GAME_ID = '9a111111-0000-4000-8000-000000000001';
export const EVENT_ID = '9a222222-0000-4000-8000-000000000001';
export const CHALLENGER = '9a333333-0000-4000-8000-000000000001';
export const CHALLENGEE = '9a444444-0000-4000-8000-000000000002';

/**
 * A manager the fakes mostly ignore — nothing here is transactional.
 *
 * It answers one statement, because one is not ignorable: `nextSeq` allocates a
 * log sequence number with `UPDATE rps_games SET log_seq = log_seq + 1 …
 * RETURNING`, and a fake that returned nothing would make every logged entry
 * seq 0 and hide exactly the collision the column exists to prevent.
 * `FakeRpsGameStore.seed` binds this to the store holding the rows.
 */
export const MANAGER = {} as EntityManager;

/**
 * A manager bound to one store, which answers the one statement that is not
 * ignorable: `nextSeq` allocates a log sequence number with
 * `UPDATE rps_games SET log_seq = log_seq + 1 … RETURNING`, and a fake that
 * returned nothing would hand every entry seq 0 — hiding exactly the collision
 * the column exists to prevent.
 */
function managerFor(store: FakeRpsGameStore): EntityManager {
  return {
    query: async (_sql: string, params?: readonly unknown[]) => {
      const game = store.games.get(String(params?.[0] ?? ''));
      if (game === undefined) return [];
      const logSeq = game.logSeq + 1;
      store.games.set(game.id, { ...game, logSeq });
      return [{ log_seq: logSeq }];
    },
  } as unknown as EntityManager;
}

export function gameRow(overrides: Partial<RpsGameRow> = {}): RpsGameRow {
  return {
    id: GAME_ID,
    eventId: EVENT_ID,
    challengerId: CHALLENGER,
    challengeeId: CHALLENGEE,
    bestOf: 3,
    cycleMinutes: 30,
    state: 'Created',
    currentCycle: 0,
    logSeq: 0,
    score: { challenger: 0, challengee: 0 },
    winnerId: null,
    forfeitedBy: null,
    roomId: null,
    fallbackReason: null,
    fallbackAt: null,
    startedAt: null,
    decidedAt: null,
    createdAt: new Date('2026-09-17T09:00:00.000Z'),
    updatedAt: new Date('2026-09-17T09:00:00.000Z'),
    ...overrides,
  };
}

export class FakeRpsGameStore {
  readonly games = new Map<string, RpsGameRow>();
  readonly cycles: RpsCycleRow[] = [];
  /** How many times a caller took the parent row's lock. */
  locks = 0;

  /** The manager every decision on this store runs under. */
  readonly manager: EntityManager = managerFor(this);

  seed(game: RpsGameRow): RpsGameRow {
    this.games.set(game.id, game);
    return game;
  }

  seedCycle(cycle: Partial<RpsCycleRow> & { gameId: string; cycleNo: number }): RpsCycleRow {
    const row: RpsCycleRow = {
      opensAt: new Date('2026-09-17T09:00:00.000Z'),
      closesAt: new Date('2026-09-17T09:30:00.000Z'),
      p1Commit: null,
      p2Commit: null,
      p1Reveal: null,
      p2Reveal: null,
      p1RevealNonce: null,
      p2RevealNonce: null,
      result: null,
      resolvedAt: null,
      // P84c. `null` rather than absent, because `roomView` asks whether any
      // cycle has a line before it asks the flag, and `undefined !== null`.
      banter: null,
      banterAt: null,
      createdAt: new Date(),
      updatedAt: new Date(),
      ...cycle,
    } as RpsCycleRow;
    this.cycles.push(row);
    return row;
  }

  async transaction<T>(work: (manager: EntityManager) => Promise<T>): Promise<T> {
    return work(this.manager);
  }

  async insertGame(game: NewRpsGame): Promise<RpsGameRow> {
    return this.seed(gameRow({ ...game, id: GAME_ID }));
  }

  async findById(id: string): Promise<RpsGameRow | null> {
    return this.games.get(id) ?? null;
  }

  async findByEvent(eventId: string): Promise<RpsGameRow | null> {
    return [...this.games.values()].find((game) => game.eventId === eventId) ?? null;
  }

  async lockGame(id: string): Promise<RpsGameRow | undefined> {
    this.locks += 1;
    return this.games.get(id);
  }

  async updateGame(id: string, patch: GamePatch): Promise<void> {
    const game = this.games.get(id);
    if (game === undefined) return;
    this.games.set(id, { ...game, ...patch } as RpsGameRow);
  }

  async liveGames(): Promise<RpsGameRow[]> {
    return [...this.games.values()].filter(
      (game) => game.state === 'Created' || game.state === 'InProgress',
    );
  }

  async insertCycle(cycle: {
    gameId: string;
    cycleNo: number;
    opensAt: Date;
    closesAt: Date;
  }): Promise<RpsCycleRow> {
    return this.seedCycle(cycle);
  }

  async cycle(gameId: string, cycleNo: number): Promise<RpsCycleRow | null> {
    return this.cycles.find((row) => row.gameId === gameId && row.cycleNo === cycleNo) ?? null;
  }

  async cyclesOf(gameId: string): Promise<RpsCycleRow[]> {
    return this.cycles.filter((row) => row.gameId === gameId);
  }

  async doubleNoPickCount(gameId: string): Promise<number> {
    return this.cycles.filter(
      (row) =>
        row.gameId === gameId &&
        (row.result as { reason?: string } | null)?.reason === 'double_no_pick',
    ).length;
  }

  async saveCommit(input: {
    gameId: string;
    cycleNo: number;
    seat: RpsSeat;
    commit: string;
  }): Promise<void> {
    const row = await this.cycle(input.gameId, input.cycleNo);
    if (row === null) return;
    Object.assign(row, { [seatColumns(input.seat).commit]: input.commit });
  }

  async saveReveal(input: {
    gameId: string;
    cycleNo: number;
    seat: RpsSeat;
    pick: RpsHandKind;
    nonce: string;
  }): Promise<void> {
    const row = await this.cycle(input.gameId, input.cycleNo);
    if (row === null) return;
    const columns = seatColumns(input.seat);
    Object.assign(row, { [columns.reveal]: input.pick, [columns.nonce]: input.nonce });
  }

  async resolveCycleRow(input: {
    gameId: string;
    cycleNo: number;
    resolution: RpsCycleResolution;
    at: Date;
  }): Promise<void> {
    const row = await this.cycle(input.gameId, input.cycleNo);
    if (row === null) return;
    Object.assign(row, { result: input.resolution, resolvedAt: input.at });
  }
}

/** The immutable log, as an array. Nothing here can rewrite an entry either. */
export class FakeRpsGameLog {
  readonly entries: { kind: string; seq: number; [key: string]: unknown }[] = [];

  append = vi.fn(async (entry: { kind: string; seq: number }) => {
    this.entries.push({ ...entry });
  });

  appendAll = vi.fn(async (entries: readonly { kind: string; seq: number }[]) => {
    for (const entry of entries) this.entries.push({ ...entry });
  });

  entriesFor = vi.fn(async () => this.entries);

  kinds(): string[] {
    return this.entries.map((entry) => entry.kind);
  }
}

/** The config rows this module reads, with the catalogue's defaults. */
export function fakeGameConfig(values: Record<string, unknown> = {}) {
  const defaults: Record<string, unknown> = {
    'rps.best_of': 3,
    'rps.cycle_minutes': 30,
    'rps.double_no_pick': 'replay',
    'rps.outage_grace_minutes': 60,
    'rps.reminders': [10, 1],
    // P84c: `RpsBanterService.renderable()` reads the kill switch, and this
    // fake answers `undefined` for a key it has never heard of — which would
    // make the read gate fail closed for the wrong reason.
    'ai.enabled': true,
  };
  return {
    get: vi.fn(async (key: string) => ({ ...defaults, ...values })[key]),
  };
}

/** A queue that records what was scheduled rather than scheduling it. */
export class FakeQueues {
  readonly added: { queue: string; name: string; data: unknown; options: unknown }[] = [];

  add = vi.fn(async (queue: string, name: string, data: unknown, options: unknown) => {
    this.added.push({ queue, name, data, options });
    return {} as never;
  });

  /** Job ids `Queue.remove` was asked for, in order. */
  readonly removed: string[] = [];

  queueFor = vi.fn(() => ({
    upsertJobScheduler: vi.fn(async () => undefined),
    remove: vi.fn(async (jobId: string) => {
      this.removed.push(jobId);
      return 1;
    }),
  }));
}

/** `GameMetrics`, as a record of what was counted. */
export class FakeGameMetrics {
  readonly counted: { name: string; value: unknown; count?: number }[] = [];

  cycleResolved = vi.fn((kind: string) => this.counted.push({ name: 'cycle', value: kind }));
  matchEnded = vi.fn((outcome: string) => this.counted.push({ name: 'match', value: outcome }));
  fellBack = vi.fn((reason: string) => this.counted.push({ name: 'fallback', value: reason }));
  deadlineLag = vi.fn((seconds: number, outcome: string) =>
    this.counted.push({ name: 'lag', value: [seconds, outcome] }),
  );
  reminder = vi.fn((outcome: string, count = 1) =>
    this.counted.push({ name: 'reminder', value: outcome, count }),
  );

  values(name: string): unknown[] {
    return this.counted.filter((entry) => entry.name === name).map((entry) => entry.value);
  }
}

/** Redis as a map, plus the option to make every call throw. */
export function fakeRedisKv(options: { broken?: boolean } = {}) {
  const values = new Map<string, string>();
  return {
    values,
    get: vi.fn(async (key: string) => {
      if (options.broken === true) throw new Error('redis down');
      return values.get(key) ?? null;
    }),
    set: vi.fn(async (key: string, value: string) => {
      if (options.broken === true) throw new Error('redis down');
      values.set(key, value);
      return 'OK' as const;
    }),
    del: vi.fn(async (key: string) => {
      values.delete(key);
      return 1;
    }),
  };
}

/**
 * `RPS_BINDING`, recording what the game asked cost-share to do. TASK-211: a
 * binding proposes and asks — the event stays `PartiallyAccepted`, and the
 * question expires at `answerBy` (`ANSWER_BY`).
 */
export const ANSWER_BY = new Date('2026-11-01T12:00:00.000Z');

export class FakeRpsBinding {
  readonly bound: { eventId: string; winnerUserId: string; loserUserId: string }[] = [];
  readonly fallbacks: { eventId: string; reason: RpsFallbackReason }[] = [];

  bindResult = vi.fn(
    async (input: {
      eventId: string;
      winnerUserId: string;
      loserUserId: string;
    }): Promise<{ state: EventState; applied: boolean; answerBy?: Date }> => {
      this.bound.push(input);
      return { state: 'PartiallyAccepted', applied: true, answerBy: ANSWER_BY };
    },
  );

  fallBackToFiftyFifty = vi.fn(
    async (input: {
      eventId: string;
      reason: RpsFallbackReason;
    }): Promise<{ state: EventState; applied: boolean; answerBy?: Date }> => {
      this.fallbacks.push(input);
      return { state: 'PartiallyAccepted', applied: true, answerBy: ANSWER_BY };
    },
  );

  /** TASK-211: the expiry of an unanswered question, scheduled after commit. */
  readonly scheduled: { eventId: string; answerBy: Date }[] = [];
  scheduleAnswerExpiry = vi.fn(async (eventId: string, answerBy: Date) => {
    this.scheduled.push({ eventId, answerBy });
  });

  awaitsGame = vi.fn(async () => true);

  /** P75: what the game announces after a binding committed. */
  readonly announced: string[] = [];
  announceConfirmed = vi.fn(async (eventId: string) => {
    this.announced.push(eventId);
  });
}

/** The domain-event emitter, as spies. */
export class FakeGameEvents {
  created = vi.fn(async () => undefined);
  cycleOpened = vi.fn(async () => undefined);
  countdown = vi.fn(async () => undefined);
  result = vi.fn(async () => undefined);
  fellBack = vi.fn(async () => undefined);
}

/** The heartbeat, with a settable last-seen instant. */
export class FakeHeartbeat {
  lastSeen: Date | null = null;

  beat = vi.fn(async (at: Date = new Date()) => {
    this.lastSeen = at;
  });

  lastSeenAt = vi.fn(async () => this.lastSeen);
}

/** A score, tersely. */
export const score = (challenger: number, challengee: number): RpsScore => ({
  challenger,
  challengee,
});
