/**
 * `ReviewStore` — the branches around its SQL and the row → domain mapping.
 *
 * The statements run against a real PostgreSQL in the integration suite; this
 * file pins what canned rows can show: empty batches never reach the database,
 * a vote moves the counter only when a row was inserted or deleted, every list
 * filter narrows only when given, each sort ends on `id`, and erasure reports
 * what it removed and which aggregates need rebuilding.
 */

import { describe, expect, it } from 'vitest';

import {
  ReviewNotFoundError,
  ReviewStore,
} from '../../../src/modules/content/reviews/review.store.js';
import { recordingManager, type RecordingOptions } from '../business/support/recording-manager.js';

const REVIEW = 'aaaaaaaa-1111-4111-8111-111111111111';
const USER = 'bbbbbbbb-1111-4111-8111-111111111111';
const ENTITY = 'cccccccc-1111-4111-8111-111111111111';

function store(options: RecordingOptions = {}) {
  const harness = recordingManager(options);
  return { ...harness, store: new ReviewStore(harness.dataSource) };
}

const baseFilter = {
  entityType: 'business' as const,
  entityId: ENTITY,
  sort: 'default' as const,
  limit: 10,
  offset: 0,
};

describe('reading reviews', () => {
  it('answers the row, or null, or a named error on require', async () => {
    const row = { id: REVIEW };
    const hit = store({ answers: { findOne: row } });
    expect(await hit.store.findById(REVIEW)).toBe(row);
    expect(await hit.store.require(REVIEW, hit.manager)).toBe(row);
    expect(await hit.store.findByAuthor('business', ENTITY, USER)).toBe(row);
    expect(hit.callsOf('findOne')[2]?.args[0]).toEqual({
      where: { entityType: 'business', entityId: ENTITY, userId: USER },
    });

    const miss = store();
    await expect(miss.store.require(REVIEW)).rejects.toBeInstanceOf(ReviewNotFoundError);
    await expect(miss.store.require(REVIEW)).rejects.toThrow(`No review ${REVIEW}`);
  });

  it('lists an author newest first', async () => {
    const h = store({ answers: { find: [{ id: REVIEW }] } });
    expect(await h.store.listByAuthor(USER)).toEqual([{ id: REVIEW }]);
    expect(h.callsOf('find')[0]?.args[0]).toEqual({
      where: { userId: USER },
      order: { createdAt: 'DESC' },
    });
  });

  it('pages the list and counts it through the same builder with no filters', async () => {
    const h = store({ answers: { getMany: [{ id: REVIEW }], getCount: 7 } });
    expect(await h.store.list(baseFilter)).toEqual([{ id: REVIEW }]);
    expect(await h.store.count(baseFilter)).toBe(7);
    // Only the base status condition, no narrowing.
    expect(h.callsOf('andWhere').map((c) => c.args[0])).toEqual([
      `r.status = 'published'`,
      `r.status = 'published'`,
    ]);
    // Default sort: helpful count then recency then id.
    expect(h.callsOf('orderBy')[0]?.args).toEqual(['r.helpful_count', 'DESC']);
    expect(h.callsOf('addOrderBy').map((c) => c.args[0])).toContain('r.id');
    expect(h.callsOf('skip')[0]?.args).toEqual([0]);
    expect(h.callsOf('take')[0]?.args).toEqual([10]);
  });

  it('narrows by every filter, each way', async () => {
    const yes = store();
    await yes.store.list({
      ...baseFilter,
      sort: 'recency',
      minRating: 2,
      maxRating: 4,
      hasText: true,
      hasMedia: true,
      recommended: false,
      feedbackKey: 'friendly',
    });
    const conditions = yes.callsOf('andWhere').map((c) => c.args[0]);
    expect(conditions).toEqual([
      `r.status = 'published'`,
      'r.rating >= :minRating',
      'r.rating <= :maxRating',
      'r.text IS NOT NULL',
      'cardinality(r.media_ids) > 0',
      'r.recommended = :recommended',
      expect.stringContaining('EXISTS'),
    ]);
    expect(yes.callsOf('orderBy')[0]?.args).toEqual(['r.created_at', 'DESC']);

    const no = store();
    await no.store.count({ ...baseFilter, sort: 'highest', hasText: false, hasMedia: false });
    expect(no.callsOf('andWhere').map((c) => c.args[0])).toEqual([
      `r.status = 'published'`,
      'r.text IS NULL',
      'cardinality(r.media_ids) = 0',
    ]);
    expect(no.callsOf('orderBy')[0]?.args).toEqual(['r.rating', 'DESC']);

    const lowest = store();
    await lowest.store.count({ ...baseFilter, sort: 'lowest' });
    expect(lowest.callsOf('orderBy')[0]?.args).toEqual(['r.rating', 'ASC']);
  });

  it('reads the moderation queue with and without an entity-type narrowing', async () => {
    const h = store();
    await h.store.listByStatus('pending', 5, 10);
    await h.store.listByStatus('pending', 5, 10, 'group');
    const [all, groups] = h.callsOf('find').map((c) => c.args[0]);
    expect(all).toEqual({
      where: { status: 'pending' },
      order: { createdAt: 'ASC' },
      skip: 10,
      take: 5,
    });
    expect(groups).toMatchObject({ where: { status: 'pending', entityType: 'group' } });
  });
});

describe('writing reviews', () => {
  it('creates with a copied media list', async () => {
    const h = store();
    const mediaIds = ['m1'];
    const row = await h.store.create(
      {
        entityType: 'business',
        entityId: ENTITY,
        userId: USER,
        rating: 5,
        text: 'Great',
        mediaIds,
        status: 'published',
      },
      h.manager,
    );
    expect(row).toEqual({
      entityType: 'business',
      entityId: ENTITY,
      userId: USER,
      rating: 5,
      text: 'Great',
      mediaIds: ['m1'],
      status: 'published',
    });
    expect(row.mediaIds).not.toBe(mediaIds);
  });

  it('updates with or without a media list, then re-reads', async () => {
    const h = store({ answers: { findOne: { id: REVIEW } } });
    await h.store.update(REVIEW, { rating: 3 }, h.manager);
    await h.store.update(REVIEW, { mediaIds: ['m'] }, h.manager);
    const [first, second] = h.callsOf('update').map((c) => c.args[1] as Record<string, unknown>);
    expect(first).not.toHaveProperty('mediaIds');
    expect(first?.rating).toBe(3);
    expect(first?.updatedAt).toBeInstanceOf(Date);
    expect(second?.mediaIds).toEqual(['m']);
  });

  it('deletes by id', async () => {
    const h = store();
    await h.store.delete(REVIEW, h.manager);
    expect(h.callsOf('delete')[0]?.args[0]).toEqual({ id: REVIEW });
  });
});

describe('replies', () => {
  it('never reaches the database for an empty batch', async () => {
    const h = store();
    expect(await h.store.listReplies([])).toEqual([]);
    expect(await h.store.listFeedback([])).toEqual([]);
    expect(await h.store.aggregates('business', [])).toEqual([]);
    expect((await h.store.votedAmong([], USER)).size).toBe(0);
    expect(h.calls).toEqual([]);
  });

  it('reads, counts, writes and deletes replies', async () => {
    const reply = { id: 'r1', body: 'hi' };
    const h = store({ answers: { find: [reply], findOne: reply, countBy: 2 } });
    expect(await h.store.listReplies([REVIEW])).toEqual([reply]);
    expect(await h.store.replyById('r1')).toBe(reply);
    expect(await h.store.countRepliesBy(REVIEW, USER)).toBe(2);
    expect(
      await h.store.createReply(
        { reviewId: REVIEW, authorId: USER, visibility: 'public', body: 'hi' },
        h.manager,
      ),
    ).toEqual({ reviewId: REVIEW, authorId: USER, visibility: 'public', body: 'hi' });
    expect(await h.store.updateReply('r1', 'edited', h.manager)).toBe(reply);
    const patch = h.callsOf('update')[0]?.args[1] as Record<string, unknown>;
    expect(patch.body).toBe('edited');
    expect(patch.editedAt).toBe(patch.updatedAt);
    await h.store.deleteReply('r1', h.manager);
    expect(h.callsOf('delete')[0]?.args[0]).toEqual({ id: 'r1' });
  });
});

describe('votes', () => {
  it('answers whether a viewer voted, and which of a page', async () => {
    const h = store({ answers: { existsBy: true, find: [{ reviewId: 'a' }, { reviewId: 'b' }] } });
    expect(await h.store.hasVoted(REVIEW, USER)).toBe(true);
    expect([...(await h.store.votedAmong(['a', 'b', 'c'], USER))]).toEqual(['a', 'b']);
  });

  it('moves the counter only when the insert returned a row', async () => {
    const inserted = store({
      query: [[{ user_id: USER }], []],
      answers: { findOne: { helpfulCount: 4 } },
    });
    expect(await inserted.store.addVote(REVIEW, USER, inserted.manager)).toBe(4);
    expect(inserted.sql).toHaveLength(2);

    const duplicate = store({ query: [[]] });
    expect(await duplicate.store.addVote(REVIEW, USER, duplicate.manager)).toBe(0);
    expect(duplicate.sql).toHaveLength(1);

    const odd = store({ query: [{ rowCount: 1 }] });
    await odd.store.addVote(REVIEW, USER, odd.manager);
    expect(odd.sql).toHaveLength(1);
  });

  it('decrements only when a vote row was deleted', async () => {
    const removed = store({ answers: { delete: { affected: 1 }, findOne: { helpfulCount: 1 } } });
    expect(await removed.store.removeVote(REVIEW, USER, removed.manager)).toBe(1);
    expect(removed.sql).toHaveLength(1);

    const none = store({ answers: { delete: {} } });
    expect(await none.store.removeVote(REVIEW, USER, none.manager)).toBe(0);
    expect(none.sql).toHaveLength(0);
  });
});

describe('feedback, reports and aggregates', () => {
  it('replaces tags wholesale and skips the insert for an empty set', async () => {
    const h = store();
    await h.store.setFeedback(REVIEW, [], h.manager);
    expect(h.sql).toHaveLength(0);
    await h.store.setFeedback(
      REVIEW,
      [
        { kind: 'liked', key: 'food' },
        { kind: 'went_wrong', key: 'wait' },
      ],
      h.manager,
    );
    expect(h.callsOf('query')[0]?.args[1]).toEqual([
      REVIEW,
      ['liked', 'went_wrong'],
      ['food', 'wait'],
    ]);
    expect(h.callsOf('delete')).toHaveLength(2);
  });

  it('reads feedback and the tally', async () => {
    const tally = [{ kind: 'liked', key: 'food', count: 3 }];
    const h = store({ answers: { find: [{ reviewId: REVIEW }], getRawMany: tally } });
    expect(await h.store.listFeedback([REVIEW])).toEqual([{ reviewId: REVIEW }]);
    expect(await h.store.feedbackTally('business', ENTITY)).toBe(tally);
  });

  it('upserts a report through the given manager or the default one', async () => {
    const h = store({ answers: { countBy: 3 } });
    const input = {
      reviewId: REVIEW,
      replyId: null,
      reporterId: USER,
      reason: 'spam',
      detail: null,
    };
    await h.store.upsertReport(input);
    await h.store.upsertReport(input, h.manager);
    expect(h.callsOf('query').map((c) => c.args[1])).toEqual([
      [REVIEW, null, USER, 'spam', null],
      [REVIEW, null, USER, 'spam', null],
    ]);
    expect(await h.store.reportCount(REVIEW)).toBe(3);
  });

  it('reads aggregates and rebuilds one with an empty histogram of the scale', async () => {
    const h = store({ answers: { findOne: { reviewCount: 1 }, find: [{ entityId: ENTITY }] } });
    expect(await h.store.aggregate('business', ENTITY)).toEqual({ reviewCount: 1 });
    expect(await h.store.aggregates('business', [ENTITY])).toEqual([{ entityId: ENTITY }]);
    await h.store.recomputeAggregate('business', ENTITY, 5, h.manager);
    expect(h.callsOf('query')[0]?.args[1]).toEqual(['business', ENTITY, 5, [0, 0, 0, 0, 0]]);
  });
});

describe('erasure', () => {
  it('removes nothing and touches nothing for an account with no rows', async () => {
    const h = store();
    const result = await h.store.eraseFor(USER, h.manager);
    expect(result).toEqual({
      removed: { reviews: 0, review_replies: 0, review_votes: 0, review_reports: 0 },
      touched: [],
    });
    expect(h.callsOf('delete')).toHaveLength(0);
  });

  it('corrects counters, deletes each table and de-duplicates the touched entities', async () => {
    const h = store({
      answers: {
        'ReviewRow.find': [
          { id: 'r1', entityType: 'business', entityId: ENTITY },
          { id: 'r2', entityType: 'business', entityId: ENTITY },
          { id: 'r3', entityType: 'product', entityId: 'p' },
        ],
        'ReviewReplyRow.find': [{ id: 'reply' }],
        'ReviewVoteRow.find': [{ reviewId: 'x' }, { reviewId: 'y' }],
        'ReviewReportRow.find': [{ id: 'rep' }],
      },
    });
    const result = await h.store.eraseFor(USER, h.manager);
    expect(result.removed).toEqual({
      reviews: 3,
      review_replies: 1,
      review_votes: 2,
      review_reports: 1,
    });
    expect(result.touched).toEqual([
      { entityType: 'business', entityId: ENTITY },
      { entityType: 'product', entityId: 'p' },
    ]);
    expect(h.callsOf('query').map((c) => c.args[1])).toEqual([['x'], ['y']]);
    expect(h.callsOf('delete').map((c) => c.entity)).toEqual([
      'ReviewVoteRow',
      'ReviewReplyRow',
      'ReviewReportRow',
      'ReviewRow',
    ]);
  });
});

describe('recommendations and recognition', () => {
  it('writes nothing for a missing review', async () => {
    const h = store();
    expect(
      await h.store.setDetectedRecommendation(
        REVIEW,
        { recommended: false, kind: null, score: null },
        h.manager,
      ),
    ).toBe(false);
    expect(h.sql).toHaveLength(0);
  });

  it('answers true only when the row moved and the value changed', async () => {
    const changed = store({
      answers: { findOne: { recommended: true } },
      query: [[{ id: REVIEW }]],
    });
    expect(
      await changed.store.setDetectedRecommendation(
        REVIEW,
        { recommended: false, kind: 'spam', score: 0.9 },
        changed.manager,
      ),
    ).toBe(true);
    expect(changed.callsOf('query')[0]?.args[1]).toEqual([REVIEW, false, 'spam', 0.9]);

    const same = store({ answers: { findOne: { recommended: false } }, query: [[{ id: REVIEW }]] });
    expect(
      await same.store.setDetectedRecommendation(
        REVIEW,
        { recommended: false, kind: null, score: null },
        same.manager,
      ),
    ).toBe(false);

    const decided = store({ answers: { findOne: { recommended: true } }, query: [[]] });
    expect(
      await decided.store.setDetectedRecommendation(
        REVIEW,
        { recommended: false, kind: null, score: null },
        decided.manager,
      ),
    ).toBe(false);
  });

  it('records a moderator decision with the actor', async () => {
    const h = store({ answers: { findOne: { id: REVIEW } } });
    expect(await h.store.setModeratedRecommendation(REVIEW, true, USER, h.manager)).toEqual({
      id: REVIEW,
    });
    expect(h.callsOf('update')[0]?.args[1]).toMatchObject({
      recommended: true,
      recommendationDecidedBy: USER,
    });
  });

  it('maps reviewer ids and stats', async () => {
    const h = store({
      query: [
        [{ id: 'u1' }, { id: 'u2' }],
        [
          {
            reviews: 4,
            with_photos: 2,
            helpful_votes: 9,
            not_recommended: 1,
            first_to_review: 3,
          },
        ],
      ],
    });
    expect(await h.store.reviewerIdsSince(new Date(0), ['elite'])).toEqual(['u1', 'u2']);
    expect(await h.store.reviewerStats(USER, new Date(0))).toEqual({
      recent: { reviews: 4, withPhotos: 2, helpfulVotes: 9, notRecommended: 1 },
      firstToReviewEver: 3,
    });
  });

  it('maps review-of-the-day candidates and saves the pick', async () => {
    const created = new Date('2026-01-01T00:00:00Z');
    const pick = { pickedFor: '2026-01-02' };
    const h = store({
      query: [
        [
          {
            id: REVIEW,
            rating: 5,
            text_length: 200,
            helpful_count: 3,
            has_media: true,
            created_at: created,
          },
        ],
      ],
      answers: { findOne: pick },
    });
    expect(
      await h.store.reviewOfTheDayCandidates(
        { since: created, minLength: 100, minRating: 4, minHelpfulVotes: 1, requireMedia: true },
        20,
      ),
    ).toEqual([
      {
        reviewId: REVIEW,
        rating: 5,
        textLength: 200,
        helpfulVotes: 3,
        hasMedia: true,
        createdAt: created,
      },
    ]);
    expect(h.callsOf('query')[0]?.args[1]).toEqual([created, 100, 4, 1, true, 20]);
    expect(await h.store.saveReviewOfTheDay('2026-01-02', REVIEW, null)).toBe(pick);
    expect(h.callsOf('query')[1]?.args[1]).toEqual(['2026-01-02', REVIEW, null]);
  });
});
