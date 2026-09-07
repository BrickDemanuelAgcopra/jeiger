/* oxlint-disable no-await-in-loop -- each iteration asserts on the *last*
   statement the fake recorded, so the calls have to be sequential. */
/**
 * The activity trail, and the lawful-basis gate on it (`AUTH-8`).
 *
 * PRD `AUTH-8` is "login/device/location history **where lawful**", and PDD §15
 * makes the second half a per-country flag. The acceptance criterion for this
 * prompt is one line — *lawful-basis off → no location stored* — and it is the
 * first test below.
 *
 * The rest of the file is what makes that line trustworthy rather than
 * accidental: the flag fails closed for a country nobody has ruled on and for a
 * request that established no country at all, the decision is recorded on the
 * row either way, and a failure to write history never fails the thing being
 * recorded.
 */

import { describe, expect, it, vi } from 'vitest';

import { ActivityTrailService } from '../../../src/modules/identity/activity/activity-trail.service.js';
import { locationIsLawful } from '../../../src/modules/identity/activity/lawful-basis.js';
import { FakeConfig } from './support/fakes.js';

const USER = '11111111-2222-4333-8444-555555555555';

/** The columns an `INSERT` binds, in the order the statement lists them. */
const COLUMNS = [
  'user_id',
  'at',
  'action',
  'outcome',
  'session_id',
  'platform',
  'device_label',
  'lawful_basis',
  'country',
  'region',
  'city',
  'detail',
] as const;

/** One recorded statement, as an object rather than a positional array. */
type Written = Record<(typeof COLUMNS)[number], unknown>;

class FakeCassandra {
  readonly statements: { cql: string; params: readonly unknown[] }[] = [];
  /** Rows a `SELECT` answers with. */
  rows: { get(name: string): unknown }[] = [];
  /** Set to make every statement throw, standing in for a Cassandra outage. */
  failing = false;
  pageState: string | undefined;

  for() {
    return {
      execute: async (cql: string, params: readonly unknown[] = []) => {
        if (this.failing) throw new Error('cassandra is down');
        this.statements.push({ cql, params });
        return { rows: this.rows, pageState: this.pageState };
      },
      rows: async (cql: string, params: readonly unknown[] = []) => {
        if (this.failing) throw new Error('cassandra is down');
        this.statements.push({ cql, params });
        return this.rows;
      },
    };
  }

  /** The last `INSERT`, read by column name. */
  lastInsert(): Written {
    const statement = this.statements.at(-1);
    const written: Partial<Written> = {};
    COLUMNS.forEach((column, index) => {
      written[column] = statement?.params[index];
    });
    return written as Written;
  }
}

const build = (config = new FakeConfig()) => {
  const cassandra = new FakeCassandra();
  return { cassandra, service: new ActivityTrailService(cassandra as never, config as never) };
};

const context = (country?: string) => ({
  ip: '203.0.113.7',
  userAgent: 'Mozilla/5.0 (Macintosh) Chrome/141',
  deviceId: 'install-1',
  platform: 'web' as const,
  country,
  locale: undefined,
});

describe('locationIsLawful', () => {
  it('fails closed for a country nobody has ruled on', async () => {
    // The row defaults to false, so "we have not checked this jurisdiction" and
    // "we may not record here" are the same answer — which is the safe one.
    expect(await locationIsLawful(new FakeConfig(), 'DE')).toBe(false);
  });

  it('fails closed when the request established no country at all', async () => {
    const permissive = new FakeConfig({ 'privacy.location_history_lawful_basis': true });
    for (const missing of [null, undefined, '']) {
      expect(await locationIsLawful(permissive, missing)).toBe(false);
    }
  });

  it('fails closed when the config store cannot answer', async () => {
    const broken = {
      get: () => Promise.reject(new Error('redis is down')),
    };
    // A store that cannot answer must not become a store that says yes.
    expect(await locationIsLawful(broken as never, 'CA')).toBe(false);
  });

  it('permits it where an administrator has established a basis', async () => {
    const config = new FakeConfig({ 'privacy.location_history_lawful_basis': true });
    expect(await locationIsLawful(config, 'CA')).toBe(true);
  });
});

describe('ActivityTrailService.record', () => {
  it('stores no location, and says so, when there is no lawful basis', async () => {
    const { service, cassandra } = build();
    await service.record({ userId: USER, action: 'login', context: context('DE') });

    const written = cassandra.lastInsert();
    // The acceptance criterion, and the whole of it: three nulls *and* a flag
    // that explains them.
    expect(written.country).toBeNull();
    expect(written.region).toBeNull();
    expect(written.city).toBeNull();
    expect(written.lawful_basis).toBe(false);
  });

  it('stores the country where a basis exists', async () => {
    const { service, cassandra } = build(
      new FakeConfig({ 'privacy.location_history_lawful_basis': true }),
    );
    await service.record({ userId: USER, action: 'login', context: context('CA') });

    const written = cassandra.lastInsert();
    expect(written.country).toBe('CA');
    expect(written.lawful_basis).toBe(true);
  });

  it('never writes an IP address, hashed or otherwise', async () => {
    const { service, cassandra } = build(
      new FakeConfig({ 'privacy.location_history_lawful_basis': true }),
    );
    await service.record({ userId: USER, action: 'login', context: context('CA') });

    const statement = cassandra.statements.at(-1);
    // `user_sessions` already holds a keyed hash for the one support question
    // that needs one; repeating it per action would build the location history
    // the lawful-basis flag governs.
    expect(statement?.cql).not.toContain('ip');
    expect(JSON.stringify(statement?.params)).not.toContain('203.0.113.7');
  });

  it('stores a recognisable device label rather than a fingerprint', async () => {
    const { service, cassandra } = build();
    await service.record({ userId: USER, action: 'login', context: context() });

    // The point is that a person reads their own history and recognises the
    // row — or does not recognise it, which is the alarming and useful case.
    expect(cassandra.lastInsert().device_label).toContain('Chrome/141');
  });

  it('defaults the outcome to success and carries a failure through', async () => {
    const { service, cassandra } = build();
    await service.record({ userId: USER, action: 'login' });
    expect(cassandra.lastInsert().outcome).toBe('success');

    await service.record({ userId: USER, action: 'login_failed', outcome: 'failure' });
    expect(cassandra.lastInsert().outcome).toBe('failure');
  });

  it('lets Cassandra generate the timeuuid, so two replicas order consistently', async () => {
    const { service, cassandra } = build();
    await service.record({ userId: USER, action: 'login' });
    expect(cassandra.statements.at(-1)?.cql).toContain('now()');
  });

  it('never fails the thing it records', async () => {
    const { service, cassandra } = build();
    cassandra.failing = true;
    // A sign-in that succeeded and then threw because Cassandra was unreachable
    // is a worse outcome than a missing history line.
    await expect(service.record({ userId: USER, action: 'login' })).resolves.toBeUndefined();
  });
});

/** A driver row as `toActivityEvent` reads it: `get(name)`, null for absent. */
const row = (values: Record<string, unknown>) => ({
  get: (name: string) => values[name] ?? null,
});

describe('ActivityTrailService.page', () => {
  it('renders a row with no basis as having no location at all', async () => {
    const { service, cassandra } = build();
    cassandra.rows = [
      row({
        event_id: 'e1',
        at: new Date('2026-09-07T10:00:00.000Z'),
        action: 'login',
        outcome: 'success',
        platform: 'web',
        device_label: 'Chrome',
        lawful_basis: false,
        country: null,
      }),
    ];

    const page = await service.page(USER, 20);
    // Not an object of three nulls, which a client would render as an empty
    // "where" panel: absent, with `lawfulBasis` saying why.
    expect(page.items[0]?.location).toBeNull();
    expect(page.items[0]?.lawfulBasis).toBe(false);
  });

  it('renders the location where the row carries one', async () => {
    const { service, cassandra } = build();
    cassandra.rows = [
      row({
        event_id: 'e1',
        at: new Date('2026-09-07T10:00:00.000Z'),
        action: 'login',
        outcome: 'success',
        lawful_basis: true,
        country: 'CA',
        city: 'Toronto',
      }),
    ];

    const page = await service.page(USER, 20);
    expect(page.items[0]?.location).toEqual({ country: 'CA', region: null, city: 'Toronto' });
  });

  it('pages with Cassandra’s own state, and stops when a page is short', async () => {
    const { service, cassandra } = build();
    cassandra.rows = [row({ event_id: 'e1', at: new Date(), action: 'login', outcome: 'success' })];
    cassandra.pageState = 'opaque-state';

    // One row against a limit of one, and a page state: there may be more.
    const first = await service.page(USER, 1);
    expect(first.hasMore).toBe(true);
    expect(first.nextCursor).not.toBeNull();

    // The same row against a limit of two: the partition is exhausted, whatever
    // the driver left in `pageState`.
    const last = await service.page(USER, 2);
    expect(last.hasMore).toBe(false);
    expect(last.nextCursor).toBeNull();
  });

  it('treats a tampered cursor as "start from the beginning"', async () => {
    const { service, cassandra } = build();
    cassandra.rows = [];

    await service.page(USER, 20, 'not-a-cursor');
    // `decodeCursor` refuses it, so no `pageState` is bound and the query is the
    // one a first page would run.
    expect(cassandra.statements.at(-1)?.params).toEqual([USER]);
  });

  it('bounds what an export reads out of a partition with no retention', async () => {
    const { service, cassandra } = build();
    cassandra.rows = [];

    await service.recent(USER, 10_000);
    expect(cassandra.statements.at(-1)?.cql).toContain('LIMIT ?');
    expect(cassandra.statements.at(-1)?.params).toEqual([USER, 10_000]);
  });
});

describe('the trail as other services use it', () => {
  it('is a fire-and-forget port: nothing awaits a return value', async () => {
    const { service } = build();
    const recorded = vi.fn();
    // The shape every caller relies on — `Promise<void>` — so a caller cannot
    // accidentally start branching on whether a history line was written.
    const result: void = await service.record({ userId: USER, action: 'logout' });
    recorded(result);
    expect(recorded).toHaveBeenCalledWith(undefined);
  });
});
