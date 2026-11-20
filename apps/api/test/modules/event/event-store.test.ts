/**
 * `EventStore` — the branches a database cannot show.
 *
 * The SQL runs against PostgreSQL in `event.integration.test.ts`. Here: which
 * optional filters reach a query builder, that the page reads keep the SQL's
 * order rather than the `IN`'s, that `$5` is bound only where a clause names it,
 * and that empty inputs never reach the database.
 */

import { describe, expect, it } from 'vitest';

import { EventStore } from '../../../src/modules/event/event.store.js';

import { fakeDb } from '../rsvp/support/fake-db.js';

const USER = '22222222-2222-4222-8222-222222222222';
const NOW = new Date('2026-09-01T12:00:00Z');
const CALENDAR = { userId: USER, now: NOW, limit: 10, offset: 0 };

describe('EventStore', () => {
  it('single reads answer undefined for a missing row', async () => {
    const db = fakeDb();
    const store = new EventStore(db.dataSource);
    expect(await store.findById('e')).toBeUndefined();
    expect(await store.findForUpdate('e', db.manager)).toBeUndefined();
    expect(await store.findParticipant('p')).toBeUndefined();
    expect(await store.findParticipantByTokenHash('e', 'h')).toBeUndefined();
    expect(await store.findParticipantByUser('e', USER)).toBeUndefined();
    expect(await store.update('e', { title: 'x' })).toBeUndefined();

    db.queue(
      'findOne',
      { id: 'a' },
      { id: 'b' },
      { id: 'c' },
      { id: 'd' },
      { id: 'e' },
      { id: 'f' },
    );
    expect(await store.findById('e', db.manager)).toEqual({ id: 'a' });
    expect(await store.findForUpdate('e', db.manager)).toEqual({ id: 'b' });
    expect(await store.findParticipant('p', db.manager)).toEqual({ id: 'c' });
    expect(await store.findParticipantByTokenHash('e', 'h')).toEqual({ id: 'd' });
    expect(await store.findParticipantByUser('e', USER)).toEqual({ id: 'e' });
    expect(await store.update('e', { title: 'x' }, db.manager)).toEqual({ id: 'f' });

    const locked = db.callsOf('findOne')[7]?.args[0] as { lock?: { mode: string } };
    expect(locked.lock?.mode).toBe('pessimistic_write');
  });

  it('findMany short-circuits and keys by id', async () => {
    const db = fakeDb();
    const store = new EventStore(db.dataSource);
    expect((await store.findMany([])).size).toBe(0);
    expect(db.calls).toHaveLength(0);
    db.queue('find', [{ id: 'a' }, { id: 'b' }]);
    const map = await store.findMany(['a', 'b']);
    expect([...map.keys()]).toEqual(['a', 'b']);
  });

  it('insert, delete and participant writes', async () => {
    const db = fakeDb();
    const store = new EventStore(db.dataSource);
    const row = await store.insert({ type: 'meetup', currency: 'EUR' }, db.manager);
    expect(row.type).toBe('meetup');
    await store.delete('e');
    const participant = await store.insertParticipant(
      {
        eventId: 'e',
        userId: null,
        name: 'Ann',
        emailEncrypted: null,
        emailIndex: null,
        phoneEncrypted: null,
        phoneIndex: null,
        createdBy: USER,
      },
      db.manager,
    );
    expect(participant.name).toBe('Ann');
    await store.updateParticipant('e', 'p', { status: 'Accepted' }, db.manager);
    expect(db.callsOf('update')[0]?.args[0]).toEqual({ id: 'p', eventId: 'e' });

    expect(await store.removeParticipant('e', 'p')).toBe(false);
    db.queue('delete', { affected: 1 }, { affected: undefined });
    expect(await store.removeParticipant('e', 'p', db.manager)).toBe(true);
    expect(await store.removeParticipant('e', 'p')).toBe(false);
  });

  it('adminList adds each filter only when it says something', async () => {
    const db = fakeDb();
    const store = new EventStore(db.dataSource);
    db.queue('getManyAndCount', [[{ id: 'a' }], 1]);
    expect(await store.adminList({ limit: 10, offset: 0 })).toEqual({
      items: [{ id: 'a' }],
      total: 1,
    });
    await store.adminList({
      types: [],
      statuses: [],
      formats: [],
      query: '   ',
      limit: 10,
      offset: 0,
    });
    expect(db.callsOf('qb.andWhere')).toHaveLength(0);

    await store.adminList(
      {
        types: ['meetup'],
        statuses: ['published'],
        state: 'Confirmed',
        formats: ['online'],
        isPaid: false,
        recurring: true,
        groupId: 'g',
        organizerUserId: USER,
        query: '  pottery ',
        limit: 10,
        offset: 0,
      },
      db.manager,
    );
    const clauses = db.callsOf('qb.andWhere').map((c) => c.args[0]);
    expect(clauses).toHaveLength(9);
    expect(clauses).toContain('e.series_id IS NOT NULL');
    const title = db.callsOf('qb.andWhere').at(-1)?.args[1];
    expect(title).toEqual({ q: '%pottery%' });

    await store.adminList({ recurring: false, limit: 1, offset: 0 });
    expect(db.callsOf('qb.andWhere').at(-1)?.args[0]).toBe('e.series_id IS NULL');
  });

  it('negotiationPage skips the counts for an empty page and groups them otherwise', async () => {
    const db = fakeDb();
    const store = new EventStore(db.dataSource);
    const empty = await store.negotiationPage({ states: [], types: [], limit: 5, offset: 0 });
    expect(empty).toEqual({ items: [], counts: new Map(), total: 0 });
    expect(db.callsOf('getRawMany')).toHaveLength(0);

    db.queue('getManyAndCount', [[{ id: 'e1' }, { id: 'e2' }], 2]);
    db.queue('getRawMany', [
      { eventId: 'e1', status: 'Accepted', count: 2 },
      { eventId: 'e1', status: 'Invited', count: 1 },
      { eventId: 'e2', status: 'Rejected', count: 3 },
    ]);
    const page = await store.negotiationPage(
      { states: ['Sent'], types: ['date'], organizerUserId: USER, limit: 5, offset: 0 },
      db.manager,
    );
    expect(page.total).toBe(2);
    expect(page.counts.get('e1')).toEqual(
      new Map([
        ['Accepted', 2],
        ['Invited', 1],
      ]),
    );
    expect(page.counts.get('e2')?.get('Rejected')).toBe(3);
    expect(db.callsOf('qb.andWhere')).toHaveLength(3);
  });

  it('participatedEventIds and scanIds map ids', async () => {
    const db = fakeDb();
    const store = new EventStore(db.dataSource);
    db.queue('query', [{ event_id: 'e1' }]);
    expect(await store.participatedEventIds(USER, 5)).toEqual(['e1']);
    expect(db.queryParams(0)).toEqual([USER, 5]);

    db.queue('getRawMany', [{ id: 'a' }], [{ id: 'b' }]);
    expect(await store.scanIds(null, 10)).toEqual(['a']);
    expect(await store.scanIds('a', 10, db.manager)).toEqual(['b']);
    const wheres = db.callsOf('qb.where').map((c) => c.args[0]);
    expect(wheres).toEqual(['1 = 1', 'e.id > :after']);
  });

  it('publicPage adds only the filters it was given', async () => {
    const db = fakeDb();
    const store = new EventStore(db.dataSource);
    await store.publicPage({ after: null, limit: 10, statuses: ['published'], excludedTypes: [] });
    expect(db.callsOf('qb.andWhere')).toHaveLength(0);
    db.queue('getMany', [{ id: 'x' }]);
    expect(
      await store.publicPage(
        {
          after: 'a',
          limit: 10,
          statuses: ['published'],
          excludedTypes: ['date'],
          categoryId: 'c',
          locationId: 'l',
        },
        db.manager,
      ),
    ).toEqual([{ id: 'x' }]);
    expect(db.callsOf('qb.andWhere')).toHaveLength(4);
  });

  it('themes read in order and bucket per event', async () => {
    const db = fakeDb();
    const store = new EventStore(db.dataSource);
    db.queue('find', [{ productId: 'p1' }, { productId: 'p2' }]);
    expect(await store.themesFor('e')).toEqual(['p1', 'p2']);
    expect((await store.themesForMany([])).size).toBe(0);
    db.queue('find', [
      { eventId: 'e1', productId: 'a' },
      { eventId: 'e1', productId: 'b' },
      { eventId: 'e2', productId: 'c' },
    ]);
    const many = await store.themesForMany(['e1', 'e2'], db.manager);
    expect(many.get('e1')).toEqual(['a', 'b']);
    expect(many.get('e2')).toEqual(['c']);
  });

  it('replacing themes and hosts deletes first and inserts only a non-empty set', async () => {
    const db = fakeDb();
    const store = new EventStore(db.dataSource);
    await store.replaceThemes('e', [], db.manager);
    expect(db.callsOf('insert')).toHaveLength(0);
    await store.replaceThemes('e', ['p1', 'p2'], db.manager);
    expect(db.callsOf('insert')[0]?.args[0]).toEqual([
      { eventId: 'e', productId: 'p1', position: 0, quantity: 1 },
      { eventId: 'e', productId: 'p2', position: 1, quantity: 1 },
    ]);

    expect(await store.replaceHosts('e', [], db.manager)).toEqual([]);
    db.queue('find', [{ id: 'h1' }]);
    expect(
      await store.replaceHosts('e', [{ userId: USER, name: 'Host', role: 'host' }], db.manager),
    ).toEqual([{ id: 'h1' }]);
    expect(db.callsOf('insert')[1]?.args[0]).toEqual([
      { eventId: 'e', userId: USER, name: 'Host', role: 'host', position: 0 },
    ]);
    expect(db.callsOf('delete')).toHaveLength(4);
  });

  it('isHost, hosts and participants', async () => {
    const db = fakeDb();
    const store = new EventStore(db.dataSource);
    expect(await store.isHost('e', USER)).toBe(false);
    db.queue('count', 1);
    expect(await store.isHost('e', USER, db.manager)).toBe(true);
    await store.hostsFor('e');
    await store.participantsFor('e');
    await store.organizedBy(USER);
    await store.participationsOf(USER);
    expect(db.callsOf('find').map((c) => c.entity)).toEqual([
      'EventHostRow',
      'EventParticipantRow',
      'EventRow',
      'EventParticipantRow',
    ]);
  });

  it('countParticipantsForUpdate locks then counts', async () => {
    const db = fakeDb();
    const store = new EventStore(db.dataSource);
    expect(await store.countParticipantsForUpdate('e', db.manager)).toBe(0);
    db.queue('query', [], [{ count: 4 }]);
    expect(await store.countParticipantsForUpdate('e', db.manager)).toBe(4);
    expect(db.querySql(0)).toContain('FOR UPDATE');
  });

  it('calendar pages bind $5 only where the clause names it and keep the SQL order', async () => {
    const db = fakeDb();
    const store = new EventStore(db.dataSource);
    expect(await store.hosting(CALENDAR)).toEqual({ items: [], total: 0 });
    expect(db.queryParams(0)).toEqual([USER, NOW, 10, 0]);

    db.queue('query', [
      { id: 'b', total: 3 },
      { id: 'missing', total: 3 },
      { id: 'a', total: 3 },
    ]);
    db.queue('find', [{ id: 'a' }, { id: 'b' }]);
    const page = await store.attending({ ...CALENDAR, attendedEventIds: ['a'] }, db.manager);
    expect(page.items.map((e) => e.id)).toEqual(['b', 'a']);
    expect(page.total).toBe(3);
    expect(db.queryParams(1)[4]).toEqual(['a']);

    await store.past(CALENDAR);
    expect(db.queryParams(2)[4]).toEqual([]);
    await store.saved(CALENDAR);
    expect(db.queryParams(3)).toHaveLength(4);
  });

  it('calendarEvents defaults until to null and drops ids that vanished', async () => {
    const db = fakeDb();
    const store = new EventStore(db.dataSource);
    db.queue('query', [{ id: 'x' }, { id: 'y' }]);
    db.queue('find', [{ id: 'y' }]);
    const rows = await store.calendarEvents({
      userId: USER,
      from: NOW,
      attendedEventIds: [],
      limit: 5,
    });
    expect(rows.map((r) => r.id)).toEqual(['y']);
    expect(db.queryParams(0)[3]).toBeNull();

    const until = new Date('2026-12-01T00:00:00Z');
    await store.calendarEvents({
      userId: USER,
      from: NOW,
      until,
      attendedEventIds: ['z'],
      limit: 5,
    });
    expect(db.queryParams(1)[3]).toBe(until);
  });

  it('forGroup picks the window SQL and keeps the order', async () => {
    const db = fakeDb();
    const store = new EventStore(db.dataSource);
    const base = { groupId: 'g', now: NOW, excludedTypes: ['date'], limit: 5, offset: 0 };
    expect(await store.forGroup({ ...base, window: 'upcoming' })).toEqual({ items: [], total: 0 });
    expect(db.querySql(0)).toContain('starts_at ASC');

    db.queue('query', [
      { id: 'b', total: 2 },
      { id: 'gone', total: 2 },
    ]);
    db.queue('find', [{ id: 'b' }]);
    const past = await store.forGroup({ ...base, window: 'past' }, db.manager);
    expect(past).toEqual({ items: [{ id: 'b' }], total: 2 });
    expect(db.querySql(1)).toContain('starts_at DESC');
  });

  it('erasure deletes answer affected counts', async () => {
    const db = fakeDb();
    const store = new EventStore(db.dataSource);
    expect(await store.deleteParticipationsFor(USER, db.manager)).toBe(0);
    db.queue('delete', { affected: undefined }, { affected: 2 });
    expect(await store.deleteHostingsFor(USER, db.manager)).toBe(0);
    expect(await store.deleteHostingsFor(USER, db.manager)).toBe(2);
  });
});
