/**
 * The event module's smaller stores — templates, drafts, series, integration
 * connections and calendar sync items — and the branches a database cannot
 * show: unreadable JSON left out rather than cast, conditional updates read
 * back as "did this call win?", optional patch keys, and empty-input short
 * circuits.
 */

import { describe, expect, it } from 'vitest';
import { eventTemplateContent } from '@jeiger/contracts';

import { CalendarSyncStore } from '../../../src/modules/event/calendar/google/calendar-sync.store.js';
import { EventDraftStore } from '../../../src/modules/event/drafts/event-draft.store.js';
import { IntegrationConnectionStore } from '../../../src/modules/event/integrations/integration-connection.store.js';
import { EventSeriesStore } from '../../../src/modules/event/recurrence/event-series.store.js';
import { EventTemplateStore } from '../../../src/modules/event/templates/event-template.store.js';

import { fakeDb } from '../rsvp/support/fake-db.js';

const USER = '22222222-2222-4222-8222-222222222222';
const NOW = new Date('2026-09-01T12:00:00Z');
const CONTENT = eventTemplateContent({ title: 'Quiz night' });

describe('EventTemplateStore', () => {
  it('single reads and the lock', async () => {
    const db = fakeDb();
    const store = new EventTemplateStore(db.dataSource);
    expect(await store.findById('t')).toBeUndefined();
    expect(await store.lock('t', db.manager)).toBeUndefined();
    db.queue('findOne', { id: 't' }, { id: 'locked' });
    expect(await store.findById('t', db.manager)).toEqual({ id: 't' });
    expect(await store.lock('t', db.manager)).toEqual({ id: 'locked' });
    db.queue('count', 3);
    expect(await store.countFor(USER)).toBe(3);
    db.queue('findAndCount', [[{ id: 't' }], 1]);
    expect(await store.listFor(USER, { limit: 5, offset: 0 })).toEqual({
      rows: [{ id: 't' }],
      total: 1,
    });
  });

  it('listForAdmin adds only the filters given', async () => {
    const db = fakeDb();
    const store = new EventTemplateStore(db.dataSource);
    await store.listForAdmin({ limit: 5, offset: 0 });
    expect(db.callsOf('qb.andWhere')).toHaveLength(0);
    db.queue('getManyAndCount', [[{ id: 't' }], 1]);
    expect(
      await store.listForAdmin({ ownerUserId: USER, producesType: 'meetup', limit: 5, offset: 0 }),
    ).toEqual({ rows: [{ id: 't' }], total: 1 });
    expect(db.callsOf('qb.andWhere')).toHaveLength(2);
  });

  it('versionsOf leaves out a body that no longer parses', async () => {
    const db = fakeDb();
    const store = new EventTemplateStore(db.dataSource);
    db.queue('find', [
      { version: 2, content: CONTENT, createdAt: NOW },
      { version: 1, content: { title: 1 }, createdAt: NOW },
    ]);
    expect(await store.versionsOf('t')).toEqual([{ version: 2, content: CONTENT, createdAt: NOW }]);
  });

  it('currentVersionsOf binds two arrays and drops unreadable bodies', async () => {
    const db = fakeDb();
    const store = new EventTemplateStore(db.dataSource);
    expect((await store.currentVersionsOf([])).size).toBe(0);
    expect(db.calls).toHaveLength(0);
    db.queue('query', [
      { templateId: 'a', content: CONTENT },
      { templateId: 'b', content: 'broken' },
    ]);
    const map = await store.currentVersionsOf([
      { id: 'a', version: 2 },
      { id: 'b', version: 1 },
    ]);
    expect([...map.keys()]).toEqual(['a']);
    expect(db.queryParams(0)).toEqual([
      ['a', 'b'],
      [2, 1],
    ]);
  });

  it('versionOf answers undefined for a missing or unreadable row', async () => {
    const db = fakeDb();
    const store = new EventTemplateStore(db.dataSource);
    expect(await store.versionOf('t', 1)).toBeUndefined();
    db.queue('findOne', { content: 'broken' }, { content: CONTENT });
    expect(await store.versionOf('t', 1, db.manager)).toBeUndefined();
    expect(await store.versionOf('t', 1)).toEqual(CONTENT);
  });

  it('appliedCounts coerces the count and short-circuits', async () => {
    const db = fakeDb();
    const store = new EventTemplateStore(db.dataSource);
    expect((await store.appliedCounts([])).size).toBe(0);
    db.queue('getRawMany', [{ templateId: 'a', count: '4' }]);
    expect((await store.appliedCounts(['a'])).get('a')).toBe(4);
  });

  it('insert saves version 1 of the body beside the row', async () => {
    const db = fakeDb();
    const store = new EventTemplateStore(db.dataSource);
    db.queue('save', { id: 't1' });
    const row = await store.insert(
      { ownerUserId: USER, name: 'Quiz', producesType: 'meetup' },
      CONTENT,
      db.manager,
    );
    expect(row).toEqual({ id: 't1' });
    expect(db.callsOf('save', 'EventTemplateVersionRow')[0]?.args[0]).toMatchObject({
      templateId: 't1',
      version: 1,
      createdBy: USER,
    });
  });

  it('bumpVersion reads the number from the CTE', async () => {
    const db = fakeDb();
    const store = new EventTemplateStore(db.dataSource);
    db.queue('query', [{ version: '3' }]);
    expect(await store.bumpVersion('t', db.manager)).toBe(3);
  });

  it('other writes', async () => {
    const db = fakeDb();
    const store = new EventTemplateStore(db.dataSource);
    await store.rename('t', 'New', db.manager);
    await store.recordApplication(
      { templateId: 't', version: 1, eventId: 'e', appliedBy: USER },
      db.manager,
    );
    await store.delete('t');
    expect(await store.deleteForOwner(USER, db.manager)).toBe(0);
    db.queue('delete', { affected: 2 });
    expect(await store.deleteForOwner(USER, db.manager)).toBe(2);
  });
});

describe('EventDraftStore', () => {
  it('reads answer undefined when absent', async () => {
    const db = fakeDb();
    const store = new EventDraftStore(db.dataSource);
    expect(await store.findById('d')).toBeUndefined();
    expect(
      await store.findOpen(USER, { fromProductId: null, matchId: null }, 'meetup'),
    ).toBeUndefined();
    db.queue('findOne', { id: 'd' });
    db.queue('getOne', { id: 'open' });
    expect(await store.findById('d', db.manager)).toEqual({ id: 'd' });
    expect(
      await store.findOpen(USER, { fromProductId: 'p', matchId: null }, 'meetup', db.manager),
    ).toEqual({ id: 'open' });
    db.queue('getMany', [{ id: 'd' }]);
    expect(await store.listForUser(USER, 5)).toEqual([{ id: 'd' }]);
  });

  it('insert defaults the match pair to null', async () => {
    const db = fakeDb();
    const store = new EventDraftStore(db.dataSource);
    const base = {
      createdBy: USER,
      type: 'meetup' as const,
      fromProductId: null,
      themeProductIds: ['p'],
      venueBusinessId: null,
      categoryId: null,
      currency: 'EUR',
    };
    const draft = await store.insert(base);
    expect(draft).toMatchObject({ matchId: null, inviteeUserId: null, themeProductIds: ['p'] });
    const date = await store.insert({ ...base, matchId: 'm', inviteeUserId: 'u' }, db.manager);
    expect(date).toMatchObject({ matchId: 'm', inviteeUserId: 'u' });
  });

  it('markConverted is true only when exactly one open row moved', async () => {
    const db = fakeDb();
    const store = new EventDraftStore(db.dataSource);
    expect(await store.markConverted('d', 'e', db.manager)).toBe(false);
    db.queue('execute', { affected: 1 }, {});
    expect(await store.markConverted('d', 'e', db.manager)).toBe(true);
    expect(await store.markConverted('d', 'e', db.manager)).toBe(false);
  });

  it('venue, removal and erasure', async () => {
    const db = fakeDb();
    const store = new EventDraftStore(db.dataSource);
    await store.setVenue('d', 'b');
    await store.remove('d', db.manager);
    await store.allForUser(USER);
    expect(await store.deleteForUser(USER)).toBe(0);
    db.queue('delete', { affected: 5 });
    expect(await store.deleteForUser(USER, db.manager)).toBe(5);
  });
});

describe('EventSeriesStore', () => {
  it('reads, writes and the materialisation page', async () => {
    const db = fakeDb();
    const store = new EventSeriesStore(db.dataSource);
    expect(await store.findById('s')).toBeUndefined();
    expect(await store.findForUpdate('s', db.manager)).toBeUndefined();
    db.queue('findOne', { id: 's' }, { id: 'locked' });
    expect(await store.findById('s', db.manager)).toEqual({ id: 's' });
    expect(await store.findForUpdate('s', db.manager)).toEqual({ id: 'locked' });

    const row = await store.insert(
      {
        organizerUserId: USER,
        rrule: 'FREQ=WEEKLY',
        timezone: 'Europe/Berlin',
        firstStartsAt: NOW,
        maxOccurrences: 10,
        createdBy: USER,
      },
      db.manager,
    );
    expect(row.status).toBe('draft');
    await store.update('s', { rrule: 'FREQ=DAILY' }, db.manager);
    await store.reanchor('s', NOW, 'UTC', db.manager);
    await store.delete('s', db.manager);
    expect(db.callsOf('update')[1]?.args[0]).toEqual({ id: 's', status: 'draft' });
    expect(db.callsOf('delete')[0]?.args[0]).toEqual({ id: 's', status: 'draft' });

    await store.occurrencesOf('s');
    await store.organizedBy(USER, db.manager);
    db.queue('query', [{ id: 's1' }]);
    expect(await store.dueForMaterialisation(NOW, 10)).toEqual(['s1']);
  });

  it('anonymiseOrganizer counts organizer and creator detaches', async () => {
    const db = fakeDb();
    const store = new EventSeriesStore(db.dataSource);
    expect(await store.anonymiseOrganizer(USER, db.manager)).toBe(0);
    db.queue('update', { affected: 2 }, { affected: 1 }, { affected: 9 });
    expect(await store.anonymiseOrganizer(USER, db.manager)).toBe(3);
  });
});

describe('IntegrationConnectionStore', () => {
  const TOKENS = {
    accessTokenEncrypted: Buffer.from('a'),
    refreshTokenEncrypted: Buffer.from('r'),
    accessExpiresAt: NOW,
    scopes: ['calendar'],
  };

  it('find, list and upsert', async () => {
    const db = fakeDb();
    const store = new IntegrationConnectionStore(db.dataSource);
    expect(await store.find(USER, 'google_calendar')).toBeUndefined();
    db.queue('findOne', { id: 'c' });
    expect(await store.find(USER, 'google_calendar')).toEqual({ id: 'c' });
    await store.listFor(USER);
    await store.upsert(USER, 'google_calendar', TOKENS);
    expect(db.queryParams(0)[5]).toEqual(['calendar']);
  });

  it('storeRefreshed keeps a refresh token and scopes it was not given', async () => {
    const db = fakeDb();
    const store = new IntegrationConnectionStore(db.dataSource);
    await store.storeRefreshed('c', TOKENS);
    await store.storeRefreshed('c', { ...TOKENS, refreshTokenEncrypted: null, scopes: [] });
    const [full, partial] = db.callsOf('update').map((c) => c.args[1] as Record<string, unknown>);
    expect(full).toHaveProperty('refreshTokenEncrypted');
    expect(full).toHaveProperty('scopes');
    expect(partial).not.toHaveProperty('refreshTokenEncrypted');
    expect(partial).not.toHaveProperty('scopes');
    expect(partial).toMatchObject({ status: 'active', lastError: null });
  });

  it('markError truncates the reason to 100 characters', async () => {
    const db = fakeDb();
    const store = new IntegrationConnectionStore(db.dataSource);
    await store.markError('c', 'x'.repeat(150));
    const patch = db.callsOf('update')[0]?.args[1] as { lastError: string };
    expect(patch.lastError).toHaveLength(100);
  });

  it('delete reports whether a row went', async () => {
    const db = fakeDb();
    const store = new IntegrationConnectionStore(db.dataSource);
    expect(await store.delete(USER, 'google_calendar')).toBe(false);
    db.queue('delete', { affected: 1 }, { affected: 3 });
    expect(await store.delete(USER, 'google_calendar', db.manager)).toBe(true);
    expect(await store.deleteFor(USER, db.manager)).toBe(3);
    expect(await store.deleteFor(USER, db.manager)).toBe(0);
  });

  it('activeUserIds adds the cursor only after the first page', async () => {
    const db = fakeDb();
    const store = new IntegrationConnectionStore(db.dataSource);
    db.queue('find', [{ userId: 'a' }], [{ userId: 'b' }]);
    expect(await store.activeUserIds('google_calendar', null, 5)).toEqual(['a']);
    expect(await store.activeUserIds('google_calendar', 'a', 5)).toEqual(['b']);
    const wheres = db
      .callsOf('find')
      .map((c) => (c.args[0] as { where: Record<string, unknown> }).where);
    expect(wheres[0]).not.toHaveProperty('userId');
    expect(wheres[1]).toHaveProperty('userId');
  });
});

describe('CalendarSyncStore', () => {
  it('items keyed by event, record, forget and holders', async () => {
    const db = fakeDb();
    const store = new CalendarSyncStore(db.dataSource);
    db.queue('find', [{ eventId: 'e1' }], [{ userId: 'u' }, { userId: 'u' }, { userId: 'v' }]);
    expect([...(await store.itemsFor(USER, 'google_calendar')).keys()]).toEqual(['e1']);
    expect(await store.userIdsHolding('e1')).toEqual(['u', 'v']);
    await store.record(USER, 'google_calendar', 'e', 'x', 'h', NOW);
    expect(db.callsOf('upsert')[0]?.args[1]).toEqual(['userId', 'provider', 'eventId']);
    await store.forget(USER, 'google_calendar', 'e');
  });

  it('withActiveGoogleConnection short-circuits and maps', async () => {
    const db = fakeDb();
    const store = new CalendarSyncStore(db.dataSource);
    expect(await store.withActiveGoogleConnection([])).toEqual([]);
    db.queue('query', [{ user_id: 'u' }]);
    expect(await store.withActiveGoogleConnection(['u'])).toEqual(['u']);
    expect(await store.deleteFor(USER, db.manager)).toBe(0);
    db.queue('delete', { affected: 2 });
    expect(await store.deleteFor(USER, db.manager)).toBe(2);
  });
});
