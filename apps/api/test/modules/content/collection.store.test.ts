/**
 * `CollectionStore` — counters, idempotent inserts and the erasure sweep.
 *
 * The SQL runs against PostgreSQL in the integration suite; this file pins the
 * branches around it: an insert that lost the race moves no counter, a
 * collaborator counter moves only on a transition into or out of `accepted`,
 * and erasure recounts only the collections it does not delete.
 */

import { describe, expect, it } from 'vitest';

import {
  CollectionNotFoundError,
  CollectionStore,
} from '../../../src/modules/content/collections/collection.store.js';
import { recordingManager, type RecordingOptions } from '../business/support/recording-manager.js';

const COLLECTION = 'aaaaaaaa-2222-4222-8222-222222222222';
const USER = 'bbbbbbbb-2222-4222-8222-222222222222';
const ENTITY = 'cccccccc-2222-4222-8222-222222222222';

function store(options: RecordingOptions = {}) {
  const harness = recordingManager(options);
  return { ...harness, store: new CollectionStore(harness.dataSource) };
}

describe('share slugs', () => {
  it('mints 32 hex characters, never the same twice', () => {
    const a = CollectionStore.mintShareSlug();
    expect(a).toMatch(/^[0-9a-f]{32}$/);
    expect(CollectionStore.mintShareSlug()).not.toBe(a);
  });
});

describe('collections', () => {
  it('reads by id, slug and default, and requires with a named error', async () => {
    const row = { id: COLLECTION };
    const h = store({ answers: { findOne: row, getMany: [row], getCount: 2 } });
    expect(await h.store.findById(COLLECTION)).toBe(row);
    expect(await h.store.require(COLLECTION, h.manager)).toBe(row);
    expect(await h.store.findBySlug('slug')).toBe(row);
    expect(await h.store.findDefault(USER, 'wishlist')).toBe(row);
    expect(await h.store.listOwned(USER)).toEqual([row]);
    expect(await h.store.countCustom(USER)).toBe(2);

    const miss = store();
    await expect(miss.store.require(COLLECTION)).rejects.toBeInstanceOf(CollectionNotFoundError);
  });

  it('counts the defaults it actually created, and zero for a non-array answer', async () => {
    const created = store({ query: [[{ id: '1' }, { id: '2' }]] });
    expect(await created.store.ensureDefaults(USER, 'private')).toBe(2);
    const [owner, kinds, names, visibility] = (created.callsOf('query')[0]?.args[1] ??
      []) as unknown[];
    expect(owner).toBe(USER);
    expect((kinds as string[]).length).toBe((names as string[]).length);
    expect(visibility).toBe('private');

    const lost = store({ query: [{ rowCount: 0 }] });
    expect(await lost.store.ensureDefaults(USER, 'private', lost.manager)).toBe(0);
  });

  it('creates, updates with a timestamp and deletes', async () => {
    const h = store({ answers: { findOne: { id: COLLECTION } } });
    expect(
      await h.store.create({
        ownerId: USER,
        kind: 'custom',
        name: 'Picks',
        description: null,
        visibility: 'public',
        shareSlug: null,
      }),
    ).toEqual({
      ownerId: USER,
      kind: 'custom',
      name: 'Picks',
      description: null,
      visibility: 'public',
      shareSlug: null,
    });
    await h.store.update(COLLECTION, { name: 'New' });
    expect(h.callsOf('update')[0]?.args[1]).toMatchObject({ name: 'New' });
    expect(
      (h.callsOf('update')[0]?.args[1] as { updatedAt: unknown } | undefined)?.updatedAt,
    ).toBeInstanceOf(Date);
    await h.store.delete(COLLECTION);
    expect(h.callsOf('delete')[0]?.args[0]).toEqual({ id: COLLECTION });
  });

  it('reads many by id, and nothing for an empty list', async () => {
    const h = store({ answers: { find: [{ id: COLLECTION }] } });
    expect(await h.store.collectionsByIds([])).toEqual([]);
    expect(h.calls).toHaveLength(0);
    expect(await h.store.collectionsByIds([COLLECTION])).toEqual([{ id: COLLECTION }]);
  });
});

describe('items', () => {
  it('lists, finds and counts items', async () => {
    const item = { id: 'i' };
    const h = store({ answers: { find: [item], findOne: item, countBy: 5, getRawMany: [] } });
    expect(await h.store.listItems(COLLECTION)).toEqual([item]);
    expect(await h.store.findItem(COLLECTION, 'product', ENTITY)).toBe(item);
    expect(await h.store.countItems(COLLECTION)).toBe(5);
    expect(await h.store.membershipsFor(USER, 'product', ENTITY)).toEqual([]);
  });

  it('bumps the counter and re-reads only when the insert returned an id', async () => {
    const input = {
      collectionId: COLLECTION,
      entityType: 'product' as const,
      entityId: ENTITY,
      note: null,
      addedBy: USER,
    };
    const added = store({ query: [[{ id: 'new' }]], answers: { findOne: { id: 'new' } } });
    expect(await added.store.addItem(input, added.manager)).toEqual({ id: 'new' });
    expect(added.callsOf('query')[1]?.args[1]).toEqual([COLLECTION, 1]);

    const existing = store({ query: [[]] });
    expect(await existing.store.addItem(input, existing.manager)).toBeNull();
    expect(existing.sql).toHaveLength(1);

    const odd = store({ query: [{}] });
    expect(await odd.store.addItem(input, odd.manager)).toBeNull();
  });

  it('updates an item with a timestamp', async () => {
    const h = store();
    await h.store.updateItem('i', { note: 'x' });
    expect(h.callsOf('update')[0]?.args[1]).toMatchObject({ note: 'x' });
  });

  it('removes an item and decrements, or answers null for a missing one', async () => {
    const h = store({ answers: { findOne: { id: 'i', collectionId: COLLECTION } } });
    expect(await h.store.removeItem('i', h.manager)).toEqual({ id: 'i', collectionId: COLLECTION });
    expect(h.callsOf('query')[0]?.args[1]).toEqual([COLLECTION, -1]);

    const miss = store();
    expect(await miss.store.removeItem('i', miss.manager)).toBeNull();
    expect(miss.callsOf('delete')).toHaveLength(0);
  });
});

describe('collaborators', () => {
  it('reads and counts collaborators', async () => {
    const h = store({ answers: { find: [], countBy: 1, findOne: null } });
    expect(await h.store.listCollaborators(COLLECTION)).toEqual([]);
    expect(await h.store.countAcceptedCollaborators(COLLECTION)).toBe(1);
    expect(await h.store.findCollaborator(COLLECTION, USER)).toBeNull();
  });

  it('upserts an invitation', async () => {
    const h = store();
    await h.store.upsertCollaborator(
      { collectionId: COLLECTION, userId: USER, invitedBy: 'owner' },
      h.manager,
    );
    expect(h.callsOf('query')[0]?.args[1]).toEqual([COLLECTION, USER, 'owner']);
  });

  it('does nothing for an answer with no invitation', async () => {
    const h = store();
    await h.store.setCollaboratorStatus(COLLECTION, USER, 'accepted', h.manager);
    expect(h.callsOf('update')).toHaveLength(0);
  });

  it('moves the counter only across the accepted boundary', async () => {
    const accept = store({ answers: { findOne: { status: 'pending' } } });
    await accept.store.setCollaboratorStatus(COLLECTION, USER, 'accepted', accept.manager);
    expect(accept.callsOf('query')[0]?.args[1]).toEqual([COLLECTION, 1]);
    expect(
      (accept.callsOf('update')[0]?.args[1] as { respondedAt: unknown } | undefined)?.respondedAt,
    ).toBeInstanceOf(Date);

    const leave = store({ answers: { findOne: { status: 'accepted' } } });
    await leave.store.setCollaboratorStatus(COLLECTION, USER, 'declined', leave.manager);
    expect(leave.callsOf('query')[0]?.args[1]).toEqual([COLLECTION, -1]);

    const reinvite = store({ answers: { findOne: { status: 'declined' } } });
    await reinvite.store.setCollaboratorStatus(COLLECTION, USER, 'pending', reinvite.manager);
    expect(reinvite.sql).toHaveLength(0);
    expect(reinvite.callsOf('update')[0]?.args[1]).toEqual({
      status: 'pending',
      respondedAt: null,
    });
  });

  it('removes a collaborator, decrementing only for an accepted one', async () => {
    const accepted = store({ answers: { findOne: { status: 'accepted' } } });
    expect(await accepted.store.deleteCollaborator(COLLECTION, USER, accepted.manager)).toBe(true);
    expect(accepted.sql).toHaveLength(1);

    const pending = store({ answers: { findOne: { status: 'pending' } } });
    expect(await pending.store.deleteCollaborator(COLLECTION, USER, pending.manager)).toBe(true);
    expect(pending.sql).toHaveLength(0);

    const none = store();
    expect(await none.store.deleteCollaborator(COLLECTION, USER, none.manager)).toBe(false);
  });

  it('lists collaborations with and without a status', async () => {
    const h = store();
    await h.store.listCollaborations(USER);
    await h.store.listCollaborations(USER, 'pending');
    expect(h.callsOf('find').map((c) => (c.args[0] as { where: unknown }).where)).toEqual([
      { userId: USER },
      { userId: USER, status: 'pending' },
    ]);
  });
});

describe('follows and reports', () => {
  it('follows, counting only a created row', async () => {
    const h = store({ query: [[{ user_id: USER }]], answers: { existsBy: true } });
    expect(await h.store.follow(COLLECTION, USER, h.manager)).toBe(true);
    expect(h.sql).toHaveLength(2);
    expect(await h.store.isFollowing(COLLECTION, USER)).toBe(true);

    const again = store({ query: [[]] });
    expect(await again.store.follow(COLLECTION, USER, again.manager)).toBe(false);
    expect(again.sql).toHaveLength(1);
  });

  it('unfollows, counting only a removed row', async () => {
    const h = store({ answers: { delete: { affected: 1 } } });
    expect(await h.store.unfollow(COLLECTION, USER, h.manager)).toBe(true);
    expect(h.callsOf('query')[0]?.args[1]).toEqual([COLLECTION, -1]);

    const none = store({ answers: { delete: {} } });
    expect(await none.store.unfollow(COLLECTION, USER, none.manager)).toBe(false);
    expect(none.sql).toHaveLength(0);

    expect(await none.store.listFollows(USER)).toEqual([]);
  });

  it('upserts a report with or without a manager', async () => {
    const h = store();
    const input = { collectionId: COLLECTION, reporterId: USER, reason: 'spam', detail: null };
    await h.store.upsertReport(input);
    await h.store.upsertReport(input, h.manager);
    expect(h.sql).toHaveLength(2);
  });
});

describe('editorial slots', () => {
  it('lists with and without a kind, finds, lists live, creates and deletes', async () => {
    const slot = { id: 's' };
    const h = store({ answers: { findOne: slot, getMany: [slot] } });
    await h.store.listSlots();
    await h.store.listSlots('featured');
    expect(h.callsOf('find').map((c) => (c.args[0] as { where: unknown }).where)).toEqual([
      {},
      { kind: 'featured' },
    ]);
    expect(await h.store.slotById('s')).toBe(slot);
    expect(await h.store.liveSlots('featured', null, new Date(0))).toEqual([slot]);
    expect(h.callsOf('andWhere')[0]?.args[1]).toEqual({ locationId: null });
    expect(await h.store.createSlot({ kind: 'featured' } as never, h.manager)).toEqual({
      kind: 'featured',
    });
    await h.store.deleteSlot('s', h.manager);
    expect(h.callsOf('delete')[0]?.args[0]).toEqual({ id: 's' });
  });
});

describe('erasure', () => {
  it('removes nothing for an account with no rows', async () => {
    const h = store();
    expect(await h.store.eraseFor(USER, h.manager)).toEqual({
      collections: 0,
      collection_items: 0,
      collection_collaborators: 0,
      collection_follows: 0,
      collection_reports: 0,
    });
    expect(h.callsOf('andWhere')[0]?.args).toEqual(['1 = 1', { ownedIds: [''] }]);
    expect(h.callsOf('delete')).toHaveLength(0);
  });

  it('deletes every contribution, recounts foreign collections once and skips owned ones', async () => {
    const h = store({
      answers: {
        'CollectionRow.find': [{ id: 'own' }],
        getMany: [
          { id: 'i1', collectionId: 'foreign' },
          { id: 'i2', collectionId: 'foreign' },
        ],
        'CollectionCollaboratorRow.find': [{ collectionId: 'own' }, { collectionId: 'other' }],
        'CollectionFollowRow.find': [{ collectionId: 'foreign' }],
        'CollectionReportRow.find': [{ id: 'r' }],
      },
    });

    const removed = await h.store.eraseFor(USER, h.manager);

    expect(removed).toEqual({
      collections: 1,
      collection_items: 2,
      collection_collaborators: 2,
      collection_follows: 1,
      collection_reports: 1,
    });
    expect(h.callsOf('andWhere')[0]?.args).toEqual([
      'i.collection_id NOT IN (:...ownedIds)',
      { ownedIds: ['own'] },
    ]);
    expect(h.callsOf('query').map((c) => c.args[1])).toEqual([['foreign'], ['other']]);
    expect(h.callsOf('delete').map((c) => c.entity)).toEqual([
      'CollectionItemRow',
      'CollectionCollaboratorRow',
      'CollectionFollowRow',
      'CollectionReportRow',
      'CollectionRow',
    ]);
  });
});
