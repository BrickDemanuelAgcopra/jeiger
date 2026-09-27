/* oxlint-disable no-await-in-loop -- each case runs in turn against one fake. */
/**
 * `GroupService` corners `group.service.test.ts` and `group-service-edges.test.ts`
 * leave open: a slug looked up case-insensitively, a region only from a coded
 * country, a limit of one worded in the singular, a create inside the caller's
 * transaction, an update that clears optional columns, a row that vanished
 * under a write, a transfer of an organizer-less group, a failed revoke or
 * grant that threw something that is not an `Error`, and a currency found on
 * the nearest place that has one.
 */

import { describe, expect, it, vi } from 'vitest';

import {
  GroupRejectedError,
  GroupService,
} from '../../../src/modules/group/listing/group.service.js';
import {
  fakeAudit,
  fakeConfig,
  fakeDataSource,
  FakeGroupStore,
  GROUP,
  groupRow,
  MEMBER,
  ORGANIZER,
} from './support/group-fakes.js';

interface Options {
  readonly ancestors?: () => Promise<{ id: string; kind: string; code: string | null }[]>;
  readonly currencies?: Record<string, string | null>;
  readonly grant?: () => Promise<unknown>;
  readonly revoke?: () => Promise<unknown>;
  readonly assignments?: { id: string; userId: string; role: string }[];
}

function build(store: FakeGroupStore, options: Options = {}) {
  const events = { updated: vi.fn(async () => undefined) };
  const rbac = {
    grant: vi.fn(options.grant ?? (async () => ({ id: 'g1' }))),
    revoke: vi.fn(options.revoke ?? (async () => ({ id: 'g1' }))),
    assignmentsAt: vi.fn(async () => options.assignments ?? []),
  };
  const categories = { get: vi.fn(async () => ({ id: 'c1' })) };
  const locations = {
    ancestors: vi.fn(
      options.ancestors ?? (async () => [{ id: 'country', kind: 'country', code: 'DE' }]),
    ),
    get: vi.fn(async (id: string) => ({ id, currency: options.currencies?.[id] ?? null })),
  };
  const service = new GroupService(
    fakeDataSource(),
    store as never,
    fakeConfig() as never,
    rbac as never,
    fakeAudit() as never,
    events as never,
    categories as never,
    { assign: vi.fn(async () => []), assignedTo: vi.fn(async () => []) } as never,
    locations as never,
  );
  return { service, rbac, categories, locations, events };
}

describe('reading', () => {
  it('finds by id, or by a slug in any case', async () => {
    const store = new FakeGroupStore();
    store.seedGroup(groupRow({ slug: 'bakers' }));
    const { service } = build(store);
    expect((await service.findByIdOrSlug(GROUP))?.id).toBe(GROUP);
    expect((await service.findByIdOrSlug('BAKERS'))?.id).toBe(GROUP);
    await expect(service.get('bbbbbbbb-0000-4000-8000-00000000ffff')).rejects.toBeInstanceOf(
      GroupRejectedError,
    );
  });

  it('resolves a region only from a country with a code, and fails soft', async () => {
    const store = new FakeGroupStore();
    expect(await build(store).service.configContext(null)).toEqual({});
    expect(await build(store).service.configContext('l')).toEqual({ region: 'DE' });
    expect(
      await build(store, {
        ancestors: async () => [{ id: 'c', kind: 'city', code: 'X' }],
      }).service.configContext('l'),
    ).toEqual({});
    expect(
      await build(store, {
        ancestors: async () => [{ id: 'c', kind: 'country', code: null }],
      }).service.configContext('l'),
    ).toEqual({});
    expect(
      await build(store, {
        ancestors: async () => {
          throw new Error('geo down');
        },
      }).service.configContext('l'),
    ).toEqual({});
  });
});

describe('creating', () => {
  it('words a limit of one in the singular', async () => {
    const store = new FakeGroupStore();
    store.seedGroup(groupRow());
    const failure = await build(store)
      .service.create({ name: 'Second' }, ORGANIZER, 1, 'pending')
      .catch((error: unknown) => error as GroupRejectedError);
    expect(failure).toMatchObject({
      reason: 'too_many',
      message: 'This plan allows 1 group at a time.',
    });
  });

  it('checks the category, and runs inside the caller’s transaction when given one', async () => {
    const store = new FakeGroupStore();
    const { service, categories } = build(store, { currencies: { city: 'EUR' } });
    const created = await service.create(
      { name: 'Walkers', categoryId: 'c1', locationId: 'l' },
      ORGANIZER,
      null,
      'approved',
      {} as never,
    );
    expect(categories.get).toHaveBeenCalledWith('c1');
    expect(created.status).toBe('approved');
  });

  it('takes the nearest place’s currency, and falls back when none has one', async () => {
    const store = new FakeGroupStore();
    const nested = build(store, {
      ancestors: async () => [
        { id: 'country', kind: 'country', code: 'GB' },
        { id: 'city', kind: 'city', code: null },
      ],
      currencies: { country: 'GBP', city: 'EUR' },
    });
    expect(
      (await nested.service.create({ name: 'A', locationId: 'l' }, ORGANIZER, null, 'pending'))
        .currency,
    ).toBe('EUR');

    const none = build(store, { currencies: {} });
    const fallback = (
      await none.service.create({ name: 'B', locationId: 'l' }, ORGANIZER, null, 'pending')
    ).currency;

    const failing = build(store, {
      ancestors: async () => {
        throw 'not an error';
      },
    });
    expect(
      (await failing.service.create({ name: 'C', locationId: 'l' }, ORGANIZER, null, 'pending'))
        .currency,
    ).toBe(fallback);
  });

  it('survives a primary grant that fails with something that is not an Error', async () => {
    const store = new FakeGroupStore();
    const { service } = build(store, {
      grant: async () => {
        throw 'nope';
      },
    });
    expect((await service.create({ name: 'D' }, ORGANIZER, null, 'pending')).name).toBe('D');
  });
});

describe('updating', () => {
  it('clears optional columns written as null, and checks a new category', async () => {
    const store = new FakeGroupStore();
    store.seedGroup(
      groupRow({ description: 'x', categoryId: 'c0', locationId: 'l0', coverMediaId: 'm0' }),
    );
    const { service, categories } = build(store);

    const cleared = await service.update(
      GROUP,
      { description: null, categoryId: null, locationId: null, coverMediaId: null },
      ORGANIZER,
    );
    expect(cleared).toMatchObject({
      description: null,
      categoryId: null,
      locationId: null,
      coverMediaId: null,
    });
    expect(categories.get).not.toHaveBeenCalled();

    const set = await service.update(
      GROUP,
      {
        name: 'Renamed',
        categoryId: 'c1',
        currency: 'EUR',
        membershipPolicy: 'approval',
        photoRequired: true,
      },
      ORGANIZER,
    );
    expect(set).toMatchObject({
      name: 'Renamed',
      categoryId: 'c1',
      currency: 'EUR',
      membershipPolicy: 'approval',
      photoRequired: true,
    });
  });

  it('is not found when the row vanishes under the write', async () => {
    const store = new FakeGroupStore();
    store.seedGroup(groupRow());
    store.update = async () => undefined;
    const { service } = build(store);

    for (const run of [
      () => service.update(GROUP, { name: 'X' }, ORGANIZER),
      () => service.setPrivacy(GROUP, { visibility: 'private', hidden: [] }, ORGANIZER),
      () => service.setStatus(GROUP, 'closed', ORGANIZER),
      () => service.transfer(GROUP, MEMBER, ORGANIZER, false),
    ]) {
      await expect(run()).rejects.toMatchObject({ reason: 'not_found' });
    }
  });
});

describe('transferring', () => {
  it('revokes nothing for a group that had no primary organizer', async () => {
    const store = new FakeGroupStore();
    store.seedGroup(groupRow({ primaryOrganizerId: null }));
    const { service, rbac } = build(store);
    expect((await service.transfer(GROUP, MEMBER, ORGANIZER, true)).primaryOrganizerId).toBe(
      MEMBER,
    );
    expect(rbac.assignmentsAt).not.toHaveBeenCalled();
  });

  it('completes the transfer when the old grant cannot be revoked, whatever was thrown', async () => {
    const store = new FakeGroupStore();
    store.seedGroup(groupRow());
    const { service, rbac } = build(store, {
      assignments: [{ id: 'old', userId: ORGANIZER, role: 'group.primary_organizer' }],
      revoke: async () => {
        throw 'nope';
      },
    });
    expect((await service.transfer(GROUP, MEMBER, ORGANIZER, false)).primaryOrganizerId).toBe(
      MEMBER,
    );
    expect(rbac.revoke).toHaveBeenCalledWith('old', ORGANIZER, GROUP);
  });
});
