/* oxlint-disable no-await-in-loop -- migrations run in order, and fixture events are written one at a time so their order is the order asserted. */
/**
 * Analytics against PostgreSQL and Cassandra (P89 · `ANA-1`, `HOME-6`, `CS-9`,
 * `MON-5`) — the acceptance line: rollups tested with fixtures, a query per
 * read model, and the TTL verified.
 *
 * **Every migration, not a hand-listed subset.** The nightly pass reads
 * fifteen modules' tables, so this suite applies every file in
 * `src/migrations` in timestamp order; a suite that named the ones it needed
 * today would drift the first time any of those modules added a column (the
 * P57 and P86c lesson). Running every source's SQL against that schema is what
 * proves no source names a column that does not exist — the unit tests can
 * only prove the mapping.
 *
 * The Cassandra half uses the real `analytics` keyspace migrations and the
 * real `AnalyticsEventsService`, so the TTL checked is the one a row is
 * actually written with.
 */

import { randomUUID } from 'node:crypto';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { Client as CassandraClient } from 'cassandra-driver';
import { DataSource, type MigrationInterface } from 'typeorm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  ADMIN_ANALYTICS_DASHBOARDS,
  AnalyticsDashboardResponseSchema,
  COMMERCE_SURFACES,
  type AnalyticsDashboardResponse,
} from '@jeiger/contracts';

import type { CassandraService } from '../../src/infra/cassandra/cassandra.service.js';
import { CqlMigrationRunner } from '../../src/infra/cassandra/cql-migration.runner.js';
import { dataSourceOptionsFrom } from '../../src/infra/database/data-source.options.js';
import { cqlMigrationsFor } from '../../src/migrations/cql/index.js';
import { AdsAnalyticsSource } from '../../src/modules/ads/analytics/ads-analytics.source.js';
import { AiAnalyticsSource } from '../../src/modules/ai/analytics/ai-analytics.source.js';
import type { ActiveUsersService } from '../../src/modules/analytics/active-users.service.js';
import { AnalyticsEventsService } from '../../src/modules/analytics/analytics-events.service.js';
import { AnalyticsFactStore } from '../../src/modules/analytics/facts/analytics-fact.store.js';
import { AnalyticsReadService } from '../../src/modules/analytics/read/analytics-read.service.js';
import {
  CONTRIBUTOR_SOURCES,
  NightlyRollupService,
} from '../../src/modules/analytics/rollup/nightly-rollup.service.js';
import { StreamRollupService } from '../../src/modules/analytics/rollup/stream-rollup.service.js';
import { AnalyticsSourceRegistry } from '../../src/modules/analytics/sources/analytics-source.registry.js';
import { BusinessAnalyticsSource } from '../../src/modules/business/analytics/business-analytics.source.js';
import { CommerceAnalyticsSource } from '../../src/modules/commerce/analytics/commerce-analytics.source.js';
import type { ConfigStore } from '../../src/modules/config/config-store.service.js';
import { ContentAnalyticsSource } from '../../src/modules/content/analytics/content-analytics.source.js';
import { DatingAnalyticsSource } from '../../src/modules/dating/analytics/dating-analytics.source.js';
import { EventAnalyticsSource } from '../../src/modules/event/analytics/event-analytics.source.js';
import { GameAnalyticsSource } from '../../src/modules/game/analytics/game-analytics.source.js';
import { GroupAnalyticsSource } from '../../src/modules/group/analytics/group-analytics.source.js';
import { NetworkAnalyticsProvider } from '../../src/modules/group/networks/network-analytics.provider.js';
import { IdentityAnalyticsSource } from '../../src/modules/identity/analytics/identity-analytics.source.js';
import { RestaurantAnalyticsSource } from '../../src/modules/restaurant/analytics/restaurant-analytics.source.js';
import { ReceptionistAnalyticsSource } from '../../src/modules/ai/receptionist/receptionist-analytics.source.js';
import { RsvpAnalyticsSource } from '../../src/modules/rsvp/analytics/rsvp-analytics.source.js';
import { ServicesAnalyticsSource } from '../../src/modules/services/analytics/services-analytics.source.js';
import { SocialAnalyticsSource } from '../../src/modules/social/analytics/social-analytics.source.js';
import { TrustAnalyticsSource } from '../../src/modules/trust/analytics/trust-analytics.source.js';
import { FakeConfigStore } from '../modules/entitlement/support/fakes.js';
import { AnalyticsParentSubjects } from '../../src/modules/analytics/sources/parent-subjects.service.js';
import { OrganizationLocationsProvider } from '../../src/modules/business/organizations/organization-locations.provider.js';
import { OrganizationStore } from '../../src/modules/business/organizations/organization.store.js';

const env = {
  DATABASE_URL: process.env['DATABASE_URL'] ?? '',
  DATABASE_POOL_MAX: 5,
  OTEL_SERVICE_NAME: 'jeiger-api-integration',
};

const MIGRATIONS_DIR = join(import.meta.dirname, '../../src/migrations');
const BIZ = '0b1b1b1b-0000-4000-8000-000000000001';
const DAY = '2026-09-10';
const DAY_START = new Date(`${DAY}T00:00:00.000Z`);
const NOW = new Date('2026-09-12T02:30:00.000Z');
const RANGE = { from: DAY, to: DAY };

/** Every migration class in `src/migrations`, in the order TypeORM would run them. */
async function allMigrations(): Promise<MigrationInterface[]> {
  const files = readdirSync(MIGRATIONS_DIR)
    .filter((name) => /^\d+-.+\.ts$/u.test(name))
    .toSorted();
  const migrations: MigrationInterface[] = [];
  for (const file of files) {
    const module = (await import(pathToFileURL(join(MIGRATIONS_DIR, file)).href)) as Record<
      string,
      unknown
    >;
    for (const exported of Object.values(module)) {
      if (typeof exported === 'function' && /\d{13}$/u.test(exported.name)) {
        migrations.push(new (exported as new () => MigrationInterface)());
      }
    }
  }
  return migrations;
}

const metric = (view: AnalyticsDashboardResponse, key: string, currency: string | null = null) =>
  view.metrics.find((entry) => entry.metric === key && entry.currency === currency)?.total;

/** A UTC instant from a day and a time. */
const instant = (date: string, time: string): Date => new Date(`${date}T${time}.000Z`);

describe('analytics against PostgreSQL and Cassandra', () => {
  let dataSource: DataSource;
  let cassandra: CassandraClient;
  let events: AnalyticsEventsService;
  let store: AnalyticsFactStore;
  let nightly: NightlyRollupService;
  let read: AnalyticsReadService;
  const registry = new AnalyticsSourceRegistry();
  const config = new FakeConfigStore();
  const keyspace = process.env['CASSANDRA_KEYSPACE_ANALYTICS'] ?? '';

  const cassandraService = () =>
    ({
      for: () => ({
        execute: (cql: string, params: readonly unknown[] = [], options: object = {}) =>
          cassandra.execute(cql, [...params], { ...options, prepare: true }),
      }),
    }) as unknown as CassandraService;

  beforeAll(async () => {
    dataSource = new DataSource(dataSourceOptionsFrom(env));
    await dataSource.initialize();
    await dataSource.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public');
    await dataSource.query('CREATE EXTENSION IF NOT EXISTS postgis');
    const runner = dataSource.createQueryRunner();
    try {
      for (const migration of await allMigrations()) await migration.up(runner);
    } finally {
      await runner.release();
    }

    cassandra = new CassandraClient({
      contactPoints: [process.env['CASSANDRA_CONTACT_POINTS'] ?? ''],
      localDataCenter: process.env['CASSANDRA_LOCAL_DATACENTER'] ?? '',
      keyspace,
      protocolOptions: { port: Number(process.env['CASSANDRA_PORT'] ?? '9042') },
      credentials: {
        username: process.env['CASSANDRA_USERNAME'] ?? '',
        password: process.env['CASSANDRA_PASSWORD'] ?? '',
      },
    });
    await cassandra.connect();
    await new CqlMigrationRunner(cassandra).run(keyspace, cqlMigrationsFor('analytics'));

    const configStore = config as unknown as ConfigStore;
    events = new AnalyticsEventsService(cassandraService(), configStore);
    store = new AnalyticsFactStore(dataSource);
    const pricing = { priceFor: async () => null };
    const networks = new NetworkAnalyticsProvider(dataSource);
    for (const source of [
      new IdentityAnalyticsSource(registry, dataSource),
      new BusinessAnalyticsSource(registry, dataSource),
      new AdsAnalyticsSource(registry, dataSource),
      new ServicesAnalyticsSource(registry, dataSource),
      new RestaurantAnalyticsSource(registry, dataSource),
      new ReceptionistAnalyticsSource(registry, dataSource),
      new SocialAnalyticsSource(registry, dataSource),
      new GroupAnalyticsSource(registry, dataSource),
      new EventAnalyticsSource(registry, dataSource, networks),
      new RsvpAnalyticsSource(registry, dataSource, networks, {
        // The event module's answer, read from the real table: a donation's group (TASK-103d).
        factsFor: async (eventId: string) => {
          const [row] = await dataSource.query<{ group_id: string | null }[]>(
            'SELECT group_id FROM events WHERE id = $1',
            [eventId],
          );
          return row === undefined ? undefined : { groupId: row.group_id };
        },
      } as never),
      new ContentAnalyticsSource(registry, dataSource),
      new CommerceAnalyticsSource(registry, dataSource, pricing as never),
      new GameAnalyticsSource(registry, dataSource),
      new TrustAnalyticsSource(registry, dataSource),
      new AiAnalyticsSource(registry, dataSource),
      new DatingAnalyticsSource(registry, dataSource),
    ]) {
      source.onModuleInit();
    }
    const activeUsers = { countsFor: async () => ({ dau: 4, wau: 9, mau: 20 }) };
    // P101b: the real membership query, so an organization's facts are proved here.
    const parents = new AnalyticsParentSubjects(
      new OrganizationLocationsProvider(new OrganizationStore(dataSource), {} as never),
    );
    nightly = new NightlyRollupService(
      store,
      new StreamRollupService(cassandraService(), store, parents),
      activeUsers as unknown as ActiveUsersService,
      registry,
      configStore,
      parents,
    );
    read = new AnalyticsReadService(store, configStore);
  }, 300_000);

  afterAll(async () => {
    await cassandra?.shutdown();
    await dataSource?.destroy();
  });

  it('expires every raw event after analytics.event_ttl_days', async () => {
    config.overrides.set('analytics.event_ttl_days', 2);
    const ttlService = new AnalyticsEventsService(
      cassandraService(),
      config as unknown as ConfigStore,
    );
    await ttlService.record({
      type: 'business.website_click',
      entityType: 'business',
      entityId: BIZ,
      at: new Date('2026-09-01T07:15:00.000Z'),
    });
    const rows = await cassandra.execute(
      `SELECT TTL(entity_type) AS ttl, user_id FROM analytics_events
        WHERE day = ? AND hour = ? AND event_type = ?`,
      ['2026-09-01', 7, 'business.website_click'],
      { prepare: true },
    );
    const ttl = Number(rows.rows[0]?.['ttl']);
    expect(ttl).toBeGreaterThan(2 * 86_400 - 120);
    expect(ttl).toBeLessThanOrEqual(2 * 86_400);
    // And nobody is on it.
    expect(rows.rows[0]?.['user_id']).toBeNull();
    config.overrides.delete('analytics.event_ttl_days');
  });

  it('runs every source’s SQL against the real schema', async () => {
    expect(registry.names()).toEqual([...CONTRIBUTOR_SOURCES].toSorted());
    for (const name of CONTRIBUTOR_SOURCES) {
      await expect(
        registry.get(name)!.factsFor(DAY_START, new Date(DAY_START.getTime() + 86_400_000)),
        name,
      ).resolves.toBeDefined();
    }
  });

  it('rolls the event stream and the owners’ rows into one day, twice to the same figures', async () => {
    const at = (hour: number, minute = 0) =>
      new Date(
        `${DAY}T${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}:00.000Z`,
      );
    for (const [hour, source] of [
      [9, 'search'],
      [9, 'search'],
      [9, 'feed'],
      [18, 'map'],
    ] as const) {
      await events.record({
        type: 'business.page_view',
        entityType: 'business',
        entityId: BIZ,
        region: 'GB',
        properties: { source },
        at: at(hour, 10),
      });
    }
    await events.record({
      type: 'event_funnel.sent',
      entityType: 'event',
      entityId: BIZ,
      properties: { eventType: 'date' },
      at: at(12),
    });

    await dataSource.query(
      `INSERT INTO ai_usage_daily (day, prompt_key, model, calls, errors, cost_micros, currency)
       VALUES ($1, 'lead.summary', 'm', 7, 1, 4200, 'USD')`,
      [DAY],
    );
    await dataSource.query(
      `INSERT INTO transactions (type, amount, fee_amount, currency, stream, surface, region, provider, status, created_at)
       VALUES ('ticket', 10000, 500, 'GBP', 'ticket_fee', $1, 'GB', 'internal', 'succeeded', $2),
              ('ticket', 99999, 999, 'GBP', 'ticket_fee', $1, 'GB', 'internal', 'failed', $2)`,
      [COMMERCE_SURFACES[0], at(11)],
    );
    await dataSource.query(
      `INSERT INTO cases (entity_type, entity_id, queue, status, created_at, resolved_at)
       VALUES ('business', $1, 'business', 'actioned', $2, $2),
              ('business', $1, 'content', 'open', $2, NULL)`,
      [BIZ, at(8)],
    );

    // P101b: the listing is a location of an organization all that day.
    const [brand] = await dataSource.query<{ id: string }[]>(
      `INSERT INTO business_organizations (name) VALUES ('Brand') RETURNING id`,
    );
    await dataSource.query(
      `INSERT INTO organization_locations (organization_id, business_id, joined_at)
       VALUES ($1, $2, '2026-01-01T00:00:00Z')`,
      [brand?.id, BIZ],
    );

    const first = await nightly.runDay(DAY_START, NOW);
    expect(first.failed).toEqual([]);
    const facts = await dataSource.query<{ n: string }[]>(
      `SELECT count(*) AS n FROM analytics_facts`,
    );
    await nightly.runDay(DAY_START, NOW);
    const again = await dataSource.query<{ n: string }[]>(
      `SELECT count(*) AS n FROM analytics_facts`,
    );
    expect(again[0]?.n).toBe(facts[0]?.n);

    // The business's own dashboard.
    const business = AnalyticsDashboardResponseSchema.parse(
      await read.dashboard('business', BIZ, RANGE, NOW),
    );
    expect(metric(business, 'business.page_view')).toBe(4);
    expect(metric(business, 'restaurant.reservations')).toBe(0);
    expect(
      business.breakdowns.find((entry) => entry.metric === 'business.page_view')?.rows,
    ).toEqual([
      { value: 'search', total: 2 },
      { value: 'feed', total: 1 },
      { value: 'map', total: 1 },
    ]);
    const hours = business.hourOfDay.find((entry) => entry.metric === 'business.page_view')?.hours;
    expect([hours?.[9], hours?.[18]]).toEqual([3, 1]);
    expect(business.coverage.every((entry) => entry.missing.length === 0)).toBe(true);

    // P101b: the organization's dashboard is its location's figures, hour by hour too.
    const organization = AnalyticsDashboardResponseSchema.parse(
      await read.dashboard('organization', brand?.id ?? '', RANGE, NOW),
    );
    expect(organization.subject).toEqual({ type: 'organization', id: brand?.id });
    expect(metric(organization, 'business.page_view')).toBe(4);
    expect(
      organization.breakdowns.find((entry) => entry.metric === 'business.page_view')?.rows,
    ).toEqual(business.breakdowns.find((entry) => entry.metric === 'business.page_view')?.rows);
    const brandHours = organization.hourOfDay.find(
      (entry) => entry.metric === 'business.page_view',
    )?.hours;
    expect([brandHours?.[9], brandHours?.[18]]).toEqual([3, 1]);

    // §40's dashboards over the same day.
    const platform = await read.dashboard('platform', null, RANGE, NOW);
    expect(metric(platform, 'users.dau')).toBe(4);
    expect(metric(platform, 'ai.calls')).toBe(7);
    expect(metric(platform, 'ai.cost', 'USD')).toBe(4200);
    expect(metric(platform, 'trust.cases_opened')).toBe(2);
    expect(
      platform.breakdowns.find((entry) => entry.metric === 'trust.cases_opened')?.rows,
    ).toEqual([
      { value: 'business', total: 1 },
      { value: 'content', total: 1 },
    ]);

    const revenue = await read.dashboard('revenue', null, RANGE, NOW);
    expect(metric(revenue, 'revenue.gross', 'GBP')).toBe(10_000);
    expect(metric(revenue, 'revenue.net', 'GBP')).toBe(500);
    expect(revenue.ratios.find((entry) => entry.ratio === 'revenue.take_rate')?.value).toBe(0.05);
    expect(
      revenue.breakdowns.find(
        (entry) => entry.metric === 'revenue.net' && entry.dimension === 'stream',
      )?.rows,
    ).toEqual([{ value: 'ticket_fee', total: 500 }]);

    const eventsRps = await read.dashboard('events-rps', null, RANGE, NOW);
    expect(metric(eventsRps, 'event_funnel.sent')).toBe(1);
    expect(
      eventsRps.breakdowns.find((entry) => entry.metric === 'event_funnel.created')?.rows,
    ).toEqual([]);

    for (const name of ADMIN_ANALYTICS_DASHBOARDS) {
      const view = await read.dashboard(name, null, RANGE, NOW);
      expect(AnalyticsDashboardResponseSchema.parse(view).dashboard, name).toBe(name);
    }

    const top = await read.top(
      { metric: 'business.page_view', subjectType: 'business', limit: 3, ...RANGE },
      NOW,
    );
    expect(top.items).toEqual([{ subjectId: BIZ, currency: null, total: 4 }]);
  });

  /**
   * TASK-100c — a Pro Network's figures against the real schema. One day,
   * 2026-08-20, with every shape the counting rules name:
   *
   * | person | before the day | during the day | network member at start → end |
   * |---|---|---|---|
   * | U1 | in A and B | — | N → N (once, not twice) |
   * | U2 | — | joins A | — → N (joined) |
   * | U3 | in C | C leaves N at 15:00 | N → — (left) |
   * | U4 | in F | F joins N at 09:00 | — → N (joined) |
   * | U5 | in A | leaves A | N → — (left) |
   * | U6 | in E | — | M → M |
   * | U7 | in A and E | — | N and M → N and M |
   *
   * Events created that day: a meetup in A, one in C at 10:00 (C still in N),
   * a network event of N run in B and A, a meetup in E and one in G, which is
   * in no network.
   */
  it('counts a Pro Network’s members once each, and its groups’ events and RSVPs', async () => {
    const day = '2026-08-20';
    const before = new Date('2026-08-19T12:00:00.000Z');
    const at = (hour: number) => new Date(`${day}T${String(hour).padStart(2, '0')}:00:00.000Z`);
    const [n, m] = [randomUUID(), randomUUID()];
    const [a, b, c, e, f, g] = [
      randomUUID(),
      randomUUID(),
      randomUUID(),
      randomUUID(),
      randomUUID(),
      randomUUID(),
    ];
    const [organizer, u1, u2, u3, u4, u5, u6, u7] = [
      randomUUID(),
      randomUUID(),
      randomUUID(),
      randomUUID(),
      randomUUID(),
      randomUUID(),
      randomUUID(),
      randomUUID(),
    ];

    for (const network of [n, m]) {
      await dataSource.query(
        `INSERT INTO networks (id, slug, name, status, owner_user_id, created_by, decided_at)
         VALUES ($1, $2, 'Harbour Clubs', 'approved', $3, $3, $4)`,
        [network, `n-${network.slice(0, 8)}`, organizer, before],
      );
    }
    for (const groupId of [a, b, c, e, f, g]) {
      await dataSource.query(
        `INSERT INTO groups (id, slug, name, currency, status, primary_organizer_id)
         VALUES ($1, $2, $3, 'USD', 'approved', $4)`,
        [groupId, `g-${groupId.slice(0, 8)}`, `Group ${groupId.slice(0, 8)}`, organizer],
      );
    }
    for (const [network, groupId, status, joined, ended] of [
      [n, a, 'active', before, null],
      [n, b, 'active', before, null],
      [n, c, 'removed', before, at(15)],
      [n, f, 'active', at(9), null],
      [m, e, 'active', before, null],
    ] as const) {
      await dataSource.query(
        `INSERT INTO network_groups (network_id, group_id, status, joined_at, ended_at)
         VALUES ($1, $2, $3, $4, $5)`,
        [network, groupId, status, joined, ended],
      );
    }
    for (const [groupId, userId, status, joined, updated] of [
      [a, u1, 'active', before, before],
      [b, u1, 'active', before, before],
      [a, u2, 'active', at(11), at(11)],
      [c, u3, 'active', before, before],
      [f, u4, 'active', before, before],
      [a, u5, 'left', before, at(13)],
      [e, u6, 'active', before, before],
      [a, u7, 'active', before, before],
      [e, u7, 'active', before, before],
    ] as const) {
      await dataSource.query(
        `INSERT INTO group_members (group_id, user_id, status, joined_at, updated_at)
         VALUES ($1, $2, $3, $4, $5)`,
        [groupId, userId, status, joined, updated],
      );
    }

    const event = async (
      groupId: string,
      createdAt: Date,
      network: { id: string; groups: string[] } | null = null,
    ): Promise<string> => {
      const eventId = randomUUID();
      await dataSource.query(
        `INSERT INTO events (id, type, status, state, currency, organizer_user_id, group_id,
                             network_id, network_group_ids, created_at)
         VALUES ($1, $2, 'draft', 'Draft', 'EUR', $3, $4, $5, $6::uuid[], $7)`,
        [
          eventId,
          network === null ? 'meetup' : 'network',
          organizer,
          groupId,
          network?.id ?? null,
          network?.groups ?? null,
          createdAt,
        ],
      );
      return eventId;
    };
    const inA = await event(a, at(8));
    await event(c, at(10));
    const networkEvent = await event(b, at(12), { id: n, groups: [b, a] });
    const inE = await event(e, at(12));
    const inG = await event(g, at(12));

    for (const [eventId, groupId, userId] of [
      [inA, a, u1],
      [networkEvent, b, u7],
      [inE, e, u6],
      [inG, g, u2],
    ] as const) {
      await dataSource.query(
        `INSERT INTO rsvps (event_id, user_id, status, group_id, first_going_at)
         VALUES ($1, $2, 'going', $3, $4)`,
        [eventId, userId, groupId, at(14)],
      );
    }

    const run = await nightly.runDay(new Date(`${day}T00:00:00.000Z`), NOW);
    expect(run.failed).toEqual([]);

    const range = { from: day, to: day };
    const view = AnalyticsDashboardResponseSchema.parse(
      await read.dashboard('network', n, range, NOW),
    );
    expect(view.subject).toEqual({ type: 'network', id: n });
    expect(metric(view, 'network.members')).toBe(4);
    expect(metric(view, 'network.members_joined')).toBe(2);
    expect(metric(view, 'network.members_left')).toBe(2);
    expect(metric(view, 'network.groups')).toBe(3);
    expect(metric(view, 'events.created')).toBe(3);
    expect(view.breakdowns.find((entry) => entry.metric === 'events.created')?.rows).toEqual([
      { value: 'meetup', total: 2 },
      { value: 'network', total: 1 },
    ]);
    expect(metric(view, 'rsvp.going')).toBe(2);
    expect(view.coverage.every((entry) => entry.missing.length === 0)).toBe(true);

    const other = await read.dashboard('network', m, range, NOW);
    expect(metric(other, 'network.members')).toBe(2);
    expect(metric(other, 'network.members_joined')).toBe(0);
    expect(metric(other, 'network.groups')).toBe(1);
    expect(metric(other, 'events.created')).toBe(1);
    expect(metric(other, 'rsvp.going')).toBe(1);

    // The platform counts every event once — the network facts are a slice, not more.
    const platform = await read.dashboard('platform', null, range, NOW);
    expect(metric(platform, 'events.created')).toBe(5);
    expect(metric(platform, 'rsvp.going')).toBe(4);
    // A group's own figures are unchanged by its network: A's meetup and U1's RSVP.
    const groupA = await read.dashboard('organizer', a, range, NOW);
    expect(metric(groupA, 'events.created')).toBe(1);
    expect(metric(groupA, 'rsvp.going')).toBe(1);
  });

  /*
   * TASK-103d · `RSVP-5` (q713's dues item): a group's dues and its fundraising
   * events' gifts reach its organizer dashboard — face value only, on the day
   * paid, still counted after a refund; an open period and a failed gift count
   * nothing; a failed payment is the move to `past_due` and a lapse the move to
   * `lapsed`, while a charge's own moves count nothing. A gift finds its group
   * through its event.
   */
  it('counts a group’s dues and its campaigns’ gifts, face value on the day paid', async () => {
    const day = '2026-08-25';
    const at = (hour: number) => new Date(`${day}T${String(hour).padStart(2, '0')}:00:00.000Z`);
    const [x, y, organizer, member] = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
    for (const groupId of [x, y]) {
      await dataSource.query(
        `INSERT INTO groups (id, slug, name, currency, status, primary_organizer_id)
         VALUES ($1, $2, 'Dues club', 'GBP', 'approved', $3)`,
        [groupId, `d-${groupId.slice(0, 8)}`, organizer],
      );
    }
    const payment = async (type: 'dues' | 'donation', amount: number): Promise<string> => {
      const [row] = await dataSource.query<{ id: string }[]>(
        `INSERT INTO transactions (type, amount, fee_amount, currency, stream, surface, region,
                                   provider, status, created_at)
         VALUES ($1, $2, 0, 'GBP', $3, $4, 'GB', 'internal', 'succeeded', $5) RETURNING id`,
        [type, amount, `${type}_fee`, COMMERCE_SURFACES[0], at(9)],
      );
      return row!.id;
    };
    const dues = async (groupId: string): Promise<string> => {
      const [row] = await dataSource.query<{ id: string }[]>(
        `INSERT INTO member_dues (group_id, user_id, status, currency, interval, anchor_day,
                                  current_period_start, current_period_end)
         VALUES ($1, $2, 'lapsed', 'GBP', 'month', 1, $3, $4) RETURNING id`,
        [
          groupId,
          member,
          new Date('2026-08-01T00:00:00.000Z'),
          new Date('2026-09-01T00:00:00.000Z'),
        ],
      );
      return row!.id;
    };
    const [inX, inY] = [await dues(x), await dues(y)];
    let month = 0;
    const charge = async (
      duesId: string,
      groupId: string,
      status: string,
      paidAt: Date | null,
      refunded = 0,
    ): Promise<string> => {
      month += 1;
      const paid = paidAt === null ? null : await payment('dues', 520);
      const [row] = await dataSource.query<{ id: string }[]>(
        `INSERT INTO member_dues_charges (dues_id, group_id, status, period_start, period_end,
                                          currency, amount_minor, fee_minor, total_minor,
                                          refunded_minor, paid_transaction_id, paid_at)
         VALUES ($1, $2, $3, $4, $5, 'GBP', 500, 20, 520, $6, $7, $8) RETURNING id`,
        [
          duesId,
          groupId,
          status,
          new Date(Date.UTC(2025, month, 1)),
          new Date(Date.UTC(2025, month + 1, 1)),
          refunded,
          paid,
          paidAt,
        ],
      );
      return row!.id;
    };
    await charge(inX, x, 'paid', at(10));
    const refundedCharge = await charge(inX, x, 'refunded', at(11), 520);
    await charge(inX, x, 'open', null);
    await charge(inX, x, 'paid', new Date('2026-08-24T23:00:00.000Z')); // the day before
    await charge(inY, y, 'paid', at(12));
    for (const [subject, from, to, chargeId] of [
      ['dues', 'active', 'past_due', null],
      ['dues', 'past_due', 'lapsed', null],
      ['charge', 'paid', 'refunded', refundedCharge],
    ] as const) {
      await dataSource.query(
        `INSERT INTO member_dues_transitions (dues_id, charge_id, subject, from_status, to_status,
                                              actor_type, reason, at)
         VALUES ($1, $2, $3, $4, $5, 'system', 'test', $6)`,
        [inX, chargeId, subject, from, to, at(13)],
      );
    }

    const eventId = randomUUID();
    await dataSource.query(
      `INSERT INTO events (id, type, status, state, currency, organizer_user_id, group_id, created_at)
       VALUES ($1, 'fundraising', 'draft', 'Draft', 'EUR', $2, $3, $4)`,
      [eventId, organizer, x, at(8)],
    );
    const [campaign] = await dataSource.query<{ id: string }[]>(
      `INSERT INTO event_fundraising_campaigns (event_id, goal_minor, currency, deadline)
       VALUES ($1, 100000, 'EUR', $2) RETURNING id`,
      [eventId, new Date('2026-12-01T00:00:00.000Z')],
    );
    for (const [status, amount, paidAt] of [
      ['paid', 2500, at(9)],
      ['disputed', 1000, at(10)],
      ['failed', 9999, null],
    ] as const) {
      const transaction = paidAt === null ? null : await payment('donation', amount);
      await dataSource.query(
        `INSERT INTO event_donations (campaign_id, event_id, donor_user_id, status, currency,
                                      amount_minor, fee_minor, total_minor, transaction_id, paid_at)
         VALUES ($1, $2, $3, $4, 'EUR', $5, 0, $5, $6, $7)`,
        [campaign!.id, eventId, member, status, amount, transaction, paidAt],
      );
    }

    const run = await nightly.runDay(new Date(`${day}T00:00:00.000Z`), NOW);
    expect(run.failed).toEqual([]);
    const range = { from: day, to: day };

    const groupX = await read.dashboard('organizer', x, range, NOW);
    expect(metric(groupX, 'dues.paid')).toBe(2);
    expect(metric(groupX, 'dues.collected', 'GBP')).toBe(1000);
    expect(metric(groupX, 'dues.failed')).toBe(1);
    expect(metric(groupX, 'dues.lapsed')).toBe(1);
    expect(metric(groupX, 'donations.paid')).toBe(2);
    expect(metric(groupX, 'donations.raised', 'EUR')).toBe(3500);

    const groupY = await read.dashboard('organizer', y, range, NOW);
    expect(metric(groupY, 'dues.paid')).toBe(1);
    expect(metric(groupY, 'dues.collected', 'GBP')).toBe(500);
    expect(metric(groupY, 'donations.paid')).toBe(0);

    const admin = await read.dashboard('admin-organizer', null, range, NOW);
    expect(metric(admin, 'dues.paid')).toBe(3);
    expect(metric(admin, 'donations.raised', 'EUR')).toBe(3500);
  });

  it('counts calls on the day of each act — placed, answered, ended and minutes — naming nobody', async () => {
    const day = '2026-08-27';
    const before = '2026-08-26';
    const after = '2026-08-28';
    const call = async (row: {
      media: 'audio' | 'video';
      country: string | null;
      status: 'ringing' | 'active' | 'ended';
      endReason?: string;
      createdAt: Date;
      answeredAt?: Date;
      endedAt?: Date;
      seconds?: number;
    }): Promise<void> => {
      await dataSource.query(
        `INSERT INTO calls (conversation_id, caller_id, callee_id, media, status, end_reason,
                            provider, caller_country, ring_expires_at, answered_at, ends_by,
                            ended_at, duration_seconds, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, 'jitsi', $7, $8, $9, $10, $11, $12, $8)`,
        [
          randomUUID(),
          randomUUID(),
          randomUUID(),
          row.media,
          row.status,
          row.endReason ?? null,
          row.country,
          row.createdAt,
          row.answeredAt ?? null,
          row.answeredAt === undefined ? null : new Date(row.answeredAt.getTime() + 3_600_000),
          row.endedAt ?? null,
          row.seconds ?? null,
        ],
      );
    };

    // Placed, answered and hung up today: 10 minutes.
    await call({
      media: 'audio',
      country: 'CA',
      status: 'ended',
      endReason: 'hung_up',
      createdAt: instant(day, '09:00:00'),
      answeredAt: instant(day, '09:00:10'),
      endedAt: instant(day, '09:10:10'),
      seconds: 600,
    });
    // A video call across midnight: placed and answered today, ended tomorrow.
    await call({
      media: 'video',
      country: 'CA',
      status: 'ended',
      endReason: 'limit',
      createdAt: instant(day, '23:30:00'),
      answeredAt: instant(day, '23:30:05'),
      endedAt: instant(after, '00:30:05'),
      seconds: 3_600,
    });
    // Placed yesterday, answered and ended today: 5 minutes, counted today.
    await call({
      media: 'audio',
      country: null,
      status: 'ended',
      endReason: 'hung_up',
      createdAt: instant(before, '23:59:30'),
      answeredAt: instant(day, '00:00:05'),
      endedAt: instant(day, '00:05:05'),
      seconds: 300,
    });
    // Busy (born ended) and missed today, and one still ringing.
    await call({
      media: 'audio',
      country: 'GB',
      status: 'ended',
      endReason: 'busy',
      createdAt: instant(day, '12:00:00'),
      endedAt: instant(day, '12:00:00'),
    });
    await call({
      media: 'audio',
      country: 'GB',
      status: 'ended',
      endReason: 'missed',
      createdAt: instant(day, '13:00:00'),
      endedAt: instant(day, '13:00:45'),
    });
    await call({
      media: 'audio',
      country: 'CA',
      status: 'ringing',
      createdAt: instant(day, '23:59:50'),
    });

    const run = await nightly.runDay(new Date(`${day}T00:00:00.000Z`), NOW);
    expect(run.failed).toEqual([]);
    const platform = await read.dashboard('platform', null, { from: day, to: day }, NOW);

    expect(metric(platform, 'calls.placed')).toBe(5);
    expect(metric(platform, 'calls.answered')).toBe(3);
    expect(metric(platform, 'calls.ended')).toBe(4);
    expect(metric(platform, 'calls.minutes')).toBe(15);
    expect(
      platform.breakdowns
        .find((entry) => entry.metric === 'calls.ended')
        ?.rows.toSorted((a, b) => a.value.localeCompare(b.value)),
    ).toEqual([
      { value: 'busy', total: 1 },
      { value: 'hung_up', total: 2 },
      { value: 'missed', total: 1 },
    ]);
    expect(
      platform.breakdowns
        .find((entry) => entry.metric === 'calls.placed')
        ?.rows.toSorted((a, b) => a.value.localeCompare(b.value)),
    ).toEqual([
      { value: 'CA', total: 3 },
      { value: 'GB', total: 2 },
    ]);

    // A platform figure only: no stored call fact has a subject.
    const subjects = await dataSource.query<{ n: string }[]>(
      `SELECT count(*) AS n FROM analytics_facts
        WHERE metric LIKE 'calls.%' AND (subject_type <> 'platform' OR subject_id IS NOT NULL)`,
    );
    expect(Number(subjects[0]?.n)).toBe(0);
  });

  it('keeps one row per identity: the unique index refuses a duplicate fact', async () => {
    const bucket = {
      grain: 'day' as const,
      bucketStart: new Date('2026-09-05T00:00:00.000Z'),
      source: 'dating' as const,
    };
    const fact = {
      metric: 'dating.spotlights',
      subjectType: 'platform' as const,
      subjectId: null,
      dimKey: '' as const,
      dimValue: '',
      currency: '',
      value: 1,
    };
    await expect(store.replace(bucket, [fact, fact], NOW)).rejects.toThrow(
      /analytics_facts_identity_key/u,
    );
    await store.replace(bucket, [fact], NOW);
    const [row] = await dataSource.query<{ n: string }[]>(
      `SELECT count(*) AS n FROM analytics_facts WHERE source = 'dating' AND bucket_start = $1`,
      [bucket.bucketStart],
    );
    expect(row?.n).toBe('1');
  });

  it('keeps the last success when a later run fails', async () => {
    const bucket = {
      grain: 'day' as const,
      bucketStart: new Date('2026-09-06T00:00:00.000Z'),
      source: 'trust' as const,
    };
    await store.replace(bucket, [], NOW);
    await store.recordFailure(bucket, 'database unreachable', new Date('2026-09-13T02:30:00.000Z'));
    const [run] = await dataSource.query<{ succeeded_at: Date; error: string }[]>(
      `SELECT succeeded_at, error FROM analytics_rollup_runs WHERE source = 'trust' AND bucket_start = $1`,
      [bucket.bucketStart],
    );
    expect(run?.succeeded_at).toEqual(NOW);
    expect(run?.error).toBe('database unreachable');
    const measured = await store.measuredDays(
      ['trust'],
      bucket.bucketStart,
      new Date('2026-09-07T00:00:00.000Z'),
    );
    expect([...(measured.get('trust') ?? [])]).toEqual(['2026-09-06']);
  });
});
