/* oxlint-disable no-await-in-loop -- a match is a sequence of moves, each
   decided before the next is made. */
/**
 * The RPS challenge lifecycle from the Date Event form — PRD §7.1 steps 1–6
 * against a real PostgreSQL, Redis and Cassandra, with the room mocked
 * (`RPS-1`, `CS-2`; PDD §9.1; P61 · TASK-061, ADR-069).
 *
 * > 1–2. A Date Event with a product as its Theme, a venue and an invitee.
 * > 3. Cost scheme **RPS Challenge**; other cost inputs hide.
 * > 4. Submit → the invitee receives event details, product pictures and an
 * >    Accept / Reject form.
 * > 5. Accept → both receive a **Play** deep link; best-of-3 with 30-minute cycles.
 * > 6. Result → loser share = 100%, event state = Confirmed.
 *
 * TASK-211 (PRD §12 q1335 D1, q1338): step 6 now waits for the loser. The
 * result proposes 100% and asks; the loser's Yes is what confirms it, and
 * `event.confirmed` — settlement's only trigger — is published once.
 *
 * and the other branch of PDD §9.1: **Reject → event cancelled → organizer
 * notified**.
 *
 * ## What is real, and what "a mocked room" means here
 *
 * Real: `NegotiationService`, `InvitationService`, `InvitationDispatcher`,
 * `InvitationRespondedListener`, `SchemeCatalogService`, `RpsBindingProvider`,
 * `EventNegotiationProvider`, `RpsChallengeListener`, `GameService`,
 * `GameEvents`, `RpsReminders`, the game log on Cassandra, the forfeit queue on
 * Redis and every migration these tables come from. The room is **not**
 * running: PDD §9.2 makes the room a view, so the two players act exactly as
 * their clients do — commit and reveal on their own routes' service — and the
 * room's one read (`roomView`) is parsed with its contracts schema. The event
 * bus is an in-process recorder that delivers `event.participant.responded` to
 * both subscribers, and can deliver it twice, which is what Redis Streams'
 * at-least-once delivery does. The notification engine is a recorder: what is
 * under test is which template goes to whom carrying what.
 *
 * Faked: the capability resolver (a set of denied keys), product and media
 * reads, display names, and the contact vault (identity's cipher).
 */

import { randomBytes } from 'node:crypto';
import { Client as CassandraClient } from 'cassandra-driver';
import { Redis } from 'ioredis';
import { DataSource } from 'typeorm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  RPS_NONCE_BYTES,
  RpsRoomViewSchema,
  type DomainEventEnvelope,
  type FeatureKey,
  type RpsHandKind,
} from '@jeiger/contracts';
import { rpsCommitHash } from '@jeiger/contracts/crypto';

import { CqlMigrationRunner } from '../../src/infra/cassandra/cql-migration.runner.js';
import { dataSourceOptionsFrom } from '../../src/infra/database/data-source.options.js';
import { QueueService } from '../../src/infra/queue/queue.service.js';
import { redisOptionsFor } from '../../src/infra/redis/redis.factory.js';
import type { RedisConnection } from '../../src/infra/redis/redis.types.js';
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
import { RpsNotificationCopy1789003400000 } from '../../src/migrations/1789003400000-RpsNotificationCopy.js';
import { RpsChallengeInvitationCopy1789003500000 } from '../../src/migrations/1789003500000-RpsChallengeInvitationCopy.js';
import { CreateRpsPaymentConfirmations1789012580000 } from '../../src/migrations/1789012580000-CreateRpsPaymentConfirmations.js';
import { cqlMigrationsFor } from '../../src/migrations/cql/index.js';
import { RpsBindingProvider } from '../../src/modules/costshare/binding/rps-binding.provider.js';
import { RpsPaymentService } from '../../src/modules/costshare/binding/rps-payment.service.js';
import { ProposalNotifier } from '../../src/modules/costshare/invitations/proposal-notifier.service.js';
import { CostShareEvents } from '../../src/modules/costshare/cost-share.events.js';
import { CostShareStore } from '../../src/modules/costshare/cost-share.store.js';
import { CostShareRejectedError } from '../../src/modules/costshare/costshare-errors.js';
import { EstimateService } from '../../src/modules/costshare/estimate/estimate.service.js';
import { InvitationContentService } from '../../src/modules/costshare/invitations/invitation-content.service.js';
import {
  InvitationDispatcher,
  type IssuedInvitation,
} from '../../src/modules/costshare/invitations/invitation-dispatcher.service.js';
import { InvitationRespondedListener } from '../../src/modules/costshare/invitations/invitation-responded.listener.js';
import { InvitationService } from '../../src/modules/costshare/invitations/invitation.service.js';
import { NegotiationService } from '../../src/modules/costshare/negotiation/negotiation.service.js';
import { SchemeCatalogService } from '../../src/modules/costshare/schemes/scheme-catalog.service.js';
import { EventStore } from '../../src/modules/event/event.store.js';
import { EventService } from '../../src/modules/event/lifecycle/event.service.js';
import { EventGameCancelProvider } from '../../src/modules/event/negotiation/event-game-cancel.provider.js';
import { EventOnlineRules } from '../../src/modules/event/online/event-online-rules.js';
import { OfficialEventRules } from '../../src/modules/event/official/official-event-rules.js';
import { EventNegotiationProvider } from '../../src/modules/event/negotiation/event-negotiation.provider.js';
import { DateEventMatchRegistry } from '../../src/modules/event/participants/date-event-match.registry.js';
import { RpsChallengeListener } from '../../src/modules/game/challenge/rps-challenge.listener.js';
import { GameEvents } from '../../src/modules/game/game.events.js';
import { GAME_FORFEIT_QUEUE } from '../../src/modules/game/game.jobs.js';
import { GameMetrics } from '../../src/modules/game/game-metrics.js';
import { RpsBanterService } from '../../src/modules/game/banter/rps-banter.service.js';
import { GameService } from '../../src/modules/game/game.service.js';
import { RpsReminders } from '../../src/modules/game/reminders/rps-reminders.service.js';
import { RpsGameLogService } from '../../src/modules/game/rps-game-log.service.js';
import { RpsGameStore } from '../../src/modules/game/rps-game.store.js';
import { fakeConfig as fakeEventConfig } from '../modules/event/support/event-fakes.js';

const env = {
  DATABASE_URL: process.env['DATABASE_URL'] ?? '',
  DATABASE_POOL_MAX: 5,
  OTEL_SERVICE_NAME: 'jeiger-api-integration',
};

const ORGANIZER = 'ca000000-0000-4000-8000-00000000c001';
const GUEST = 'ca000000-0000-4000-8000-00000000c002';
const WINE = 'cccccccc-0000-4000-8000-00000000c061';
const VENUE = 'dddddddd-0000-4000-8000-00000000d061';
const WINE_IMAGE = 'https://cdn.jeiger.com/media/wine/medium.webp';
const WEB = 'https://jeiger.com';
const HOUR = 3_600_000;
const ACTOR = { userId: ORGANIZER, entitlement: { userId: ORGANIZER, country: 'DE' } };
const CONTEXT = { region: 'DE' };

let dataSource: DataSource;
let cassandra: CassandraClient;
let queueConnection: RedisConnection;
let realQueues: QueueService;

type Trigger = {
  templateKey: string;
  recipients: { userId?: string; email?: string }[];
  variables: Record<string, unknown>;
  idempotencyKey: string;
};

function build(config: Record<string, unknown> = {}) {
  const values: Record<string, unknown> = {
    'costshare.pct_steps': [10, 20, 30, 40, 50, 60, 70, 80, 90, 100],
    'event.invite_expiry_hours': 72,
    'event.counter_proposal_max_rounds': 3,
    'notification.web_base_url': WEB,
    'date_event.require_match': false,
    'rps.best_of': 3,
    'rps.cycle_minutes': 30,
    'rps.double_no_pick': 'replay',
    'rps.outage_grace_minutes': 60,
    'rps.reminders': [10, 1],
    ...config,
  };
  const configStore = { get: async (key: string) => values[key] } as never;

  // The event bus, delivering at least once.
  const published: DomainEventEnvelope[] = [];
  const bus = {
    publish: vi.fn(async (input: Omit<DomainEventEnvelope, 'id'>) => {
      const envelope = {
        id: `env-${String(published.length + 1)}`,
        ...input,
      } as DomainEventEnvelope;
      published.push(envelope);
      return { id: envelope.id, streamId: '1-0' };
    }),
  };
  const triggers: Trigger[] = [];
  const notifications = {
    trigger: vi.fn(async (trigger: Trigger) => {
      triggers.push(trigger);
      return { notificationId: 'n', enqueued: 1 };
    }),
  };

  const eventStore = new EventStore(dataSource);
  const port = new EventNegotiationProvider(
    eventStore,
    { loadEditable: async () => undefined } as never,
    {
      seal: (_field: string, value: string) => ({ envelope: Buffer.from(value), index: value }),
      open: (_field: string, envelope: Buffer) => envelope.toString(),
    } as never,
    { updated: vi.fn(async () => undefined) } as never,
  );
  const store = new CostShareStore(dataSource);

  const denied = new Set<FeatureKey>();
  const resolver = {
    can: async (_context: unknown, key: FeatureKey) =>
      denied.has(key) ? { allowed: false, reason: 'flag' } : { allowed: true },
  };
  const products = {
    getPublic: async (id: string) => ({
      id,
      name: 'Riesling',
      priceMinor: '4000',
      currency: 'EUR',
      images: [`m-${id}`],
    }),
  };
  const media = {
    cardsFor: async (ids: readonly string[]) =>
      new Map(ids.map((id) => [id, { variants: { medium: { url: WINE_IMAGE } } }])),
  };
  const venues = {
    pricingOf: async () => null,
    bookingProfile: async (id: string) =>
      id === VENUE ? { id, name: 'Weinbar', bookable: true } : undefined,
  };
  const content = new InvitationContentService(
    port,
    {
      displayNamesOf: async () =>
        new Map([
          [ORGANIZER, 'Olivia'],
          [GUEST, 'Ana'],
        ]),
    } as never,
    media as never,
    products as never,
    venues as never,
  );
  const realDispatcher = new InvitationDispatcher(
    port,
    content,
    configStore,
    notifications as never,
  );
  const issued: IssuedInvitation[] = [];
  const dispatcher = {
    dispatch: async (...args: Parameters<InvitationDispatcher['dispatch']>) => {
      issued.push(...args[2]);
      return realDispatcher.dispatch(...args);
    },
  };
  const matches = new DateEventMatchRegistry(configStore);
  const negotiation = new NegotiationService(
    dataSource,
    port,
    store,
    new SchemeCatalogService(
      dataSource,
      store,
      resolver as never,
      { record: async () => undefined } as never,
    ),
    new EstimateService(products as never, venues as never),
    configStore,
    { add: vi.fn(async () => ({})) } as never,
    new CostShareEvents(bus as never),
    dispatcher as never,
    { record: vi.fn(async () => undefined) } as never,
    {
      decided: vi.fn(async () => undefined),
      roundExpired: vi.fn(async () => undefined),
      eventExpired: vi.fn(async () => undefined),
    } as never,
    matches,
  );
  const invitations = new InvitationService(
    port,
    negotiation,
    content,
    store,
    configStore,
    venues as never,
  );

  // The game, as `api-core` and `api-worker` build it.
  const binding = new RpsBindingProvider(
    store,
    port,
    new CostShareEvents(bus as never),
    { record: vi.fn(async () => undefined) } as never,
    configStore,
    negotiation,
  );
  // TASK-211: the loser's answer, and "Cancel the date" through the event
  // module's real cancel (its row lock and state re-check). `beforeGameCancel`
  // runs between cost share's check and that cancel — where a race lands.
  const eventBus = {
    published: vi.fn(async () => undefined),
    updated: vi.fn(async () => undefined),
    cancelled: vi.fn(async () => undefined),
  };
  const eventConfig = fakeEventConfig({ 'event.cancel_cutoff_minutes': 0 });
  const rbac = { can: vi.fn(async () => false) };
  const eventService = new EventService(
    dataSource,
    eventStore,
    { loadEditable: async () => undefined } as never,
    {} as never,
    eventConfig,
    rbac as never,
    { record: vi.fn(async () => undefined) } as never,
    eventBus as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    { assign: async () => [], assignedTo: async () => [] } as never,
    { ancestors: async () => [], get: async () => undefined } as never,
    { trigger: vi.fn(async () => ({ notificationId: 'n', enqueued: 1 })) } as never,
    {} as never,
    { record: async () => undefined } as never,
    new EventOnlineRules(eventConfig),
    {} as never,
    matches,
    { displayNamesOf: async () => new Map() } as never,
    new OfficialEventRules({ allowsFeature: async () => true } as never, rbac as never),
    {} as never,
  );
  const realCancels = new EventGameCancelProvider(eventService);
  const hooks: { beforeGameCancel?: () => Promise<void> } = {};
  const payments = new RpsPaymentService(
    dataSource,
    port,
    {
      cancelAsGameLoser: async (eventId: string, userId: string, reason: string) => {
        await hooks.beforeGameCancel?.();
        return realCancels.cancelAsGameLoser(eventId, userId, reason);
      },
    },
    store,
    binding,
    configStore,
    new ProposalNotifier(port, content, notifications as never),
  );
  const gameStore = new RpsGameStore(dataSource);
  const events = new GameEvents(bus as never, notifications as never, port);
  const metrics = new GameMetrics();
  const reminders = new RpsReminders(gameStore, realQueues, configStore, events, metrics);
  const deadlines = new Map<string, string>();
  const redis = {
    get: async (key: string) => deadlines.get(key) ?? null,
    set: async (key: string, value: string) => {
      deadlines.set(key, value);
      return 'OK' as const;
    },
    del: async (key: string) => (deadlines.delete(key) ? 1 : 0),
  };
  const games = new GameService(
    gameStore,
    new RpsGameLogService({
      for: () => ({
        execute: (cql: string, params: readonly unknown[] = [], options = {}) =>
          cassandra.execute(cql, [...params], { ...options, prepare: true }),
      }),
    } as never),
    configStore,
    realQueues,
    events,
    { lastSeenAt: async () => null, beat: async () => undefined } as never,
    binding,
    redis as never,
    reminders,
    metrics,
    // P84c's trash-talk bot, off — the state a fresh deployment is in.
    new RpsBanterService(gameStore, configStore, { isOn: async () => false } as never, null),
  );

  const challenges = new RpsChallengeListener(games, binding, port);
  const responded = new InvitationRespondedListener(port, store, content, notifications as never);
  let delivered = 0;

  return {
    negotiation,
    invitations,
    games,
    payments,
    eventBus,
    hooks,
    matches,
    denied,
    triggers,
    published,
    issued,
    /** Hand every `event.participant.responded` not yet delivered to both subscribers. */
    async deliver(): Promise<void> {
      for (const envelope of published.slice(delivered)) {
        delivered += 1;
        if (envelope.name !== 'event.participant.responded') continue;
        await challenges.onResponded(envelope);
        await responded.onResponded(envelope);
      }
    },
    /** Redis Streams' at-least-once: the same message, again. */
    async redeliver(name: DomainEventEnvelope['name']): Promise<void> {
      for (const envelope of published.filter((entry) => entry.name === name)) {
        await challenges.onResponded(envelope);
      }
    },
  };
}

/** PRD §7.1 steps 1–2: a published Date Event, a product as its Theme, a venue, an invitee. */
async function seedDateEvent(invitee: { userId: string | null } = { userId: GUEST }) {
  const [event] = await dataSource.query<{ id: string }[]>(
    `INSERT INTO events (type, status, organizer_user_id, title, starts_at, duration_min,
                         timezone, currency, venue_business_id, published_at)
     VALUES ('date', 'published', $1, 'Dinner at Weinbar', $2, 90, 'Europe/Berlin', 'EUR', $3, now())
     RETURNING id`,
    [ORGANIZER, new Date(Date.now() + 96 * HOUR), VENUE],
  );
  const eventId = event!.id;
  await dataSource.query(
    `INSERT INTO event_themes (event_id, product_id, position) VALUES ($1, $2, 0)`,
    [eventId, WINE],
  );
  const [participant] = await dataSource.query<{ id: string }[]>(
    `INSERT INTO event_participants (event_id, user_id, name, email_encrypted, email_index)
     VALUES ($1, $2, 'Ana', $3, $4)
     RETURNING id`,
    [eventId, invitee.userId, Buffer.from('ana@example.org'), `idx-${eventId}`],
  );
  return { eventId, participantId: participant!.id };
}

function seal(pick: RpsHandKind): { pick: RpsHandKind; nonce: string; commit: string } {
  const nonce = randomBytes(RPS_NONCE_BYTES).toString('hex');
  return { pick, nonce, commit: rpsCommitHash(pick, nonce) };
}

/**
 * PRD §7.1 steps 1–6 without the assertions: the challenge is sent, accepted
 * and played; the organizer wins, so the guest is asked to pay.
 */
async function playToResult(world: ReturnType<typeof build>): Promise<string> {
  const { eventId, participantId } = await seedDateEvent();
  await world.negotiation.setTerms(ACTOR, eventId, { eventType: 'date', scheme: 'RPS_CHALLENGE' });
  await world.negotiation.send(ACTOR, eventId, { eventType: 'date' });
  const [token] = world.issued.map((invitation) => invitation.token);
  await world.invitations.respondByToken(
    eventId,
    { participantId, token: token!, action: 'approve' },
    CONTEXT,
  );
  await world.deliver();
  const gameId = (await world.games.byEvent(eventId))!.id;
  for (let cycle = 1; cycle <= 2; cycle += 1) {
    const organizer = seal('rock');
    const guest = seal('scissors');
    await world.games.commit({ gameId, userId: ORGANIZER, commit: organizer.commit });
    await world.games.commit({ gameId, userId: GUEST, commit: guest.commit });
    await world.games.reveal({
      gameId,
      userId: ORGANIZER,
      pick: organizer.pick,
      nonce: organizer.nonce,
    });
    await world.games.reveal({ gameId, userId: GUEST, pick: guest.pick, nonce: guest.nonce });
  }
  return eventId;
}

async function row<T>(sql: string, params: unknown[]): Promise<T | undefined> {
  const [found] = await dataSource.query<T[]>(sql, params);
  return found;
}

async function refusal(work: () => Promise<unknown>): Promise<CostShareRejectedError> {
  try {
    await work();
  } catch (error) {
    if (error instanceof CostShareRejectedError) return error;
    throw error;
  }
  throw new Error('expected a refusal');
}

describe('the RPS challenge lifecycle (PRD §7.1, RPS-1)', () => {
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
        RpsNotificationCopy1789003400000,
        RpsChallengeInvitationCopy1789003500000,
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
    await new CqlMigrationRunner(cassandra).run(
      process.env['CASSANDRA_KEYSPACE_GAME'] ?? '',
      cqlMigrationsFor('game'),
    );

    queueConnection = new Redis(
      process.env['REDIS_URL'] ?? '',
      redisOptionsFor('queue', 'integration'),
    );
    realQueues = new QueueService(queueConnection);
  }, 300_000);

  afterAll(async () => {
    if (dataSource.isInitialized) await dataSource.destroy();
    await cassandra.shutdown();
    await realQueues.queueFor(GAME_FORFEIT_QUEUE).obliterate({ force: true });
    await realQueues.onApplicationShutdown();
    await queueConnection.quit();
  });

  beforeEach(async () => {
    await dataSource.query('TRUNCATE rps_games, events, event_cost_shares CASCADE');
    await cassandra.execute('TRUNCATE rps_game_log');
  });

  it('steps 1–6: challenge sent, accepted by link, game created, best of 3 played, loser pays, Confirmed', async () => {
    const world = build();
    const { eventId, participantId } = await seedDateEvent();

    // Step 3 — the RPS Challenge takes no other cost input.
    const override = await refusal(() =>
      world.negotiation.setTerms(ACTOR, eventId, {
        eventType: 'date',
        scheme: 'RPS_CHALLENGE',
        estimatedCostOverrideMinor: 9000,
      }),
    );
    expect(override.details?.errors?.map((entry) => entry.code)).toEqual(['unexpected_input']);
    const terms = await world.negotiation.setTerms(ACTOR, eventId, {
      eventType: 'date',
      scheme: 'RPS_CHALLENGE',
    });
    expect(terms.rows.map((entry) => entry.pct)).toEqual([null, null]);
    expect(terms.errors).toEqual([]);

    // Step 4 — submit: one message, the challenge, with details, pictures and the form link.
    await expect(
      world.negotiation.send(ACTOR, eventId, { eventType: 'date' }),
    ).resolves.toMatchObject({ state: 'Sent' });
    expect(world.triggers.map((trigger) => trigger.templateKey)).toEqual(['new.rps_challenge']);
    const [token] = world.issued.map((invitation) => invitation.token);
    expect(world.triggers[0]).toMatchObject({
      recipients: [{ userId: GUEST, email: 'ana@example.org' }],
      variables: {
        challengerName: 'Olivia',
        eventTitle: 'Dinner at Weinbar',
        venueName: 'Weinbar',
        products: [{ name: 'Riesling', priceText: '€40.00', imageUrl: WINE_IMAGE }],
        inviteUrl: `${WEB}/i/${eventId}?t=${token}`,
      },
    });
    const form = await world.invitations.viewByToken(eventId, token!, CONTEXT);
    expect(form.form.actions).toEqual(expect.arrayContaining(['approve', 'reject']));
    world.triggers.length = 0;

    // Step 5 — Accept through the emailed link.
    await expect(
      world.invitations.respondByToken(
        eventId,
        { participantId, token: token!, action: 'approve' },
        CONTEXT,
      ),
    ).resolves.toMatchObject({ state: 'PartiallyAccepted' });
    await world.deliver();

    const game = await world.games.byEvent(eventId);
    expect(game).toMatchObject({
      challengerId: ORGANIZER,
      challengeeId: GUEST,
      state: 'InProgress',
      bestOf: 3,
      cycleMinutes: 30,
    });
    const gameId = game!.id;
    expect(world.published.map((envelope) => envelope.name)).toContain('game.created');
    const accepted = world.triggers.filter((trigger) => trigger.templateKey === 'new.rps_accepted');
    expect(accepted).toHaveLength(1);
    expect(accepted[0]).toMatchObject({
      recipients: [{ userId: ORGANIZER }, { userId: GUEST }],
      variables: { gameId, eventId, bestOf: 3, minutesLeft: 30 },
    });
    // The organizer also hears the answer, as for any invitation.
    expect(world.triggers.map((trigger) => trigger.templateKey)).toContain('new.event_decision');

    // At-least-once delivery: the same message again makes no second game and no second message.
    await world.redeliver('event.participant.responded');
    expect(
      await row<{ count: string }>(`SELECT count(*) AS count FROM rps_games WHERE event_id = $1`, [
        eventId,
      ]),
    ).toEqual({ count: '1' });
    expect(
      world.triggers.filter((trigger) => trigger.templateKey === 'new.rps_accepted'),
    ).toHaveLength(1);

    // The invitations' own timer falls due mid-match: the event waits on the game.
    await dataSource.query(
      `UPDATE events SET invite_expires_at = now() - interval '1 second' WHERE id = $1`,
      [eventId],
    );
    const due = await row<{ invite_expires_at: Date }>(
      `SELECT invite_expires_at FROM events WHERE id = $1`,
      [eventId],
    );
    await expect(
      world.negotiation.expire({ eventId, expiresAt: due!.invite_expires_at.toISOString() }),
    ).resolves.toBe(false);
    expect(
      (await row<{ state: string }>(`SELECT state FROM events WHERE id = $1`, [eventId]))?.state,
    ).toBe('PartiallyAccepted');

    // The mocked room: what it would read is a valid view of the open window.
    expect(RpsRoomViewSchema.safeParse(await world.games.roomView(gameId)).success).toBe(true);

    // Best of 3, played the way the clients play: commit on their own routes, then reveal.
    for (let cycle = 1; cycle <= 2; cycle += 1) {
      const organizer = seal('rock');
      const guest = seal('scissors');
      await world.games.commit({ gameId, userId: ORGANIZER, commit: organizer.commit });
      await world.games.commit({ gameId, userId: GUEST, commit: guest.commit });
      await world.games.reveal({
        gameId,
        userId: ORGANIZER,
        pick: organizer.pick,
        nonce: organizer.nonce,
      });
      await world.games.reveal({ gameId, userId: GUEST, pick: guest.pick, nonce: guest.nonce });
    }

    // Step 6 — the result proposes that the loser pays all of it, and asks them.
    expect(await world.games.byId(gameId)).toMatchObject({
      state: 'Finished',
      winnerId: ORGANIZER,
    });
    expect(
      (await row<{ state: string }>(`SELECT state FROM events WHERE id = $1`, [eventId]))?.state,
    ).toBe('PartiallyAccepted');
    expect(world.published.filter((envelope) => envelope.name === 'event.confirmed')).toEqual([]);
    expect(await world.payments.view(GUEST, eventId)).toMatchObject({
      stage: 'asked',
      kind: 'result',
      lost: true,
      loserPct: 100,
      canCancel: true,
    });
    expect(await world.payments.view(ORGANIZER, eventId)).toMatchObject({ stage: 'waiting' });

    // A forged answer: the winner cannot confirm the loser's payment (409).
    await expect(world.payments.confirm(ORGANIZER, eventId, true)).rejects.toMatchObject({
      reason: 'illegal_transition',
    });

    // TASK-211: the loser's Yes is what confirms it.
    await world.payments.confirm(GUEST, eventId, true);
    // …once: a second Yes has nothing left to answer.
    await expect(world.payments.confirm(GUEST, eventId, true)).rejects.toMatchObject({
      reason: 'illegal_transition',
    });
    expect(
      await row<{ organizer_share_pct: number }>(
        `SELECT organizer_share_pct FROM event_cost_shares WHERE event_id = $1`,
        [eventId],
      ),
    ).toEqual({ organizer_share_pct: 0 });
    expect(
      await row<{ share_pct: number }>(`SELECT share_pct FROM event_participants WHERE id = $1`, [
        participantId,
      ]),
    ).toEqual({ share_pct: 100 });
    expect(
      (await row<{ state: string }>(`SELECT state FROM events WHERE id = $1`, [eventId]))?.state,
    ).toBe('Confirmed');
    // P75: the confirmation is announced — the venue's booking trigger (PDD §8.5,
    // §7.1 step 6) listens for exactly this, and before P75 nothing published it.
    expect(
      world.published
        .filter((envelope) => envelope.name === 'event.confirmed')
        .map((envelope) => (envelope.payload as { eventId?: string }).eventId),
    ).toEqual([eventId]);
    expect(
      world.triggers
        .filter((trigger) => trigger.templateKey === 'new.rps_result')
        .flatMap((trigger) => trigger.recipients.map((recipient) => recipient.userId))
        .toSorted(),
    ).toEqual([ORGANIZER, GUEST].toSorted());
  });

  it('Cancel the date: the loser cancels through the event module; nothing is charged', async () => {
    const world = build();
    const eventId = await playToResult(world);

    await world.payments.cancel(GUEST, eventId);

    expect(
      await row<{ status: string; cancelled_by: string }>(
        `SELECT status, cancelled_by FROM events WHERE id = $1`,
        [eventId],
      ),
    ).toEqual({ status: 'cancelled', cancelled_by: GUEST });
    expect(world.eventBus.cancelled).toHaveBeenCalledWith(
      expect.objectContaining({ eventId, actorId: GUEST }),
    );
    expect(world.published.filter((envelope) => envelope.name === 'event.confirmed')).toEqual([]);
  });

  it('the loser’s Yes landing between Cancel’s check and its cancel wins: Confirmed, and Cancel gets 409', async () => {
    const world = build();
    const eventId = await playToResult(world);
    // Cost share's check has passed; the Yes commits before the event module cancels.
    world.hooks.beforeGameCancel = async () => {
      await world.payments.confirm(GUEST, eventId, true);
    };

    await expect(world.payments.cancel(GUEST, eventId)).rejects.toMatchObject({
      reason: 'illegal_transition',
    });

    expect(
      await row<{ status: string; state: string }>(
        `SELECT status, state FROM events WHERE id = $1`,
        [eventId],
      ),
    ).toEqual({ status: 'published', state: 'Confirmed' });
    expect(world.eventBus.cancelled).not.toHaveBeenCalled();
    expect(world.published.filter((envelope) => envelope.name === 'event.confirmed')).toHaveLength(
      1,
    );
    expect(
      await row<{ answer: string }>(
        `SELECT answer FROM rps_payment_confirmations WHERE event_id = $1 AND user_id = $2`,
        [eventId, GUEST],
      ),
    ).toEqual({ answer: 'yes' });
  });

  it('reject: the event is cancelled, no game is made, and the organizer hears new.rps_declined', async () => {
    const world = build();
    const { eventId, participantId } = await seedDateEvent();
    await world.negotiation.setTerms(ACTOR, eventId, {
      eventType: 'date',
      scheme: 'RPS_CHALLENGE',
    });
    await world.negotiation.send(ACTOR, eventId, { eventType: 'date' });
    const [token] = world.issued.map((invitation) => invitation.token);
    world.triggers.length = 0;

    await expect(
      world.invitations.respondByToken(
        eventId,
        { participantId, token: token!, action: 'reject' },
        CONTEXT,
      ),
    ).resolves.toMatchObject({ state: 'Cancelled' });
    await world.deliver();

    expect(
      (await row<{ state: string }>(`SELECT state FROM events WHERE id = $1`, [eventId]))?.state,
    ).toBe('Cancelled');
    expect(await world.games.byEvent(eventId)).toBeNull();
    expect(world.triggers).toEqual([
      {
        templateKey: 'new.rps_declined',
        recipients: [{ userId: ORGANIZER }],
        variables: { eventId, eventTitle: 'Dinner at Weinbar', challengeeName: 'Ana' },
        idempotencyKey: expect.stringMatching(/^responded:/u),
      },
    ]);
    // The spent link cannot be used to accept afterwards.
    expect(
      (
        await refusal(() =>
          world.invitations.respondByToken(
            eventId,
            { participantId, token: token!, action: 'approve' },
            CONTEXT,
          ),
        )
      ).reason,
    ).toBe('invitation_used');
  });

  it('asks rps.challenge through can() when the scheme is chosen and again at send (the rps_challenge flag)', async () => {
    const world = build();
    const { eventId } = await seedDateEvent();

    world.denied.add('rps.challenge');
    expect(
      (
        await refusal(() =>
          world.negotiation.setTerms(ACTOR, eventId, {
            eventType: 'date',
            scheme: 'RPS_CHALLENGE',
          }),
        )
      ).reason,
    ).toBe('capability');

    world.denied.clear();
    await world.negotiation.setTerms(ACTOR, eventId, {
      eventType: 'date',
      scheme: 'RPS_CHALLENGE',
    });
    world.denied.add('rps.challenge');
    expect(
      (await refusal(() => world.negotiation.send(ACTOR, eventId, { eventType: 'date' }))).reason,
    ).toBe('capability');
    expect(
      (await row<{ state: string }>(`SELECT state FROM events WHERE id = $1`, [eventId]))?.state,
    ).toBe('Draft');
    expect(world.triggers).toEqual([]);
  });

  it('refuses a challenge to somebody with no account, and — with require_match on and no check — to anybody', async () => {
    const noAccount = build();
    const { eventId } = await seedDateEvent({ userId: null });
    const error = await refusal(() =>
      noAccount.negotiation.setTerms(ACTOR, eventId, {
        eventType: 'date',
        scheme: 'RPS_CHALLENGE',
      }),
    );
    expect(error.details?.errors?.map((entry) => entry.code)).toEqual(['invitee_needs_account']);

    const strict = build({ 'date_event.require_match': true });
    const seeded = await seedDateEvent();
    await strict.negotiation.setTerms(ACTOR, seeded.eventId, {
      eventType: 'date',
      scheme: 'RPS_CHALLENGE',
    });
    const unmatched = await refusal(() =>
      strict.negotiation.send(ACTOR, seeded.eventId, { eventType: 'date' }),
    );
    expect(unmatched.details?.errors).toEqual([
      expect.objectContaining({ code: 'invitee_not_a_match', party: seeded.participantId }),
    ]);
    expect(strict.triggers).toEqual([]);

    // P67 registers the check; a match is then sendable.
    strict.matches.register({
      name: 'dating',
      isMatch: async (a, b) => a === ORGANIZER && b === GUEST,
    });
    await expect(
      strict.negotiation.send(ACTOR, seeded.eventId, { eventType: 'date' }),
    ).resolves.toMatchObject({ state: 'Sent' });
  });

  it('replaces the challenge copy only in rows no administrator has saved', async () => {
    await dataSource.query(
      `UPDATE notification_templates SET body = 'P60 copy', version = 0, updated_by = NULL
        WHERE key = 'new.rps_challenge' AND channel = 'email'`,
    );
    await dataSource.query(
      `UPDATE notification_templates SET body = 'An administrator''s words', version = 3,
              updated_by = $1
        WHERE key = 'new.rps_challenge' AND channel = 'sms'`,
      [ORGANIZER],
    );
    const runner = dataSource.createQueryRunner();
    try {
      await new RpsChallengeInvitationCopy1789003500000().up(runner);
    } finally {
      await runner.release();
    }

    const email = await row<{ body: string }>(
      `SELECT body FROM notification_templates WHERE key = 'new.rps_challenge' AND channel = 'email'`,
      [],
    );
    expect(email?.body).toContain('{{#each products}}');
    const sms = await row<{ body: string; version: number }>(
      `SELECT body, version FROM notification_templates WHERE key = 'new.rps_challenge' AND channel = 'sms'`,
      [],
    );
    expect(sms).toEqual({ body: "An administrator's words", version: 3 });
  });
});
