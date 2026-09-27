/**
 * `EventCommentStore` — the branches a database cannot show: the hidden-author
 * clause added only when somebody is hidden, the sort direction, the
 * `orIgnore` inserts read back as "was it new?", and the erasure arithmetic.
 */

import { describe, expect, it } from 'vitest';

import { EventCommentStore } from '../../../src/modules/event/comments/event-comment.store.js';

import { fakeDb } from '../rsvp/support/fake-db.js';

const USER = '22222222-2222-4222-8222-222222222222';
const NOW = new Date('2026-09-01T12:00:00Z');

describe('EventCommentStore', () => {
  it('single reads answer undefined for a missing row', async () => {
    const db = fakeDb();
    const store = new EventCommentStore(db.dataSource);
    expect(await store.findById('c')).toBeUndefined();
    expect(await store.findForUpdate('c', db.manager)).toBeUndefined();
    expect(await store.findReport('r')).toBeUndefined();
    expect(await store.chatFor('e')).toBeUndefined();
    db.queue('findOne', { id: 'c' }, { id: 'r' }, { eventId: 'e' });
    db.queue('getOne', { id: 'locked' });
    expect(await store.findById('c', db.manager)).toEqual({ id: 'c' });
    expect(await store.findForUpdate('c', db.manager)).toEqual({ id: 'locked' });
    expect(await store.findReport('r')).toEqual({ id: 'r' });
    expect(await store.chatFor('e')).toEqual({ eventId: 'e' });
    expect(await store.transaction(async () => 'ok')).toBe('ok');
  });

  it('writes: a new comment is published', async () => {
    const db = fakeDb();
    const store = new EventCommentStore(db.dataSource);
    const row = await store.insert(
      { eventId: 'e', parentId: null, rootId: null, depth: 0, authorId: USER, body: 'Hi' },
      db.manager,
    );
    expect(row.status).toBe('published');
    await store.update('c', { body: 'Edited' }, db.manager);
    await store.delete('c', db.manager);
    expect(await store.hasReplies('c', db.manager)).toBe(false);
    db.queue('count', 2);
    expect(await store.hasReplies('c', db.manager)).toBe(true);
    await store.recountReplies('c', db.manager);
    expect(db.queryParams(0)).toEqual(['c']);
  });

  it('topLevel hides authors only when asked and sorts by the requested order', async () => {
    const db = fakeDb();
    const store = new EventCommentStore(db.dataSource);
    db.queue('getManyAndCount', [[{ id: 'a' }], 1]);
    expect(
      await store.topLevel('e', { sort: 'newest', limit: 5, offset: 0, hiddenAuthors: [] }),
    ).toEqual({ rows: [{ id: 'a' }], total: 1 });
    expect(db.callsOf('qb.andWhere')).toHaveLength(1);
    expect(db.callsOf('qb.orderBy')[0]?.args).toEqual(['comment.created_at', 'DESC']);

    await store.topLevel('e', { sort: 'oldest', limit: 5, offset: 0, hiddenAuthors: [USER] });
    expect(db.callsOf('qb.andWhere')).toHaveLength(3);
    expect(db.callsOf('qb.orderBy')[1]?.args).toEqual(['comment.created_at', 'ASC']);
  });

  it('replies hides authors only when asked', async () => {
    const db = fakeDb();
    const store = new EventCommentStore(db.dataSource);
    await store.replies('p', { limit: 5, offset: 0, hiddenAuthors: [] });
    expect(db.callsOf('qb.andWhere')).toHaveLength(0);
    await store.replies('p', { limit: 5, offset: 0, hiddenAuthors: [USER] });
    expect(db.callsOf('qb.andWhere')).toHaveLength(1);
  });

  it('like and report inserts report whether a row was new', async () => {
    const db = fakeDb();
    const store = new EventCommentStore(db.dataSource);
    expect(await store.like('c', USER, db.manager)).toBe(false);
    db.queue('execute', { raw: [{ id: 1 }] }, { raw: [{ id: 2 }] }, { raw: [] });
    expect(await store.like('c', USER, db.manager)).toBe(true);
    const report = {
      commentId: 'c',
      eventId: 'e',
      reporterId: USER,
      reason: 'spam',
      note: null,
      caseId: null,
    } as const;
    expect(await store.insertReport(report)).toBe(true);
    expect(await store.insertReport(report)).toBe(false);
    expect(db.callsOf('qb.values').at(-1)?.args[0]).toMatchObject({ status: 'open' });
    await store.unlike('c', USER, db.manager);
    await store.recordChat('e', 'conv');
    await store.forgetChat('e');
    expect(db.callsOf('qb.orIgnore')).toHaveLength(5);
  });

  it('recountLikes answers the new count, or zero', async () => {
    const db = fakeDb();
    const store = new EventCommentStore(db.dataSource);
    expect(await store.recountLikes('c', db.manager)).toBe(0);
    db.queue('query', [{ like_count: 3 }]);
    expect(await store.recountLikes('c', db.manager)).toBe(3);
  });

  it('likedAmong short-circuits and returns a set', async () => {
    const db = fakeDb();
    const store = new EventCommentStore(db.dataSource);
    expect((await store.likedAmong(USER, [])).size).toBe(0);
    expect(db.calls).toHaveLength(0);
    db.queue('find', [{ commentId: 'a' }, { commentId: 'a' }]);
    expect([...(await store.likedAmong(USER, ['a']))]).toEqual(['a']);
  });

  it('decideReports scopes to open reports and returns the count', async () => {
    const db = fakeDb();
    const store = new EventCommentStore(db.dataSource);
    const decision = { status: 'dismissed' as const, decidedBy: USER, reason: 'fine' };
    expect(await store.decideReports({ id: 'r' }, decision, db.manager)).toBe(0);
    db.queue('update', { affected: 2 });
    expect(await store.decideReports({ commentId: 'c' }, decision, db.manager)).toBe(2);
    expect(db.callsOf('update')[1]?.args[0]).toEqual({ commentId: 'c', status: 'open' });
    await store.openReports('e', 10);
    expect(db.callsOf('find')).toHaveLength(1);
  });

  it('endedWith picks the table and maps ids', async () => {
    const db = fakeDb();
    const store = new EventCommentStore(db.dataSource);
    db.queue('query', [{ event_id: 'e1' }], [{ event_id: 'e2' }]);
    expect(await store.endedWith('event_chats', NOW, 5)).toEqual(['e1']);
    expect(await store.endedWith('event_comments', NOW, 5)).toEqual(['e2']);
    expect(db.querySql(0)).toContain('FROM event_chats t');
    expect(db.querySql(1)).toContain('FROM event_comments t');
  });

  it('data-rights reads and deletes', async () => {
    const db = fakeDb();
    const store = new EventCommentStore(db.dataSource);
    expect(await store.deleteAllFor('e')).toBe(0);
    db.queue('delete', { affected: 4 });
    expect(await store.deleteAllFor('e')).toBe(4);
    await store.authoredBy(USER);
    await store.reportsBy(USER);
    db.queue('find', [{ commentId: 'x' }, { commentId: 'y' }]);
    expect(await store.deleteLikesBy(USER, db.manager)).toEqual(['x', 'y']);
    expect(await store.deleteReportsBy(USER, db.manager)).toBe(0);
    db.queue('delete', { affected: 1 });
    expect(await store.deleteReportsBy(USER, db.manager)).toBe(1);
  });

  it('anonymiseAuthor counts rows and de-duplicates non-null parents', async () => {
    const db = fakeDb();
    const store = new EventCommentStore(db.dataSource);
    db.queue('find', [
      { id: 'a', parentId: 'p1' },
      { id: 'b', parentId: 'p1' },
      { id: 'c', parentId: null },
    ]);
    expect(await store.anonymiseAuthor(USER, db.manager)).toEqual({
      changed: 3,
      parents: ['p1'],
    });
    expect(db.queryParams(0)).toEqual([USER]);
  });

  it('forgetDecider sums both updates', async () => {
    const db = fakeDb();
    const store = new EventCommentStore(db.dataSource);
    expect(await store.forgetDecider(USER, db.manager)).toBe(0);
    db.queue('update', { affected: 2 }, { affected: 1 });
    expect(await store.forgetDecider(USER, db.manager)).toBe(3);
  });
});
