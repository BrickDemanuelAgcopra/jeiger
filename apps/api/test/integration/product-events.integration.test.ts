/* oxlint-disable no-await-in-loop -- migrations run in order; pages are read in order. */
/**
 * "Events with this product" against PostgreSQL (TASK-132b · `HOME-8`, `HOME-4`;
 * PRD §12 q1293).
 *
 * The real migrations, the real `EventStore` and the real group visibility
 * (`GroupEventsProvider` over `GroupStore`) behind the real `EventAccess`; only
 * the RBAC, network, co-host and flag answers are fixed, to "nobody holds
 * anything". What this proves:
 *
 * 1. **Only published events themed on the product are listed** — a draft, a
 *    cancelled and an archived one are not, nor one themed on another product,
 *    nor a Date Event (an unindexed kind) even when it is published.
 * 2. **A private group's event is its members'**: a visitor and a signed-in
 *    non-member never see it, an active member does.
 * 3. **The order is the owner's ruling (q1293)**: upcoming first, the soonest
 *    start first, then past, the most recent first, across a page boundary
 *    (2 upcoming + 11 past at 12 a page: the 2 and the 10 newest past, then the
 *    oldest past), the id breaking a tie on the start.
 * 4. **The keyset walks every page once**, and a page whose hidden row was cut
 *    in is short but still says there is a next one.
 *
 * Every migration is applied (the P89 rule).
 */

import { randomUUID } from 'node:crypto';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import type { ProductEventPage } from '@jeiger/contracts';
import { DataSource, type MigrationInterface } from 'typeorm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { dataSourceOptionsFrom } from '../../src/infra/database/data-source.options.js';
import { EventAccess } from '../../src/modules/event/access/event-access.service.js';
import type { EventRow } from '../../src/modules/event/entities/event.entity.js';
import { EventStore } from '../../src/modules/event/event.store.js';
import { ProductEventsController } from '../../src/modules/event/product-events.controller.js';
import { GroupEventsProvider } from '../../src/modules/group/group-events.provider.js';
import { GroupStore } from '../../src/modules/group/group.store.js';

const env = {
  DATABASE_URL: process.env['DATABASE_URL'] ?? '',
  DATABASE_POOL_MAX: 5,
  OTEL_SERVICE_NAME: 'jeiger-api-integration',
};

const MIGRATIONS_DIR = join(import.meta.dirname, '../../src/migrations');
const ORGANIZER = 'aaaaaaaa-1320-4000-8000-00000000b000';
const MEMBER = 'aaaaaaaa-1320-4000-8000-00000000b001';
const STRANGER = 'aaaaaaaa-1320-4000-8000-00000000b002';
const PRODUCT = 'bbbbbbbb-1320-4000-8000-00000000b100';
const OTHER_PRODUCT = 'bbbbbbbb-1320-4000-8000-00000000b101';
const HOUR = 3_600_000;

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
let store: EventStore;
let controller: ProductEventsController;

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
  store = new EventStore(dataSource);
  const access = new EventAccess(
    store,
    { can: async () => false } as never,
    new GroupEventsProvider(new GroupStore(dataSource)),
    {} as never,
    { isAccepted: async () => false, isLive: async () => false } as never,
    { isOn: async () => false } as never,
  );
  controller = new ProductEventsController(store, access);
}, 180_000);

afterAll(async () => {
  await dataSource?.destroy();
});

beforeEach(async () => {
  await dataSource.query('TRUNCATE events, group_members, groups CASCADE');
});

async function group(visibility: 'public' | 'private'): Promise<string> {
  const id = randomUUID();
  await dataSource.query(
    `INSERT INTO groups (id, slug, name, currency, status, visibility, primary_organizer_id)
     VALUES ($1, $2, $3, 'USD', 'approved', $4, $5)`,
    [id, `g-${id.slice(0, 8)}`, `Group ${id.slice(0, 8)}`, visibility, ORGANIZER],
  );
  return id;
}

async function member(groupId: string, userId: string): Promise<void> {
  await dataSource.query(
    `INSERT INTO group_members (group_id, user_id, status, joined_at, updated_at)
     VALUES ($1, $2, 'active', now(), now())`,
    [groupId, userId],
  );
}

/** A published Meetup themed on `PRODUCT`, unless the overrides say otherwise. */
async function event(
  overrides: Partial<EventRow> = {},
  themes: readonly string[] = [PRODUCT],
): Promise<EventRow> {
  return dataSource.transaction(async (manager) => {
    const row = await store.insert(
      {
        type: 'meetup',
        status: 'published',
        publishedAt: new Date(),
        currency: 'EUR',
        organizerUserId: ORGANIZER,
        createdBy: ORGANIZER,
        title: 'Pottery evening',
        startsAt: new Date(Date.now() + 48 * HOUR),
        durationMin: 90,
        timezone: 'Europe/Berlin',
        ...overrides,
      },
      manager,
    );
    await store.replaceThemes(row.id, themes, manager);
    return row;
  });
}

function list(
  viewerId: string | null,
  query: { after?: string; limit?: number } = {},
): Promise<ProductEventPage> {
  return controller.list(
    (viewerId === null ? {} : { user: { id: viewerId } }) as never,
    { productId: PRODUCT },
    query,
  );
}

const ids = (page: ProductEventPage): string[] => page.items.map((item) => item.id);

describe('the events themed on a product (TASK-132b)', () => {
  it('lists a published Meetup, and never a draft, a cancelled or an archived one', async () => {
    const live = await event();
    await event({ status: 'draft', publishedAt: null });
    await event({
      status: 'cancelled',
      cancelledAt: new Date(),
      cancelledBy: ORGANIZER,
      cancelReason: 'Rained off',
    });
    await event({ status: 'archived', archivedFromStatus: 'published' });

    const page = await list(null);
    expect(ids(page)).toEqual([live.id]);
    expect(page.items[0]).toMatchObject({ type: 'meetup', status: 'published' });
    expect(page.nextAfter).toBeNull();
    // Even the organizer's own draft is not "an event with this product".
    expect(ids(await list(ORGANIZER))).toEqual([live.id]);
  });

  it('never lists an event themed on another product, or a Date Event', async () => {
    const live = await event();
    await event({}, [OTHER_PRODUCT]);
    await event({ type: 'date' });

    expect(ids(await list(null))).toEqual([live.id]);
  });

  it('lists a private group’s event to its active members only', async () => {
    const open = await event({ groupId: await group('public') });
    const closed = await group('private');
    const members = await event({ groupId: closed });
    await member(closed, MEMBER);

    expect(ids(await list(null))).toEqual([open.id]);
    expect(ids(await list(STRANGER))).toEqual([open.id]);
    expect(ids(await list(MEMBER)).toSorted()).toEqual([open.id, members.id].toSorted());
  });

  it('lists upcoming soonest first, then past most recent first, across a page boundary', async () => {
    // Inserted out of order, so the order is the query's and not the insert's.
    const later = await event({ startsAt: new Date(Date.now() + 72 * HOUR) });
    const past = [];
    for (let day = 11; day >= 1; day -= 1) {
      past.push(await event({ startsAt: new Date(Date.now() - day * 24 * HOUR) }));
    }
    const sooner = await event({ startsAt: new Date(Date.now() + 2 * HOUR) });
    // `past` is oldest first; the page wants it newest first.
    const newestFirst = past.toReversed().map((row) => row.id);

    const first = await list(null, { limit: 12 });
    expect(ids(first)).toEqual([sooner.id, later.id, ...newestFirst.slice(0, 10)]);
    expect(first.nextAfter).toMatch(/^p\./u);

    const second = await list(null, { limit: 12, after: first.nextAfter ?? '' });
    expect(ids(second)).toEqual([past[0]?.id]);
    expect(second.nextAfter).toBeNull();
  });

  it('crosses from upcoming to past at a page boundary, the id breaking a tie', async () => {
    const at = new Date(Date.now() + 24 * HOUR);
    const tied = [await event({ startsAt: at }), await event({ startsAt: at })];
    const old = await event({ startsAt: new Date(Date.now() - 24 * HOUR) });
    const order = [...tied.map((row) => row.id).toSorted(), old.id];

    const first = await list(null, { limit: 1 });
    expect(first.nextAfter).toMatch(/^u\./u);
    const second = await list(null, { limit: 1, after: first.nextAfter ?? '' });
    expect(second.nextAfter).toMatch(/^u\./u);
    const third = await list(null, { limit: 1, after: second.nextAfter ?? '' });
    expect([...ids(first), ...ids(second), ...ids(third)]).toEqual(order);
    expect(third.nextAfter).toBeNull();
  });

  it('walks every page once; a page with a hidden row is short, not the end', async () => {
    const closed = await group('private');
    const rows = [];
    for (const [hours, groupId] of [
      [1, null],
      [2, null],
      [3, closed],
      [4, null],
    ] as const) {
      rows.push(await event({ startsAt: new Date(Date.now() + hours * HOUR), groupId }));
    }
    const hidden = rows[2]?.id;

    const seen: string[] = [];
    let after: string | undefined;
    let pages = 0;
    for (;;) {
      const page = await list(null, { limit: 1, ...(after === undefined ? {} : { after }) });
      pages += 1;
      seen.push(...ids(page));
      if (page.nextAfter === null) break;
      after = page.nextAfter;
    }

    expect(pages).toBe(4);
    expect(seen).toEqual(rows.map((row) => row.id).filter((id) => id !== hidden));
  });
});
