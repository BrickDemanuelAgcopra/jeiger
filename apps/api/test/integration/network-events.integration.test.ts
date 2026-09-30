/* oxlint-disable no-await-in-loop -- migrations run in order; pages are read in order. */
/**
 * Network events and network broadcasts against PostgreSQL (P100b · `NET-1`,
 * `EVT-1`, `NOT-1`; ADR-136).
 *
 * What a fake cannot prove:
 *
 * 1. **The migration's CHECKs**, each constructed in the state it refuses: both
 *    network columns or neither, only the `network` kind names a network, and
 *    the home group is the first listed. A `network` row with neither (what
 *    an older row is) stays legal.
 * 2. **A group's event list** (`EventStore.forGroup`) finds a network event
 *    from every group it runs in, through the GIN-indexed array.
 * 3. **A network broadcast reaches each person once** — the acceptance:
 *    somebody in two of the network's groups is counted once and paged once,
 *    even when the page boundary falls between their two rows, and a group
 *    that is pending, suspended or no longer in the network reaches nobody.
 *    Paged with a limit of one, the smallest page, so every boundary is hit.
 * 4. **`organizer_broadcasts_subject_type_check`** was re-created with
 *    `network` (a CHECK built from a catalogue never widens by itself — P75).
 *
 * Every migration is applied (the P89 rule).
 */

import { randomUUID } from 'node:crypto';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { DataSource, QueryFailedError, type MigrationInterface } from 'typeorm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { dataSourceOptionsFrom } from '../../src/infra/database/data-source.options.js';
import { EventStore } from '../../src/modules/event/event.store.js';
import { NetworkStore } from '../../src/modules/group/networks/network.store.js';

const env = {
  DATABASE_URL: process.env['DATABASE_URL'] ?? '',
  DATABASE_POOL_MAX: 10,
  OTEL_SERVICE_NAME: 'jeiger-api-integration',
};

const MIGRATIONS_DIR = join(import.meta.dirname, '../../src/migrations');
const ADMIN = '99999999-5555-4000-8000-000000000001';
const person = (n: number): string => `00000000-5555-4000-8000-${String(n).padStart(12, '0')}`;
const NOW = new Date('2026-09-30T12:00:00Z');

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

let dataSource: DataSource;
let networks: NetworkStore;
let events: EventStore;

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
  networks = new NetworkStore(dataSource);
  events = new EventStore(dataSource);
}, 180_000);

afterAll(async () => {
  await dataSource?.destroy();
});

beforeEach(async () => {
  await dataSource.query(
    'TRUNCATE events, group_members, network_groups, networks, organizer_broadcasts, groups CASCADE',
  );
});

async function network(status = 'approved'): Promise<string> {
  const id = randomUUID();
  await dataSource.query(
    `INSERT INTO networks (id, slug, name, status, owner_user_id, created_by, decided_at)
     VALUES ($1, $2, 'Harbour Clubs', $3, $4, $4, now())`,
    [id, `n-${id.slice(0, 8)}`, status, ADMIN],
  );
  return id;
}

async function group(status = 'approved'): Promise<string> {
  const id = randomUUID();
  await dataSource.query(
    `INSERT INTO groups (id, slug, name, currency, status, primary_organizer_id)
     VALUES ($1, $2, $3, 'USD', $4, $5)`,
    [id, `g-${id.slice(0, 8)}`, `Group ${id.slice(0, 8)}`, status, ADMIN],
  );
  return id;
}

async function joinNetwork(networkId: string, groupId: string, status = 'active'): Promise<void> {
  const ended = !['invited', 'active'].includes(status);
  await dataSource.query(
    `INSERT INTO network_groups (network_id, group_id, status, joined_at, ended_at)
     VALUES ($1, $2, $3, ${status === 'invited' ? 'NULL' : 'now()'}, ${ended ? 'now()' : 'NULL'})`,
    [networkId, groupId, status],
  );
}

async function member(groupId: string, userId: string, status = 'active'): Promise<void> {
  await dataSource.query(
    `INSERT INTO group_members (group_id, user_id, status, joined_at, updated_at)
     VALUES ($1, $2, $3, $4, $4)`,
    [groupId, userId, status, NOW],
  );
}

/** Every page of the audience at `limit`, in order. */
async function everyPage(networkId: string, limit: number): Promise<string[]> {
  const seen: string[] = [];
  let cursor: string | null = null;
  for (;;) {
    const page = await networks.audiencePage(networkId, cursor, limit);
    seen.push(...page);
    if (page.length < limit) return seen;
    cursor = page.at(-1) ?? null;
  }
}

async function violation(run: () => Promise<unknown>): Promise<string> {
  try {
    await run();
  } catch (error) {
    if (error instanceof QueryFailedError) {
      return (error.driverError as { constraint?: string }).constraint ?? error.message;
    }
    throw error;
  }
  throw new Error('expected the database to refuse');
}

describe('the events columns (1789009500000)', () => {
  const insert = (type: string, groupId: string | null, networkId: string | null, ids: unknown) =>
    dataSource.query(
      `INSERT INTO events (type, status, state, currency, organizer_user_id, group_id,
                           network_id, network_group_ids)
       VALUES ($1, 'draft', 'Draft', 'EUR', $2, $3, $4, $5::uuid[])`,
      [type, ADMIN, groupId, networkId, ids],
    );

  it('refuses one column without the other, another kind, and a home group not listed first', async () => {
    const n = await network();
    const [a, b] = [await group(), await group()];

    expect(await violation(() => insert('network', a, n, null))).toBe('events_network_pair_check');
    expect(await violation(() => insert('network', a, null, [a, b]))).toBe(
      'events_network_pair_check',
    );
    expect(await violation(() => insert('standard', a, n, [a, b]))).toBe(
      'events_network_kind_check',
    );
    expect(await violation(() => insert('network', b, n, [a, b]))).toBe(
      'events_network_home_check',
    );
    expect(await violation(() => insert('network', null, n, [a, b]))).toBe(
      'events_network_home_check',
    );
    // A NULL comparison would pass a CHECK: both of these are why it COALESCEs.
    expect(await violation(() => insert('network', a, n, []))).toBe('events_network_home_check');
  });

  it('takes a well-formed network event, and still takes an older network row with neither column', async () => {
    const n = await network();
    const [a, b] = [await group(), await group()];
    await insert('network', a, n, [a, b]);
    await insert('network', a, null, null);
    const rows = await dataSource.query<{ n: number }[]>(
      `SELECT count(*)::int AS n FROM events WHERE type = 'network'`,
    );
    expect(rows[0]?.n).toBe(2);
  });

  it('maps both columns through the entity', async () => {
    const n = await network();
    const [a, b] = [await group(), await group()];
    const row = await dataSource.transaction(async (manager) =>
      events.insert(
        {
          type: 'network',
          status: 'draft',
          state: 'Draft',
          currency: 'EUR',
          organizerUserId: ADMIN,
          groupId: a,
          networkId: n,
          networkGroupIds: [a, b],
        },
        manager,
      ),
    );
    const read = await events.findById(row.id);
    expect(read).toMatchObject({ networkId: n, networkGroupIds: [a, b], groupId: a });
  });
});

describe('a group’s event list', () => {
  it('finds a network event from each group it runs in, and not from one it does not', async () => {
    const n = await network();
    const [a, b, c] = [await group(), await group(), await group()];
    const starts = new Date(NOW.getTime() + 86_400_000);
    await dataSource.query(
      `INSERT INTO events (type, status, state, currency, organizer_user_id, group_id,
                           network_id, network_group_ids, title, starts_at, duration_min,
                           timezone, published_at)
       VALUES ('network', 'published', 'Draft', 'EUR', $1, $2, $3, $4::uuid[], 'Clean-up',
               $5, 60, 'Europe/Berlin', now())`,
      [ADMIN, a, n, [a, b], starts],
    );
    const list = (groupId: string) =>
      events.forGroup({
        groupId,
        window: 'upcoming',
        now: NOW,
        excludedTypes: [],
        limit: 10,
        offset: 0,
      });
    expect((await list(a)).total).toBe(1);
    expect((await list(b)).items.map((row) => row.title)).toEqual(['Clean-up']);
    expect((await list(c)).total).toBe(0);
  });
});

describe('a network broadcast’s audience — each person once (the acceptance)', () => {
  it('counts and pages somebody in two of the network’s groups once, at every page size', async () => {
    const n = await network();
    const [a, b] = [await group(), await group()];
    await joinNetwork(n, a);
    await joinNetwork(n, b);
    // person(2) is in both; ids chosen so their two rows straddle a page boundary.
    for (const id of [1, 2, 3]) await member(a, person(id));
    for (const id of [2, 4]) await member(b, person(id));

    expect(await networks.audienceCount(n)).toBe(4);
    for (const limit of [1, 2, 3, 100]) {
      const paged = await everyPage(n, limit);
      expect(paged, `limit ${String(limit)}`).toEqual([person(1), person(2), person(3), person(4)]);
    }
    const among = await networks.audienceAmong(n, [person(2), person(9)]);
    expect(among).toEqual([{ userId: person(2), groupCount: 2, joinedAt: NOW }]);
  });

  it('reaches nobody through a group that is not approved, not active in it, or through an inactive membership', async () => {
    const n = await network();
    const other = await network();
    const [live, suspended, invited, left, elsewhere] = [
      await group(),
      await group('suspended'),
      await group(),
      await group(),
      await group(),
    ];
    await joinNetwork(n, live);
    await joinNetwork(n, suspended);
    await joinNetwork(n, invited, 'invited');
    await joinNetwork(n, left, 'left');
    await joinNetwork(other, elsewhere);
    await member(live, person(1));
    await member(live, person(2), 'left');
    await member(suspended, person(3));
    await member(invited, person(4));
    await member(left, person(5));
    await member(elsewhere, person(6));

    expect(await networks.audienceCount(n)).toBe(1);
    expect(await everyPage(n, 1)).toEqual([person(1)]);
    expect(
      (await networks.audienceAmong(n, [1, 2, 3, 4, 5, 6].map(person))).map((row) => row.userId),
    ).toEqual([person(1)]);
  });

  it('lets a broadcast about a network be stored (`organizer_broadcasts_subject_type_check`)', async () => {
    const n = await network();
    await dataSource.query(
      `INSERT INTO organizer_broadcasts (subject_type, subject_id, subject_name, sender_user_id,
                                         sender_name, audience_kind, title, body, targeted_count)
       VALUES ('network', $1, 'Harbour Clubs', $2, 'Ada', 'members', 'Hello', 'Body', 4)`,
      [n, ADMIN],
    );
    expect(
      await violation(() =>
        dataSource.query(
          `INSERT INTO organizer_broadcasts (subject_type, subject_id, subject_name, sender_user_id,
                                             sender_name, audience_kind, title, body, targeted_count)
           VALUES ('planet', $1, 'X', $2, 'Ada', 'members', 'Hello', 'Body', 4)`,
          [n, ADMIN],
        ),
      ),
    ).toBe('organizer_broadcasts_subject_type_check');
  });
});
