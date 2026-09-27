/**
 * `DiscussionStore` — the branches around its SQL and the row → answer mapping.
 *
 * The statements run against PostgreSQL in the integration suite; this file
 * pins what a canned row shows: a `findOne` miss is `undefined`, an empty id
 * list never reaches the database, an `INSERT … ON CONFLICT DO NOTHING` that
 * returned no row reads as "not new", each board sort orders by its columns,
 * and the erasure counts add up.
 */

import { describe, expect, it } from 'vitest';
import { FindOperator } from 'typeorm';

import { DiscussionStore } from '../../../src/modules/group/discussions/discussion.store.js';
import { GROUP, MEMBER, ORGANIZER } from './support/group-fakes.js';
import { recordingManager, type RecordingOptions } from '../business/support/recording-manager.js';

function store(options: RecordingOptions = {}) {
  const harness = recordingManager(options);
  return { ...harness, store: new DiscussionStore(harness.dataSource) };
}

const POST = 'eeeeeeee-0000-4000-8000-000000000001';
const REPLY = 'eeeeeeee-0000-4000-8000-000000000002';

describe('discussions', () => {
  it('answers undefined for a miss and the row for a hit', async () => {
    const miss = store();
    expect(await miss.store.findDiscussion(POST)).toBeUndefined();
    expect(await miss.store.lockDiscussion(POST, miss.manager)).toBeUndefined();

    const row = { id: POST };
    const hit = store({ answers: { findOne: row, getOne: row } });
    expect(await hit.store.findDiscussion(POST, hit.manager)).toBe(row);
    expect(await hit.store.lockDiscussion(POST, hit.manager)).toBe(row);
    expect(hit.callsOf('setLock')[0]?.args).toEqual(['pessimistic_write']);
  });

  it('runs a transaction on the data source', async () => {
    const h = store();
    expect(await h.store.transaction(async (manager) => manager === h.manager)).toBe(true);
  });

  it('inserts a published post with activity now, and updates and deletes by id', async () => {
    const h = store();
    const saved = await h.store.insertDiscussion(
      { groupId: GROUP, authorId: MEMBER, title: 'T', body: 'B' },
      h.manager,
    );
    expect(saved).toMatchObject({ groupId: GROUP, status: 'published' });
    expect(saved.lastActivityAt).toBeInstanceOf(Date);

    await h.store.updateDiscussion(POST, { title: 'X' }, h.manager);
    await h.store.deleteDiscussion(POST, h.manager);
    expect(h.callsOf('update')[0]?.args).toEqual([{ id: POST }, { title: 'X' }]);
    expect(h.callsOf('delete')[0]?.args).toEqual([{ id: POST }]);
  });

  it.each([
    ['activity', [['discussion.last_activity_at', 'DESC']], []],
    ['newest', [['discussion.created_at', 'DESC']], []],
    ['top', [['discussion.like_count', 'DESC']], [['discussion.last_activity_at', 'DESC']]],
    [
      'most_replies',
      [['discussion.reply_count', 'DESC']],
      [['discussion.last_activity_at', 'DESC']],
    ],
  ] as const)('orders the %s board by its columns, then by id', async (sort, first, then) => {
    const h = store({ answers: { getManyAndCount: [[{ id: POST }], 1] } });
    const page = await h.store.board(GROUP, { sort, limit: 10, offset: 0, hiddenAuthors: [] });

    expect(page).toEqual({ rows: [{ id: POST }], total: 1 });
    expect(h.callsOf('orderBy').map((call) => call.args)).toEqual(first);
    expect(h.callsOf('addOrderBy').map((call) => call.args)).toEqual([
      ...then,
      ['discussion.id', 'ASC'],
    ]);
    expect(h.callsOf('andWhere')).toHaveLength(0);
  });

  it('hides blocked authors from the board only when there are some', async () => {
    const h = store();
    await h.store.board(GROUP, { sort: 'newest', limit: 1, offset: 0, hiddenAuthors: [ORGANIZER] });
    expect(h.callsOf('andWhere')[0]?.args[1]).toEqual({ hidden: [ORGANIZER] });
  });

  it('recounts a post with one statement bound to it', async () => {
    const h = store();
    await h.store.recountDiscussion(POST, h.manager);
    expect(h.callsOf('query')[0]?.args[1]).toEqual([POST]);
  });
});

describe('replies', () => {
  it('reads, writes and deletes replies', async () => {
    const miss = store();
    expect(await miss.store.findReply(REPLY)).toBeUndefined();

    const row = { id: REPLY };
    const h = store({ answers: { findOne: row } });
    expect(await h.store.findReply(REPLY, h.manager)).toBe(row);
    expect(
      await h.store.insertReply(
        { discussionId: POST, groupId: GROUP, parentReplyId: null, authorId: MEMBER, body: 'b' },
        h.manager,
      ),
    ).toMatchObject({ status: 'published', body: 'b' });
    await h.store.updateReply(REPLY, { body: 'c' }, h.manager);
    await h.store.deleteReply(REPLY, h.manager);
    expect(h.callsOf('update')[0]?.args).toEqual([{ id: REPLY }, { body: 'c' }]);
  });

  it('answers whether children or replies exist from a count', async () => {
    const some = store({ answers: { count: 2 } });
    expect(await some.store.hasChildReplies(REPLY, some.manager)).toBe(true);
    expect(await some.store.hasReplies(POST, some.manager)).toBe(true);

    const none = store();
    expect(await none.store.hasChildReplies(REPLY, none.manager)).toBe(false);
    expect(await none.store.hasReplies(POST, none.manager)).toBe(false);
  });

  it('pages replies oldest first, hiding blocked authors only when asked', async () => {
    const h = store({ answers: { getManyAndCount: [[{ id: REPLY }], 1] } });
    expect(await h.store.replies(POST, { limit: 5, offset: 0, hiddenAuthors: [] })).toEqual({
      rows: [{ id: REPLY }],
      total: 1,
    });
    expect(h.callsOf('andWhere')).toHaveLength(0);

    await h.store.replies(POST, { limit: 5, offset: 0, hiddenAuthors: [ORGANIZER] });
    expect(h.callsOf('andWhere')).toHaveLength(1);
  });
});

describe('likes and follows', () => {
  it('reads a like as new only when the insert returned a row', async () => {
    const fresh = store({ answers: { execute: { raw: [{ id: 1 }] } } });
    expect(await fresh.store.likeDiscussion(POST, MEMBER, fresh.manager)).toBe(true);
    expect(await fresh.store.likeReply(REPLY, MEMBER, fresh.manager)).toBe(true);
    expect(fresh.callsOf('orIgnore')).toHaveLength(2);

    const repeat = store({ answers: { execute: { raw: [] } } });
    expect(await repeat.store.likeDiscussion(POST, MEMBER, repeat.manager)).toBe(false);
    expect(await repeat.store.likeReply(REPLY, MEMBER, repeat.manager)).toBe(false);
  });

  it('unlikes by the pair', async () => {
    const h = store();
    await h.store.unlikeDiscussion(POST, MEMBER, h.manager);
    await h.store.unlikeReply(REPLY, MEMBER, h.manager);
    expect(h.callsOf('delete').map((call) => call.args[0])).toEqual([
      { discussionId: POST, userId: MEMBER },
      { replyId: REPLY, userId: MEMBER },
    ]);
  });

  it('reads the recounted like total, and zero when no row was updated', async () => {
    const h = store({ query: [[{ like_count: 4 }], [], [{ like_count: 2 }], []] });
    expect(await h.store.recountDiscussionLikes(POST, h.manager)).toBe(4);
    expect(await h.store.recountDiscussionLikes(POST, h.manager)).toBe(0);
    expect(await h.store.recountReplyLikes(REPLY, h.manager)).toBe(2);
    expect(await h.store.recountReplyLikes(REPLY, h.manager)).toBe(0);
  });

  it('answers liked and followed sets, skipping the database for no ids', async () => {
    const empty = store();
    expect((await empty.store.likedDiscussions(MEMBER, [])).size).toBe(0);
    expect((await empty.store.likedReplies(MEMBER, [])).size).toBe(0);
    expect((await empty.store.followedAmong(MEMBER, [])).size).toBe(0);
    expect(empty.calls).toEqual([]);

    const h = store({
      answers: {
        'GroupDiscussionLikeRow.find': [{ discussionId: POST }],
        'GroupDiscussionReplyLikeRow.find': [{ replyId: REPLY }],
        'GroupDiscussionFollowRow.find': [{ discussionId: POST, userId: MEMBER }],
      },
    });
    expect([...(await h.store.likedDiscussions(MEMBER, [POST]))]).toEqual([POST]);
    expect([...(await h.store.likedReplies(MEMBER, [REPLY]))]).toEqual([REPLY]);
    expect([...(await h.store.followedAmong(MEMBER, [POST]))]).toEqual([POST]);
    expect(await h.store.followerIds(POST)).toEqual([MEMBER]);
  });

  it('follows idempotently and unfollows by the pair', async () => {
    const h = store();
    await h.store.follow(POST, MEMBER);
    await h.store.follow(POST, MEMBER, h.manager);
    await h.store.unfollow(POST, MEMBER);
    expect(h.callsOf('orIgnore')).toHaveLength(2);
    expect(h.callsOf('delete')[0]?.args[0]).toEqual({ discussionId: POST, userId: MEMBER });
  });
});

describe('reports', () => {
  it('files a report open, and reads a duplicate as not filed', async () => {
    const report = {
      groupId: GROUP,
      discussionId: POST,
      replyId: null,
      reporterId: MEMBER,
      reason: 'spam',
      note: null,
      caseId: null,
    } as const;
    const filed = store({ answers: { execute: { raw: [{ id: 1 }] } } });
    expect(await filed.store.insertReport(report)).toBe(true);
    expect(filed.callsOf('values')[0]?.args[0]).toMatchObject({ status: 'open' });

    const duplicate = store({ answers: { execute: { raw: [] } } });
    expect(await duplicate.store.insertReport(report)).toBe(false);
  });

  it('lists open reports and finds one', async () => {
    const miss = store();
    expect(await miss.store.findReport('r')).toBeUndefined();
    expect(await miss.store.openReports(GROUP, 5)).toEqual([]);
    expect(miss.callsOf('find')[0]?.args[0]).toMatchObject({
      where: { groupId: GROUP, status: 'open' },
      take: 5,
    });

    const hit = store({ answers: { findOne: { id: 'r' } } });
    expect(await hit.store.findReport('r')).toEqual({ id: 'r' });
  });

  it('decides one report by id, or every open one on a post or a reply', async () => {
    const h = store({ answers: { update: { affected: 3 } } });
    const decision = { status: 'resolved', decidedBy: ORGANIZER, reason: 'r' } as const;

    expect(await h.store.decideReports({ id: 'r' }, decision, h.manager)).toBe(3);
    expect(h.callsOf('update')[0]?.args[0]).toEqual({ id: 'r', status: 'open' });

    await h.store.decideReports({ discussionId: POST, replyId: null }, decision, h.manager);
    const onPost = h.callsOf('update')[1]?.args[0] as { replyId: unknown };
    expect(onPost.replyId).toBeInstanceOf(FindOperator);

    await h.store.decideReports({ discussionId: POST, replyId: REPLY }, decision, h.manager);
    expect(h.callsOf('update')[2]?.args[0]).toEqual({
      discussionId: POST,
      replyId: REPLY,
      status: 'open',
    });

    const none = store({ answers: { update: {} } });
    expect(await none.store.decideReports({ id: 'r' }, decision, none.manager)).toBe(0);
  });
});

describe('statistics and data rights', () => {
  it('reads published counts, and zeros when nothing came back', async () => {
    const h = store({ query: [[{ discussions: 2, replies: 5 }], []] });
    expect(await h.store.countsFor(GROUP)).toEqual({ discussions: 2, replies: 5 });
    expect(await h.store.countsFor(GROUP)).toEqual({ discussions: 0, replies: 0 });
  });

  it('reads what one person wrote, followed and reported', async () => {
    const h = store();
    expect(await h.store.authoredDiscussions(MEMBER)).toEqual([]);
    expect(await h.store.authoredReplies(MEMBER)).toEqual([]);
    expect(await h.store.followsBy(MEMBER)).toEqual([]);
    expect(await h.store.reportsBy(MEMBER)).toEqual([]);
    expect(h.callsOf('find').map((call) => call.entity)).toEqual([
      'GroupDiscussionRow',
      'GroupDiscussionReplyRow',
      'GroupDiscussionFollowRow',
      'GroupDiscussionReportRow',
    ]);
  });

  it('erases an author and names each touched discussion once', async () => {
    const h = store({
      answers: {
        'GroupDiscussionReplyRow.find': [{ discussionId: POST }, { discussionId: 'other' }],
        'GroupDiscussionRow.find': [{ id: POST }],
      },
    });
    expect(await h.store.eraseAuthor(MEMBER, h.manager)).toEqual({
      discussions: 1,
      replies: 2,
      touched: [POST, 'other'],
    });
    expect(h.sql).toHaveLength(2);
  });

  it('erases engagement and sums what it removed', async () => {
    const h = store({
      answers: {
        'GroupDiscussionLikeRow.find': [{ discussionId: POST }],
        'GroupDiscussionReplyLikeRow.find': [{ replyId: REPLY }, { replyId: 'r2' }],
        'GroupDiscussionFollowRow.delete': { affected: 4 },
        'GroupDiscussionReportRow.delete': {},
      },
    });
    expect(await h.store.eraseEngagement(MEMBER, h.manager)).toEqual({
      likes: 3,
      follows: 4,
      reports: 0,
      likedDiscussions: [POST],
      likedReplies: [REPLY, 'r2'],
    });
  });

  it('forgets a moderator across four columns and sums the rows it changed', async () => {
    const h = store({
      answers: {
        'GroupDiscussionReportRow.update': { affected: 2 },
        'GroupDiscussionReplyRow.update': {},
        update: { affected: 1 },
      },
    });
    expect(await h.store.forgetModerator(ORGANIZER, h.manager)).toBe(4);
    expect(h.callsOf('update')).toHaveLength(4);
  });
});
