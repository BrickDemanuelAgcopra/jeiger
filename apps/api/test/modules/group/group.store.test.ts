/**
 * `GroupStore` — the branches around its SQL and the row → answer mapping.
 *
 * The SQL runs against PostgreSQL in the integration suite. This file pins the
 * half a canned row can show: misses read as `undefined`, empty batches never
 * reach the database, each list filter narrows only when it is given, an
 * upsert inserts or updates depending on what it found, and the erasure reads
 * the `[rows, rowCount]` pair its header warns about.
 */

import { describe, expect, it } from 'vitest';

import { GroupStore } from '../../../src/modules/group/group.store.js';
import { GROUP, MEMBER, ORGANIZER, groupRow, memberRow } from './support/group-fakes.js';
import {
  recordingManager,
  sequence,
  type RecordingOptions,
} from '../business/support/recording-manager.js';

function store(options: RecordingOptions = {}) {
  const harness = recordingManager(options);
  return { ...harness, store: new GroupStore(harness.dataSource) };
}

describe('reading groups', () => {
  it('answers undefined for a miss and the row for a hit', async () => {
    const miss = store();
    expect(await miss.store.findById(GROUP)).toBeUndefined();
    expect(await miss.store.findBySlug('walkers')).toBeUndefined();

    const row = groupRow();
    const hit = store({ answers: { findOne: row } });
    expect(await hit.store.findById(GROUP, hit.manager)).toBe(row);
    expect(await hit.store.findBySlug('walkers')).toBe(row);
  });

  it('keys a batch by id and skips the database for none', async () => {
    const empty = store();
    expect((await empty.store.findMany([])).size).toBe(0);
    expect(empty.calls).toEqual([]);

    const row = groupRow();
    const h = store({ answers: { find: [row] } });
    expect((await h.store.findMany([GROUP])).get(GROUP)).toBe(row);
  });

  it('says a slug is taken only when a row came back', async () => {
    const taken = store({ query: [[{ id: GROUP }]] });
    expect(await taken.store.slugTaken('walkers')).toBe(true);
    expect(taken.callsOf('query')[0]?.args[1]).toEqual(['walkers', null]);

    const free = store();
    expect(await free.store.slugTaken('walkers', GROUP)).toBe(false);
    expect(free.callsOf('query')[0]?.args[1]).toEqual(['walkers', GROUP]);
  });

  it('counts owned and billable groups', async () => {
    const h = store({ answers: { count: sequence(3, 1) } });
    expect(await h.store.countOwned(ORGANIZER)).toBe(3);
    expect(await h.store.countBillable(ORGANIZER)).toBe(1);
  });

  it('walks ids from the start and after a cursor', async () => {
    const h = store({ answers: { getRawMany: [{ id: 'a' }] } });
    expect(await h.store.scanIds(null, 1)).toEqual(['a']);
    await h.store.scanIds('a', 1);
    expect(h.callsOf('where').map((call) => call.args[0])).toEqual(['1 = 1', 'grp.id > :after']);
  });

  it('narrows the console list only by non-empty filters, trimming the query', async () => {
    const bare = store({ answers: { getManyAndCount: [[groupRow()], 1] } });
    expect((await bare.store.list({ limit: 5, offset: 0 })).total).toBe(1);
    await bare.store.list({ statuses: [], visibilities: [], query: '   ', limit: 5, offset: 0 });
    expect(bare.callsOf('andWhere')).toHaveLength(0);

    const all = store();
    await all.store.list({
      statuses: ['pending'],
      visibilities: ['private'],
      query: ' walk ',
      limit: 5,
      offset: 0,
    });
    expect(all.callsOf('andWhere').map((call) => call.args[1])).toEqual([
      { statuses: ['pending'] },
      { visibilities: ['private'] },
      { q: '%walk%' },
    ]);
  });

  it('lists the groups one account runs', async () => {
    const h = store();
    expect(await h.store.ownedBy(ORGANIZER)).toEqual([]);
    expect(h.callsOf('find')[0]?.args[0]).toMatchObject({
      where: { primaryOrganizerId: ORGANIZER },
    });
  });
});

describe('writing groups', () => {
  it('inserts, and updates then re-reads', async () => {
    const row = groupRow();
    const h = store({ answers: { findOne: row } });
    expect(
      await h.store.insert({
        slug: 's',
        name: 'n',
        currency: 'GBP',
        createdBy: ORGANIZER,
        primaryOrganizerId: ORGANIZER,
        status: 'pending',
      }),
    ).toMatchObject({ slug: 's' });
    expect(await h.store.update(GROUP, { name: 'X' })).toBe(row);

    const gone = store();
    expect(await gone.store.update(GROUP, { name: 'X' })).toBeUndefined();
  });

  it('moves the member count by a delta in SQL', async () => {
    const h = store();
    await h.store.bumpMemberCount(GROUP, -1);
    expect(h.callsOf('query')[0]?.args[1]).toEqual([GROUP, -1]);
  });

  it('replaces questions, returning nothing for an empty set', async () => {
    const h = store({ answers: { find: [{ id: 'q' }] } });
    expect(await h.store.setQuestions(GROUP, [], h.manager)).toEqual([]);
    expect(h.callsOf('insert')).toHaveLength(0);

    expect(
      await h.store.setQuestions(
        GROUP,
        [
          { prompt: 'Why?', required: true },
          { prompt: 'Where?', required: false },
        ],
        h.manager,
      ),
    ).toEqual([{ id: 'q' }]);
    expect(h.callsOf('insert')[0]?.args[0]).toEqual([
      { groupId: GROUP, position: 0, prompt: 'Why?', required: true },
      { groupId: GROUP, position: 1, prompt: 'Where?', required: false },
    ]);
    expect(await h.store.questionsFor(GROUP)).toEqual([{ id: 'q' }]);
  });
});

describe('members', () => {
  it('reads a membership by pair and by id', async () => {
    const miss = store();
    expect(await miss.store.member(GROUP, MEMBER)).toBeUndefined();
    expect(await miss.store.memberById('m')).toBeUndefined();

    const row = memberRow();
    const hit = store({ answers: { findOne: row } });
    expect(await hit.store.member(GROUP, MEMBER, hit.manager)).toBe(row);
    expect(await hit.store.memberById('m')).toBe(row);
  });

  it('pages members, narrowing by status only when given', async () => {
    const h = store({ answers: { findAndCount: [[memberRow()], 1] } });
    expect((await h.store.members({ groupId: GROUP, limit: 5, offset: 0 })).total).toBe(1);
    await h.store.members({ groupId: GROUP, statuses: [], limit: 5, offset: 0 });
    await h.store.members({ groupId: GROUP, statuses: ['active'], limit: 5, offset: 0 });
    const wheres = h
      .callsOf('findAndCount')
      .map((call) => (call.args[0] as { where: Record<string, unknown> }).where);
    expect(wheres[0]).toEqual({ groupId: GROUP });
    expect(wheres[1]).toEqual({ groupId: GROUP });
    expect(wheres[2]).toHaveProperty('status');
    expect(await h.store.membershipsOf(MEMBER)).toEqual([]);
  });

  it('inserts a new membership and updates an existing one', async () => {
    const fresh = store();
    const row = { groupId: GROUP, userId: MEMBER, status: 'active' as const };
    expect(await fresh.store.upsertMember(row, fresh.manager)).toEqual(row);
    expect(fresh.callsOf('save')).toHaveLength(1);

    const existing = memberRow({ id: 'm1' });
    const updated = memberRow({ id: 'm1', status: 'active' });
    const known = store({ answers: { findOne: sequence(existing, updated) } });
    expect(await known.store.upsertMember(row, known.manager)).toBe(updated);
    expect(known.callsOf('update')[0]?.args[0]).toEqual({ id: 'm1' });

    const vanished = store({ answers: { findOne: sequence(existing, null) } });
    expect(await vanished.store.upsertMember(row, vanished.manager)).toBe(existing);
  });

  it('updates a membership and re-reads it', async () => {
    const miss = store();
    expect(await miss.store.updateMember('m', { status: 'banned' }, miss.manager)).toBeUndefined();
    const row = memberRow();
    const hit = store({ answers: { findOne: row } });
    expect(await hit.store.updateMember('m', { status: 'banned' }, hit.manager)).toBe(row);
  });

  it('maps active member reads', async () => {
    const joined = new Date('2026-01-01T00:00:00Z');
    const h = store({
      query: [
        [{ user_id: MEMBER }],
        [{ n: 7 }],
        [],
        [{ user_id: ORGANIZER }],
        [
          { user_id: MEMBER, joined_at: joined, custom_title: 'Host' },
          { user_id: ORGANIZER, joined_at: null, custom_title: null },
        ],
        [{ group_id: GROUP }],
        [[{ group_id: GROUP }], 1],
      ],
    });
    expect(await h.store.activeMemberIds(GROUP)).toEqual([MEMBER]);
    expect(await h.store.activeMemberCount(GROUP)).toBe(7);
    expect(await h.store.activeMemberCount(GROUP)).toBe(0);
    expect(await h.store.activeMemberPage(GROUP, null, 10)).toEqual([ORGANIZER]);
    expect(await h.store.activeMembersAmong(GROUP, [MEMBER, ORGANIZER])).toEqual([
      { userId: MEMBER, joinedAt: joined, customTitle: 'Host' },
      { userId: ORGANIZER, joinedAt: null, customTitle: null },
    ]);
    expect(await h.store.activeMembershipGroupIds(MEMBER)).toEqual([GROUP]);
    expect(await h.store.deleteMembershipsFor(MEMBER, h.manager)).toEqual([GROUP]);
  });

  it('skips the database for an empty candidate list', async () => {
    const h = store();
    expect(await h.store.activeMembersAmong(GROUP, [])).toEqual([]);
    expect(h.calls).toEqual([]);
  });
});

describe('duplicates', () => {
  it('binds a missing exception as null', async () => {
    const rows = [{ id: GROUP, name: 'Walkers', locationId: null }];
    const h = store({ query: [rows, []] });
    expect(await h.store.duplicateCandidates('Walkers', 5)).toBe(rows);
    await h.store.duplicateCandidates('Walkers', 5, GROUP);
    expect(h.callsOf('query').map((call) => call.args[1])).toEqual([
      ['Walkers', 5, null],
      ['Walkers', 5, GROUP],
    ]);
  });
});
