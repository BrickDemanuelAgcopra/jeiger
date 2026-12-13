/* oxlint-disable no-await-in-loop -- a match is a sequence: each move is written
   before the next one is decided, and the log's whole value is that order. */
/**
 * The RPS domain against a real PostgreSQL and a real Cassandra (`RPS-3`,
 * `RPS-5`, `RPS-6`; PDD §9.1, §9.2, §18; P58 · TASK-058, ADR-066).
 *
 * PDD §18 names *"RPS commit-reveal with forged reveals"* as an integration
 * test, and P57's `testing-strategy.test.ts` waived it to this task. This is
 * the suite that discharges the waiver, and it is deliberately the four things
 * only real stores can show:
 *
 * 1. **a forged reveal is refused, and the refusal is in the log.** The unit
 *    tests prove `verifyRpsReveal` says no; only a database shows that the
 *    cycle's reveal column is still `NULL` afterwards, that the honest reveal
 *    which follows is still accepted, and that `reveal_rejected` reached
 *    Cassandra — a log of only honest moves could not show the anti-cheat ever
 *    did anything;
 * 2. **the timer job resolves a window with no room connected.** PDD §9.2's
 *    central promise. `closeCycle` runs as the BullMQ job runs it, with no
 *    Colyseus server in the picture at all, and the cost share is bound: the
 *    loser at 100%, the winner at 0%, proposed — TASK-211: the loser is asked,
 *    and their Yes confirms the event;
 * 3. **the outage fallback proposes a 50/50 both people confirm.** A heartbeat older than
 *    `rps.outage_grace_minutes` turns the same closed window into `Fallback`
 *    and `FIFTY_FIFTY` instead of a forfeit — punishing a player for the
 *    platform's outage would be the wrong answer, and an event that never
 *    confirms would be worse;
 * 4. **the log reads back, and nothing rewrote it.** `seq` is dense and
 *    ascending across a whole match, and a second append at a used
 *    `(game_id, seq)` is the one way Cassandra would let an entry be replaced —
 *    so the test does it, and shows what it costs. That is why `seq` is
 *    assigned under the game's row lock and never from a clock.
 *
 * `rps-game-log.test.ts` asserts the other half of immutability: that no code
 * path in the module can issue an UPDATE, DELETE or TRUNCATE against the table.
 *
 * ## What is real here
 *
 * The real `GameService`, `RpsGameStore`, `RpsGameLogService`,
 * `RpsBindingProvider`, `CostShareStore`, `EventStore` and
 * `EventNegotiationProvider`, over the real migrations. The queue is a real
 * `QueueService` on the real Redis since P60 — the countdown reminders are
 * *removed* on commit, and only BullMQ can show a job id computed at cancel
 * time matching the one written at schedule time — but no worker drains it:
 * the test records what was scheduled and runs each job itself, because what is
 * under test is the *decision*. Faked: the deadline-mirror Redis (a map), the
 * config rows, and the domain-event emitter.
 *
 * ## 5. Countdown reminders (P60, `RPS-4`)
 *
 * Accepting opens cycle 1 and schedules T-10/T-1 for both seats as delayed
 * BullMQ jobs; a commit removes the committer's and leaves the opponent's; and
 * a reminder that survives removal is refused at delivery under the row lock.
 */

import { randomBytes } from 'node:crypto';
import { Client as CassandraClient } from 'cassandra-driver';
import { Redis } from 'ioredis';
import { DataSource } from 'typeorm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { RPS_NONCE_BYTES, RpsRoomViewSchema, type RpsHandKind } from '@jeiger/contracts';
import { rpsCommitHash } from '@jeiger/contracts/crypto';

import { CqlMigrationRunner } from '../../src/infra/cassandra/cql-migration.runner.js';
import { jobIdFor } from '../../src/infra/queue/job-options.js';
import { QueueService } from '../../src/infra/queue/queue.service.js';
import { redisOptionsFor } from '../../src/infra/redis/redis.factory.js';
import type { RedisConnection } from '../../src/infra/redis/redis.types.js';
import { dataSourceOptionsFrom } from '../../src/infra/database/data-source.options.js';
import { cqlMigrationsFor } from '../../src/migrations/cql/index.js';
import { CreateNotificationTables1789000200000 } from '../../src/migrations/1789000200000-CreateNotificationTables.js';
import { CreateEventDrafts1789001600000 } from '../../src/migrations/1789001600000-CreateEventDrafts.js';
import { CreateEventTables1789002500000 } from '../../src/migrations/1789002500000-CreateEventTables.js';
import { EventVisibility1789016900000 } from '../../src/migrations/1789016900000-EventVisibility.js';
import { EventThemeQuantity1789012860000 } from '../../src/migrations/1789012860000-EventThemeQuantity.js';
import { EventThemeVariant1789018240000 } from '../../src/migrations/1789018240000-EventThemeVariant.js';
import { NetworkEvents1789009500000 } from '../../src/migrations/1789009500000-NetworkEvents.js';
import { SuggestADate1789004600000 } from '../../src/migrations/1789004600000-SuggestADate.js';
import { CreateCostShareTables1789002700000 } from '../../src/migrations/1789002700000-CreateCostShareTables.js';
import { CostShareOtherCosts1789012870000 } from '../../src/migrations/1789012870000-CostShareOtherCosts.js';
import { CostSharePlannedHeadcount1789012300000 } from '../../src/migrations/1789012300000-CostSharePlannedHeadcount.js';
import { CreateInvitationsAndProposalRounds1789002800000 } from '../../src/migrations/1789002800000-CreateInvitationsAndProposalRounds.js';
import { ProposalRoundDecisions1789002900000 } from '../../src/migrations/1789002900000-ProposalRoundDecisions.js';
import { EventRecurrenceOnlineCalendar1789003100000 } from '../../src/migrations/1789003100000-EventRecurrenceOnlineCalendar.js';
import { CreateRpsTables1789003300000 } from '../../src/migrations/1789003300000-CreateRpsTables.js';
import { RpsCycleBanter1789006620000 } from '../../src/migrations/1789006620000-RpsCycleBanter.js';
import { CreateRpsPaymentConfirmations1789012580000 } from '../../src/migrations/1789012580000-CreateRpsPaymentConfirmations.js';
import { RpsBindingProvider } from '../../src/modules/costshare/binding/rps-binding.provider.js';
import { RpsPaymentService } from '../../src/modules/costshare/binding/rps-payment.service.js';
import { CostShareStore } from '../../src/modules/costshare/cost-share.store.js';
import { EventStore } from '../../src/modules/event/event.store.js';
import { EventNegotiationProvider } from '../../src/modules/event/negotiation/event-negotiation.provider.js';
import {
  GAME_FORFEIT_QUEUE,
  reminderKey,
  type CycleCloseJob,
  type CycleReminderJob,
} from '../../src/modules/game/game.jobs.js';
import { GameMetrics } from '../../src/modules/game/game-metrics.js';
import { RpsBanterService } from '../../src/modules/game/banter/rps-banter.service.js';
import { GameService } from '../../src/modules/game/game.service.js';
import { RpsReminders } from '../../src/modules/game/reminders/rps-reminders.service.js';
import { RpsGameLogService } from '../../src/modules/game/rps-game-log.service.js';
import { RpsGameStore } from '../../src/modules/game/rps-game.store.js';

const env = {
  DATABASE_URL: process.env['DATABASE_URL'] ?? '',
  DATABASE_POOL_MAX: 5,
  OTEL_SERVICE_NAME: 'jeiger-api-integration',
};

const ORGANIZER = 'ba000000-0000-4000-8000-00000000a001';
const GUEST = 'ba000000-0000-4000-8000-00000000a002';
const MINUTE = 60_000;

let dataSource: DataSource;
let cassandra: CassandraClient;
let queueConnection: RedisConnection;
let realQueues: QueueService;

/** The `CassandraService` surface `RpsGameLogService` takes, over the raw client. */
const cassandraService = () =>
  ({
    for: () => ({
      execute: (cql: string, params: readonly unknown[] = [], options = {}) =>
        cassandra.execute(cql, [...params], { ...options, prepare: true }),
    }),
  }) as never;

/** Redis as a map — the deadline mirror and the heartbeat are hints, never truth. */
function redisKv() {
  const values = new Map<string, string>();
  return {
    values,
    get: vi.fn(async (key: string) => values.get(key) ?? null),
    set: vi.fn(async (key: string, value: string) => {
      values.set(key, value);
      return 'OK' as const;
    }),
    del: vi.fn(async (key: string) => (values.delete(key) ? 1 : 0)),
  };
}

interface World {
  readonly games: GameService;
  /** TASK-211: the answers to "will you pay?". */
  readonly payments: RpsPaymentService;
  readonly answerExpiry: { readonly scheduleInviteExpiry: ReturnType<typeof vi.fn> };
  readonly reminders: RpsReminders;
  readonly countdown: ReturnType<typeof vi.fn>;
  readonly queued: { name: string; data: unknown }[];
  readonly redis: ReturnType<typeof redisKv>;
  readonly heartbeatAt: (at: Date | null) => void;
}

function build(config: Record<string, unknown> = {}): World {
  const values: Record<string, unknown> = {
    'rps.best_of': 3,
    'rps.cycle_minutes': 30,
    'rps.double_no_pick': 'replay',
    'rps.outage_grace_minutes': 60,
    'rps.reminders': [10, 1],
    'event.invite_expiry_hours': 72,
    'costshare.pct_steps': [10, 20, 30, 40, 50, 60, 70, 80, 90, 100],
    ...config,
  };
  const redis = redisKv();
  const queued: { name: string; data: unknown }[] = [];

  const eventStore = new EventStore(dataSource);
  const negotiation = new EventNegotiationProvider(
    eventStore,
    { loadEditable: async () => undefined } as never,
    {
      seal: (_field: string, value: string) => ({ envelope: Buffer.from(value), index: value }),
      open: (_field: string, envelope: Buffer) => envelope.toString(),
    } as never,
    { updated: vi.fn(async () => undefined) } as never,
  );
  const costShares = new CostShareStore(dataSource);
  const answerExpiry = { scheduleInviteExpiry: vi.fn(async () => undefined) };
  const binding = new RpsBindingProvider(
    costShares,
    negotiation,
    { confirmed: vi.fn(async () => undefined) } as never,
    { record: vi.fn(async () => undefined) } as never,
    { get: async (key: string) => values[key] } as never,
    answerExpiry as never,
  );
  // TASK-211: the answers to "will you pay?".
  const payments = new RpsPaymentService(
    dataSource,
    negotiation,
    { cancelAsGameLoser: async () => 'cancelled' as const },
    costShares,
    binding,
    { get: async (key: string) => values[key] } as never,
    { rpsPayment: vi.fn(async () => undefined) } as never,
  );

  let lastSeen: Date | null = null;
  const heartbeat = { lastSeenAt: async () => lastSeen, beat: async () => undefined };

  const store = new RpsGameStore(dataSource);
  const configStore = { get: async (key: string) => values[key] } as never;
  // The real queue on the real Redis, recording what was asked of it.
  const queues = {
    add: async (queue: string, name: string, data: unknown, options: unknown) => {
      queued.push({ name, data });
      return realQueues.add(queue as never, name, data, options as never);
    },
    queueFor: (name: string) => realQueues.queueFor(name),
  } as unknown as QueueService;
  const countdown = vi.fn(async () => undefined);
  const events = {
    created: vi.fn(async () => undefined),
    cycleOpened: vi.fn(async () => undefined),
    countdown,
    result: vi.fn(async () => undefined),
    fellBack: vi.fn(async () => undefined),
  } as never;
  const metrics = new GameMetrics();
  const reminders = new RpsReminders(store, queues, configStore, events, metrics);

  const games = new GameService(
    store,
    new RpsGameLogService(cassandraService()),
    configStore,
    queues,
    events,
    heartbeat as never,
    binding,
    redis as never,
    reminders,
    metrics,
    /*
     * P84c's trash-talk bot, off — the state a fresh deployment is in. Real
     * rather than a stub for `RpsReminders`' reason, so `roomView` runs the
     * decision this suite would otherwise not see.
     */
    new RpsBanterService(store, configStore, { isOn: async () => false } as never, null),
  );

  return {
    games,
    payments,
    answerExpiry,
    reminders,
    countdown,
    queued,
    redis,
    heartbeatAt: (at) => {
      lastSeen = at;
    },
  };
}

/**
 * A published Date Event whose cost share defers to the game, with one guest
 * accepted — `PartiallyAccepted` is the state `rps_resolved` moves from.
 */
async function seedDateEvent(): Promise<{ eventId: string; participantId: string }> {
  const [event] = await dataSource.query<{ id: string }[]>(
    `INSERT INTO events (type, status, state, organizer_user_id, title, starts_at, duration_min,
                         timezone, currency, published_at)
     VALUES ('date', 'published', 'PartiallyAccepted', $1, 'Dinner', $2, 90,
             'Europe/Berlin', 'EUR', now())
     RETURNING id`,
    [ORGANIZER, new Date(Date.now() + 72 * 60 * MINUTE)],
  );
  const eventId = event!.id;

  const [participant] = await dataSource.query<{ id: string }[]>(
    `INSERT INTO event_participants (event_id, user_id, name, status, responded_at)
     VALUES ($1, $2, 'Guest', 'Accepted', now())
     RETURNING id`,
    [eventId, GUEST],
  );

  const [scheme] = await dataSource.query<{ id: string }[]>(
    `SELECT id FROM cost_share_schemes WHERE event_type = 'date' AND code = 'RPS_CHALLENGE'`,
  );
  await dataSource.query(
    `INSERT INTO event_cost_shares (event_id, scheme_id, scheme_code, organizer_share_pct,
                                    computed_cost_minor, currency)
     VALUES ($1, $2, 'RPS_CHALLENGE', NULL, 8000, 'EUR')`,
    [eventId, scheme!.id],
  );
  await dataSource.query(`UPDATE events SET cost_scheme_id = $2 WHERE id = $1`, [
    eventId,
    scheme!.id,
  ]);

  return { eventId, participantId: participant!.id };
}

/** A sealed pick and the nonce that opens it. */
function seal(pick: RpsHandKind): { pick: RpsHandKind; nonce: string; commit: string } {
  const nonce = randomBytes(RPS_NONCE_BYTES).toString('hex');
  return { pick, nonce, commit: rpsCommitHash(pick, nonce) };
}

async function eventState(eventId: string): Promise<string> {
  const [row] = await dataSource.query<{ state: string }[]>(
    `SELECT state FROM events WHERE id = $1`,
    [eventId],
  );
  return row!.state;
}

async function shares(
  eventId: string,
): Promise<{ organizer: number | null; guest: number | null }> {
  const [terms] = await dataSource.query<{ organizer_share_pct: number | null }[]>(
    `SELECT organizer_share_pct FROM event_cost_shares WHERE event_id = $1`,
    [eventId],
  );
  const [guest] = await dataSource.query<{ share_pct: number | null }[]>(
    `SELECT share_pct FROM event_participants WHERE event_id = $1`,
    [eventId],
  );
  return { organizer: terms?.organizer_share_pct ?? null, guest: guest?.share_pct ?? null };
}

async function logOf(
  gameId: string,
): Promise<{ seq: number; kind: string; reason: string | null }[]> {
  const result = await cassandra.execute(
    `SELECT seq, kind, reason FROM rps_game_log WHERE game_id = ?`,
    [gameId],
    { prepare: true },
  );
  return (result.rows ?? []).map((row) => ({
    seq: Number(row['seq']),
    kind: String(row['kind']),
    reason: row['reason'] === null || row['reason'] === undefined ? null : String(row['reason']),
  }));
}

describe('the RPS domain', () => {
  beforeAll(async () => {
    dataSource = new DataSource(dataSourceOptionsFrom(env));
    await dataSource.initialize();
    await dataSource.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public');
    const runner = dataSource.createQueryRunner();
    try {
      for (const Migration of [
        CreateNotificationTables1789000200000,
        CreateEventDrafts1789001600000,
        CreateEventTables1789002500000,
        EventVisibility1789016900000,
        EventThemeQuantity1789012860000,
        EventThemeVariant1789018240000,
        NetworkEvents1789009500000,
        SuggestADate1789004600000,
        CreateCostShareTables1789002700000,
        CostShareOtherCosts1789012870000,
        // TASK-143's `planned_headcount`, which the entity now maps.
        CostSharePlannedHeadcount1789012300000,
        CreateInvitationsAndProposalRounds1789002800000,
        ProposalRoundDecisions1789002900000,
        EventRecurrenceOnlineCalendar1789003100000,
        CreateRpsTables1789003300000,
        // P84c's `rps_cycles.banter`. A suite that hand-lists its migrations
        // drifts the first time another module adds a column to a table it
        // borrows — which is what the P57 gate exists to catch.
        RpsCycleBanter1789006620000,
        // TASK-211: the loser's confirmation.
        CreateRpsPaymentConfirmations1789012580000,
      ]) {
        await new Migration().up(runner);
      }
    } finally {
      await runner.release();
    }

    cassandra = new CassandraClient({
      contactPoints: [process.env['CASSANDRA_CONTACT_POINTS'] ?? ''],
      localDataCenter: process.env['CASSANDRA_LOCAL_DATACENTER'] ?? '',
      keyspace: process.env['CASSANDRA_KEYSPACE_GAME'] ?? '',
      protocolOptions: { port: Number(process.env['CASSANDRA_PORT'] ?? '9042') },
      credentials: {
        username: process.env['CASSANDRA_USERNAME'] ?? '',
        password: process.env['CASSANDRA_PASSWORD'] ?? '',
      },
    });
    await cassandra.connect();

    queueConnection = new Redis(
      process.env['REDIS_URL'] ?? '',
      redisOptionsFor('queue', 'integration'),
    );
    realQueues = new QueueService(queueConnection);
    await new CqlMigrationRunner(cassandra).run(
      process.env['CASSANDRA_KEYSPACE_GAME'] ?? '',
      cqlMigrationsFor('game'),
    );
  }, 300_000);

  afterAll(async () => {
    if (dataSource.isInitialized) await dataSource.destroy();
    await cassandra.shutdown();
    // Nothing drains this queue here; leave nothing behind for the next suite.
    await realQueues.queueFor(GAME_FORFEIT_QUEUE).obliterate({ force: true });
    await realQueues.onApplicationShutdown();
    await queueConnection.quit();
  });

  beforeEach(async () => {
    await dataSource.query('TRUNCATE rps_games, events CASCADE');
    await cassandra.execute('TRUNCATE rps_game_log');
  });

  describe('a forged reveal (PDD §18)', () => {
    it('is refused, leaves the column null, is logged, and does not spend the commit', async () => {
      const world = build();
      const { eventId } = await seedDateEvent();
      const game = await world.games.create({
        eventId,
        challengerId: ORGANIZER,
        challengeeId: GUEST,
      });
      // Since P60 accepting opened cycle 1; the room's start is a no-op.
      await world.games.start(game.id);

      const honest = seal('rock');
      await world.games.commit({ gameId: game.id, userId: ORGANIZER, commit: honest.commit });

      // The three ways a reveal can fail to match what was sealed.
      const forgeries: { pick: RpsHandKind; nonce: string }[] = [
        { pick: 'paper', nonce: honest.nonce },
        { pick: honest.pick, nonce: randomBytes(RPS_NONCE_BYTES).toString('hex') },
        { pick: 'scissors', nonce: randomBytes(RPS_NONCE_BYTES).toString('hex') },
      ];
      for (const forged of forgeries) {
        await expect(
          world.games.reveal({ gameId: game.id, userId: ORGANIZER, ...forged }),
        ).rejects.toMatchObject({ reason: 'forged_reveal' });
      }

      const [cycle] = await dataSource.query<{ p1_reveal: string | null }[]>(
        `SELECT p1_reveal FROM rps_cycles WHERE game_id = $1 AND cycle_no = 1`,
        [game.id],
      );
      expect(cycle?.p1_reveal).toBeNull();

      // Refusing three forgeries must not have cost the player their honest move.
      await world.games.reveal({
        gameId: game.id,
        userId: ORGANIZER,
        pick: honest.pick,
        nonce: honest.nonce,
      });
      const [after] = await dataSource.query<{ p1_reveal: string | null }[]>(
        `SELECT p1_reveal FROM rps_cycles WHERE game_id = $1 AND cycle_no = 1`,
        [game.id],
      );
      expect(after?.p1_reveal).toBe('rock');

      const kinds = (await logOf(game.id)).map((entry) => entry.kind);
      expect(kinds.filter((kind) => kind === 'reveal_rejected')).toHaveLength(3);
      expect(kinds).toContain('reveal');
    });
  });

  describe('what the room is told (P59, ADR-067)', () => {
    it('reads the real rows: progress without picks while open, picks once resolved', async () => {
      const world = build();
      const { eventId } = await seedDateEvent();
      const game = await world.games.create({
        eventId,
        challengerId: ORGANIZER,
        challengeeId: GUEST,
      });
      // Since P60 accepting opened cycle 1; the room's start is a no-op.
      await world.games.start(game.id);

      const organizer = seal('scissors');
      await world.games.commit({ gameId: game.id, userId: ORGANIZER, commit: organizer.commit });
      await world.games.reveal({ gameId: game.id, userId: ORGANIZER, ...organizer });

      const open = RpsRoomViewSchema.parse(await world.games.roomView(game.id));
      expect(open.openCycle?.challenger).toEqual({ committed: true, revealed: true });
      expect(JSON.stringify(open)).not.toContain('scissors');
      expect(JSON.stringify(open)).not.toContain(organizer.commit);

      const guest = seal('paper');
      await world.games.commit({ gameId: game.id, userId: GUEST, commit: guest.commit });
      await world.games.reveal({ gameId: game.id, userId: GUEST, ...guest });

      const resolved = RpsRoomViewSchema.parse(await world.games.roomView(game.id));
      expect(resolved.cycles).toEqual([
        expect.objectContaining({
          cycleNo: 1,
          challengerPick: 'scissors',
          challengeePick: 'paper',
          winner: 'challenger',
        }),
      ]);
      expect(resolved.score).toEqual({ challenger: 1, challengee: 0 });
      expect(resolved.openCycle?.cycleNo).toBe(2);
    });
  });

  describe('the timer job, with no room connected (PDD §9.2)', () => {
    it('forfeits the window to the player who picked, and binds the cost share', async () => {
      const world = build({ 'rps.best_of': 1 });
      const { eventId } = await seedDateEvent();
      const game = await world.games.create({
        eventId,
        challengerId: ORGANIZER,
        challengeeId: GUEST,
      });
      // Since P60 accepting opened cycle 1; the room's start is a no-op.
      await world.games.start(game.id);

      // Only the guest plays. Nothing is connected; nobody is watching.
      const guest = seal('paper');
      await world.games.commit({ gameId: game.id, userId: GUEST, commit: guest.commit });
      await world.games.reveal({
        gameId: game.id,
        userId: GUEST,
        pick: guest.pick,
        nonce: guest.nonce,
      });

      const scheduled = world.queued[0];
      expect(scheduled).toBeDefined();
      const job = scheduled!.data as CycleCloseJob;

      // The deadline arrives and the job runs — exactly as BullMQ would run it.
      await world.games.closeCycle(job, new Date(new Date(job.closesAt).getTime() + MINUTE));

      const [row] = await dataSource.query<
        { state: string; winner_id: string | null; forfeited_by: string | null }[]
      >(`SELECT state, winner_id, forfeited_by FROM rps_games WHERE id = $1`, [game.id]);
      expect(row?.state).toBe('Finished');
      expect(row?.winner_id).toBe(GUEST);
      expect(row?.forfeited_by).toBe(ORGANIZER);

      // `RPS-5`, TASK-211: the loser's 100% is proposed, and the event waits for them.
      expect(await shares(eventId)).toEqual({ organizer: 100, guest: 0 });
      expect(await eventState(eventId)).toBe('PartiallyAccepted');
      expect(world.answerExpiry.scheduleInviteExpiry).toHaveBeenCalledTimes(1);
      const [question] = await dataSource.query<
        { user_id: string; kind: string; loser_pct: number; answer: string | null }[]
      >(
        `SELECT user_id, kind, loser_pct, answer FROM rps_payment_confirmations WHERE event_id = $1`,
        [eventId],
      );
      expect(question).toEqual({
        user_id: ORGANIZER,
        kind: 'result',
        loser_pct: 100,
        answer: null,
      });

      // The organizer lost, and says Yes: now the event is decided.
      await world.payments.confirm(ORGANIZER, eventId, true);
      expect(await eventState(eventId)).toBe('Confirmed');

      /*
       * The scheme is no longer `RPS_CHALLENGE`: that code means "waiting for a
       * game", and this game has finished — `event_cost_shares_deferred_check`
       * enforces exactly that. What records that a *game* decided it is the
       * append-only transition log, which is where it cannot be overwritten.
       */
      const [terms] = await dataSource.query<{ scheme_code: string }[]>(
        `SELECT scheme_code FROM event_cost_shares WHERE event_id = $1`,
        [eventId],
      );
      expect(terms?.scheme_code).toBe('CUSTOM');

      const [transition] = await dataSource.query<{ trigger: string; to_state: string }[]>(
        `SELECT trigger, to_state FROM event_state_transitions
          WHERE event_id = $1 ORDER BY id DESC LIMIT 1`,
        [eventId],
      );
      expect(transition).toMatchObject({ trigger: 'rps_resolved', to_state: 'Confirmed' });
    });

    it('is a no-op when the window it was scheduled for has been replaced', async () => {
      const world = build();
      const { eventId } = await seedDateEvent();
      const game = await world.games.create({
        eventId,
        challengerId: ORGANIZER,
        challengeeId: GUEST,
      });
      // Since P60 accepting opened cycle 1; the room's start is a no-op.
      await world.games.start(game.id);
      const job = world.queued[0]!.data as CycleCloseJob;

      await dataSource.query(
        `UPDATE rps_cycles SET closes_at = closes_at + interval '10 minutes'
          WHERE game_id = $1 AND cycle_no = 1`,
        [game.id],
      );
      await world.games.closeCycle(job, new Date(new Date(job.closesAt).getTime() + MINUTE));

      const [row] = await dataSource.query<{ state: string }[]>(
        `SELECT state FROM rps_games WHERE id = $1`,
        [game.id],
      );
      expect(row?.state).toBe('InProgress');
      expect(await eventState(eventId)).toBe('PartiallyAccepted');
    });
  });

  describe('countdown reminders (P60, RPS-4, PDD §9.2)', () => {
    it('are scheduled at cycle open, removed per seat on commit, and refused if they survive', async () => {
      const world = build();
      const { eventId } = await seedDateEvent();
      const openedAt = new Date();
      const game = await world.games.create(
        { eventId, challengerId: ORGANIZER, challengeeId: GUEST },
        openedAt,
      );

      // Accepting opened the window: no start was needed.
      const [row] = await dataSource.query<{ state: string; current_cycle: number }[]>(
        `SELECT state, current_cycle FROM rps_games WHERE id = $1`,
        [game.id],
      );
      expect(row).toEqual({ state: 'InProgress', current_cycle: 1 });

      const queue = realQueues.queueFor(GAME_FORFEIT_QUEUE);
      const reminderJobs = world.queued
        .filter((entry) => entry.name === 'cycle-reminder')
        .map((entry) => entry.data as CycleReminderJob);
      expect(reminderJobs.map((job) => [job.seat, job.offsetMinutes])).toEqual([
        ['challenger', 10],
        ['challengee', 10],
        ['challenger', 1],
        ['challengee', 1],
      ]);
      for (const job of reminderJobs) {
        const stored = await queue.getJob(jobIdFor(reminderKey(job)));
        expect(await stored?.getState()).toBe('delayed');
        // T-10 fires 20 minutes in, T-1 29 minutes in — within a second of scheduling.
        const expected = (30 - job.offsetMinutes) * MINUTE;
        expect(Math.abs((stored?.opts.delay ?? 0) - expected)).toBeLessThan(1_000);
      }

      // The organizer commits: their two reminders are gone, the guest's remain.
      const organizer = seal('rock');
      await world.games.commit({ gameId: game.id, userId: ORGANIZER, commit: organizer.commit });
      for (const job of reminderJobs) {
        const stored = await queue.getJob(jobIdFor(reminderKey(job)));
        if (job.seat === 'challenger') expect(stored).toBeUndefined();
        else expect(await stored?.getState()).toBe('delayed');
      }

      // A reminder for the organizer that survived removal — an edited offset,
      // a Redis blink — is refused under the row lock.
      const ten = new Date(openedAt.getTime() + 20 * MINUTE);
      const survivor = reminderJobs.find((job) => job.seat === 'challenger')!;
      await expect(world.reminders.deliver(survivor, ten)).resolves.toBe('skipped_committed');
      // The guest's is still true, and is sent.
      const guestReminder = reminderJobs.find((job) => job.seat === 'challengee')!;
      await expect(world.reminders.deliver(guestReminder, ten)).resolves.toBe('sent');
      expect(world.countdown).toHaveBeenCalledTimes(1);
      expect(world.countdown).toHaveBeenCalledWith(
        expect.objectContaining({ id: game.id }),
        expect.objectContaining({ seat: 'challengee', cycleNo: 1, minutesLeft: 10 }),
      );

      // Once the window resolves, even the guest's reminder says nothing.
      const guest = seal('paper');
      await world.games.commit({ gameId: game.id, userId: GUEST, commit: guest.commit });
      await world.games.reveal({ gameId: game.id, userId: ORGANIZER, ...organizer });
      await world.games.reveal({ gameId: game.id, userId: GUEST, ...guest });
      const last = reminderJobs.find(
        (job) => job.seat === 'challengee' && job.offsetMinutes === 1,
      )!;
      await expect(
        world.reminders.deliver(last, new Date(openedAt.getTime() + 29 * MINUTE)),
      ).resolves.toBe('skipped_stale');
    });
  });

  describe('the outage fallback (PDD §9.2)', () => {
    it('proposes FIFTY_FIFTY to both rather than forfeiting an unplayable window', async () => {
      const world = build();
      const { eventId } = await seedDateEvent();
      const game = await world.games.create({
        eventId,
        challengerId: ORGANIZER,
        challengeeId: GUEST,
      });
      // Since P60 accepting opened cycle 1; the room's start is a no-op.
      await world.games.start(game.id);
      const job = world.queued[0]!.data as CycleCloseJob;

      /*
       * The server was last seen two hours before the window closed, and the
       * game started before that — past the sixty-minute grace on both counts,
       * because the clock runs from the later of the two.
       */
      const closesAt = new Date(job.closesAt);
      world.heartbeatAt(new Date(closesAt.getTime() - 120 * MINUTE));
      await dataSource.query(
        `UPDATE rps_games SET started_at = $2, created_at = $2 WHERE id = $1`,
        [game.id, new Date(closesAt.getTime() - 150 * MINUTE)],
      );

      await world.games.closeCycle(job, new Date(closesAt.getTime() + MINUTE));

      const [row] = await dataSource.query<
        { state: string; fallback_reason: string | null; winner_id: string | null }[]
      >(`SELECT state, fallback_reason, winner_id FROM rps_games WHERE id = $1`, [game.id]);
      expect(row?.state).toBe('Fallback');
      expect(row?.fallback_reason).toBe('server_outage');
      // Nobody won: a fallback is not a result, and naming a winner would put
      // somebody's name against a match that was never played.
      expect(row?.winner_id).toBeNull();

      expect(await shares(eventId)).toEqual({ organizer: 50, guest: 50 });
      // TASK-211: the 50/50 is proposed to both, and confirms on the second Yes.
      expect(await eventState(eventId)).toBe('PartiallyAccepted');
      await world.payments.confirm(GUEST, eventId, true);
      expect(await eventState(eventId)).toBe('PartiallyAccepted');
      await world.payments.confirm(ORGANIZER, eventId, true);
      expect(await eventState(eventId)).toBe('Confirmed');
      const [terms] = await dataSource.query<{ scheme_code: string }[]>(
        `SELECT scheme_code FROM event_cost_shares WHERE event_id = $1`,
        [eventId],
      );
      expect(terms?.scheme_code).toBe('FIFTY_FIFTY');
    });

    it('sweeps a live game whose deadline is still hours away', async () => {
      const world = build();
      const { eventId } = await seedDateEvent();
      const game = await world.games.create({
        eventId,
        challengerId: ORGANIZER,
        challengeeId: GUEST,
      });
      // Since P60 accepting opened cycle 1; the room's start is a no-op.
      await world.games.start(game.id);

      const now = new Date();
      world.heartbeatAt(new Date(now.getTime() - 120 * MINUTE));
      await dataSource.query(
        `UPDATE rps_games SET started_at = $2, created_at = $2 WHERE id = $1`,
        [game.id, new Date(now.getTime() - 150 * MINUTE)],
      );

      expect(await world.games.sweepOutages(now)).toBe(1);
      // TASK-211: proposed, not confirmed — both people are asked.
      expect(await eventState(eventId)).toBe('PartiallyAccepted');

      // A second sweep finds nothing: the game is no longer live.
      expect(await world.games.sweepOutages(new Date(now.getTime() + MINUTE))).toBe(0);
    });
  });

  describe('the log (RPS-6)', () => {
    it('reads back a whole match in order, with no gaps', async () => {
      const world = build({ 'rps.best_of': 1 });
      const { eventId } = await seedDateEvent();
      const game = await world.games.create({
        eventId,
        challengerId: ORGANIZER,
        challengeeId: GUEST,
      });
      // Since P60 accepting opened cycle 1; the room's start is a no-op.
      await world.games.start(game.id);

      const hands: [string, ReturnType<typeof seal>][] = [
        [ORGANIZER, seal('rock')],
        [GUEST, seal('scissors')],
      ];
      for (const [userId, hand] of hands) {
        await world.games.commit({ gameId: game.id, userId, commit: hand.commit });
      }
      for (const [userId, hand] of hands) {
        await world.games.reveal({ gameId: game.id, userId, pick: hand.pick, nonce: hand.nonce });
      }

      const entries = await logOf(game.id);
      expect(entries.map((entry) => entry.kind)).toEqual([
        'game_created',
        'cycle_opened',
        'commit',
        'commit',
        'reveal',
        'reveal',
        'cycle_resolved',
        'match_decided',
      ]);
      /*
       * Dense and ascending. `seq` comes from the writer under the game's row
       * lock, so a gap would mean a lost append — visible, rather than an
       * ambiguous order nobody could detect.
       */
      expect(entries.map((entry) => entry.seq)).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);

      const [row] = await dataSource.query<{ winner_id: string | null }[]>(
        `SELECT winner_id FROM rps_games WHERE id = $1`,
        [game.id],
      );
      expect(row?.winner_id).toBe(ORGANIZER);
    });

    /*
     * Cassandra has no triggers, and an INSERT at a used primary key is an
     * upsert — so "immutable" here cannot mean "the database refuses", the way
     * it does for `admin_audit`. It means the application has no path that
     * reaches this, which `rps-game-log.test.ts` asserts against the shipped
     * source. This test states the other half honestly: what a hand holding the
     * keyspace's credentials could still do, and therefore why `seq` is
     * assigned under the game's row lock and never read from a clock two
     * writers could sample at the same millisecond.
     */
    it('would let a writer at the keyspace replace an entry, which is why seq is locked, not clocked', async () => {
      const world = build();
      const { eventId } = await seedDateEvent();
      const game = await world.games.create({
        eventId,
        challengerId: ORGANIZER,
        challengeeId: GUEST,
      });

      // Since P60 accepting opens cycle 1, so a new game's log holds two entries.
      const before = await logOf(game.id);
      expect(before.map((entry) => [entry.seq, entry.kind])).toEqual([
        [0, 'game_created'],
        [1, 'cycle_opened'],
      ]);

      await cassandra.execute(
        `INSERT INTO rps_game_log (game_id, seq, logged_at, kind) VALUES (?, ?, ?, ?)`,
        [game.id, 0, new Date(), 'cancelled'],
        { prepare: true },
      );
      // Still two rows: the INSERT replaced seq 0 rather than adding a third.
      const after = await logOf(game.id);
      expect(after.map((entry) => [entry.seq, entry.kind])).toEqual([
        [0, 'cancelled'],
        [1, 'cycle_opened'],
      ]);

      // And the application never does this: the service that writes the table
      // exposes append, appendAll and entriesFor, and nothing else.
      expect(
        Object.getOwnPropertyNames(RpsGameLogService.prototype)
          .filter((name) => name !== 'constructor')
          .toSorted(),
      ).toEqual(['append', 'appendAll', 'entriesFor']);
    });
  });
});
