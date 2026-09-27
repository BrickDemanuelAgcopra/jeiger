/**
 * `QaStore` — the mapper, the two answer windows and the conditional removal.
 *
 * The SQL runs against PostgreSQL in the Q&A integration suite; this file pins
 * the branches around it: a per-question window is a different statement from
 * "every answer", tombstones are filtered only for a public read, a removal
 * that matched nothing answers `null`, and a vote moves the counter only when
 * a row was inserted or deleted.
 */

import { describe, expect, it } from 'vitest';

import { QaStore, tableOf } from '../../../src/modules/content/qa/qa.store.js';
import { recordingManager, type RecordingOptions } from '../business/support/recording-manager.js';

const QUESTION = 'aaaaaaaa-3333-4333-8333-333333333333';
const ANSWER = 'bbbbbbbb-3333-4333-8333-333333333333';
const USER = 'cccccccc-3333-4333-8333-333333333333';
const BUSINESS = 'dddddddd-3333-4333-8333-333333333333';

function store(options: RecordingOptions = {}) {
  const harness = recordingManager(options);
  return { ...harness, store: new QaStore(harness.dataSource) };
}

const created = new Date('2026-02-01T00:00:00Z');
const answerRecord = {
  id: ANSWER,
  question_id: QUESTION,
  business_id: BUSINESS,
  author_id: USER,
  body: 'Yes',
  status: 'published',
  helpful_count: '3',
  edited_at: null,
  removed_by: null,
  removal_reason: null,
  created_at: created,
  updated_at: created,
};

describe('tableOf', () => {
  it('maps each post kind to its table', () => {
    expect(tableOf('question')).toBe('business_questions');
    expect(tableOf('answer')).toBe('business_answers');
  });
});

describe('questions', () => {
  it('filters tombstones only for a public read', async () => {
    const h = store({ answers: { getMany: [{ id: QUESTION }], getCount: 1 } });
    expect(
      await h.store.listQuestions({
        businessId: BUSINESS,
        limit: 5,
        offset: 0,
        includeTombstones: false,
      }),
    ).toEqual([{ id: QUESTION }]);
    expect(h.callsOf('andWhere')[0]?.args[1]).toEqual({ status: 'published' });

    const moderator = store({ answers: { getCount: 4 } });
    expect(
      await moderator.store.countQuestions({
        businessId: BUSINESS,
        limit: 5,
        offset: 0,
        includeTombstones: true,
      }),
    ).toBe(4);
    expect(moderator.callsOf('andWhere')).toHaveLength(0);
  });

  it('finds and inserts a question as published', async () => {
    const h = store({ answers: { findOne: { id: QUESTION } } });
    expect(await h.store.findQuestion(QUESTION)).toEqual({ id: QUESTION });
    expect(
      await h.store.insertQuestion({ businessId: BUSINESS, authorId: USER, body: 'Q?' }, h.manager),
    ).toEqual({ businessId: BUSINESS, authorId: USER, body: 'Q?', status: 'published' });
  });
});

describe('answers', () => {
  it('never reaches the database for no questions', async () => {
    const h = store();
    expect(
      await h.store.listAnswers([], {
        sort: 'helpful',
        perQuestion: null,
        includeTombstones: true,
      }),
    ).toEqual([]);
    expect((await h.store.votedAmong(USER, [])).size).toBe(0);
    expect((await h.store.followedAmong(USER, [])).size).toBe(0);
    expect(h.calls).toHaveLength(0);
  });

  it('maps every column, turning the count into a number', async () => {
    const h = store({ query: [[answerRecord]] });
    const [row] = await h.store.listAnswers([QUESTION], {
      sort: 'helpful',
      perQuestion: null,
      includeTombstones: true,
    });
    expect(row).toMatchObject({
      id: ANSWER,
      questionId: QUESTION,
      businessId: BUSINESS,
      authorId: USER,
      body: 'Yes',
      status: 'published',
      helpfulCount: 3,
      editedAt: null,
      removedBy: null,
      removalReason: null,
      createdAt: created,
      updatedAt: created,
    });
    const [sql, values] = h.callsOf('query')[0]?.args ?? [];
    expect(values).toEqual([[QUESTION]]);
    expect(sql).toContain('helpful_count DESC');
    expect(sql).not.toContain(`status = 'published'`);
    expect(sql).not.toContain('row_number');
  });

  it('windows per question and hides tombstones for a public page', async () => {
    const h = store({ query: [[]] });
    await h.store.listAnswers([QUESTION], {
      sort: 'newest',
      perQuestion: 2,
      includeTombstones: false,
    });
    const [sql, values] = h.callsOf('query')[0]?.args ?? [];
    expect(values).toEqual([[QUESTION], 2]);
    expect(sql).toContain('row_number');
    expect(sql).toContain(`status = 'published'`);
    expect(sql).toContain('created_at DESC, id ASC');
    expect(sql).not.toContain('helpful_count DESC');
  });

  it('finds, inserts and reads a business’s answers', async () => {
    const h = store({ answers: { findOne: { id: ANSWER }, getMany: [] } });
    expect(await h.store.findAnswer(ANSWER)).toEqual({ id: ANSWER });
    expect(
      await h.store.insertAnswer(
        { questionId: QUESTION, businessId: BUSINESS, authorId: USER, body: 'A' },
        h.manager,
      ),
    ).toMatchObject({ status: 'published' });
    expect(await h.store.listAnswersForBusiness(BUSINESS, 3)).toEqual([]);
    expect(h.callsOf('take')[0]?.args).toEqual([3]);
  });

  it('recomputes, rewords, deletes and tombstones through the right table', async () => {
    const h = store();
    await h.store.recomputeAnswerCount(QUESTION, h.manager);
    await h.store.updateBody('answer', ANSWER, 'new', h.manager);
    await h.store.deleteQuestion(QUESTION, h.manager);
    await h.store.tombstone('question', QUESTION, h.manager);
    await h.store.recountHelpful(ANSWER, h.manager);
    expect(h.sql[1]).toContain('business_answers');
    expect(h.sql[3]).toContain('business_questions');
    expect(h.callsOf('query')[1]?.args[1]).toEqual([ANSWER, 'new']);
  });

  it('counts answers, zero when nothing came back', async () => {
    const h = store({ query: [[{ count: '5' }], []] });
    expect(await h.store.countAnswers(QUESTION, h.manager)).toBe(5);
    expect(await h.store.countAnswers(QUESTION, h.manager)).toBe(0);
  });
});

describe('removal', () => {
  it('answers null when nothing matched', async () => {
    const h = store({ query: [[]] });
    expect(await h.store.markRemoved('question', QUESTION, null, 'spam', h.manager)).toBeNull();
    expect(h.sql[0]).not.toContain('question_id');
  });

  it('answers the question id for an answer, and null for a question', async () => {
    const answer = store({ query: [[{ id: ANSWER, question_id: QUESTION }]] });
    expect(await answer.store.markRemoved('answer', ANSWER, USER, 'spam', answer.manager)).toEqual({
      questionId: QUESTION,
    });
    expect(answer.sql[0]).toContain('question_id');

    const question = store({ query: [[{ id: QUESTION }]] });
    expect(
      await question.store.markRemoved('question', QUESTION, USER, 'spam', question.manager),
    ).toEqual({ questionId: null });
  });
});

describe('votes', () => {
  it('answers whether a viewer voted, and which', async () => {
    const h = store({ answers: { countBy: 1, find: [{ answerId: 'a' }] } });
    expect(await h.store.hasVoted(ANSWER, USER)).toBe(true);
    expect([...(await h.store.votedAmong(USER, ['a', 'b']))]).toEqual(['a']);
    const none = store();
    expect(await none.store.hasVoted(ANSWER, USER)).toBe(false);
  });

  it('moves the counter only for an inserted vote', async () => {
    const h = store({ query: [[{ user_id: USER }]], answers: { findOne: { helpfulCount: 2 } } });
    expect(await h.store.addVote(ANSWER, USER, h.manager)).toBe(2);
    expect(h.sql).toHaveLength(2);

    const again = store({ query: [[]] });
    expect(await again.store.addVote(ANSWER, USER, again.manager)).toBe(0);
    expect(again.sql).toHaveLength(1);

    const odd = store({ query: [null] });
    await odd.store.addVote(ANSWER, USER, odd.manager);
    expect(odd.sql).toHaveLength(1);
  });

  it('moves the counter only for a removed vote', async () => {
    const h = store({ answers: { delete: { affected: 1 } } });
    await h.store.removeVote(ANSWER, USER, h.manager);
    expect(h.sql).toHaveLength(1);
    const none = store({ answers: { delete: {} } });
    await none.store.removeVote(ANSWER, USER, none.manager);
    expect(none.sql).toHaveLength(0);
  });
});

describe('follows', () => {
  it('inserts a follow idempotently and deletes one', async () => {
    const h = store();
    await h.store.follow(QUESTION, USER);
    expect(h.callsOf('values')[0]?.args).toEqual([{ questionId: QUESTION, userId: USER }]);
    expect(h.callsOf('orIgnore')).toHaveLength(1);
    expect(h.callsOf('execute')).toHaveLength(1);
    await h.store.unfollow(QUESTION, USER);
    expect(h.callsOf('delete')[0]?.args[0]).toEqual({ questionId: QUESTION, userId: USER });
  });

  it('reads which are followed and who follows', async () => {
    const h = store({ answers: { find: [{ questionId: 'q1', userId: 'u1' }] } });
    expect([...(await h.store.followedAmong(USER, ['q1']))]).toEqual(['q1']);
    expect(await h.store.followerIds(QUESTION)).toEqual(['u1']);
  });
});

describe('rate limits and moderation', () => {
  it('counts what somebody wrote, zero when nothing came back', async () => {
    const h = store({ query: [[{ count: '2' }], []] });
    expect(await h.store.writtenSince('business_questions', USER, created)).toBe(2);
    expect(await h.store.writtenSince('business_answers', USER, created)).toBe(0);
    expect(h.sql[1]).toContain('business_answers');
  });

  it('narrows the moderation list only by what was given', async () => {
    const bare = store({ answers: { getMany: [], getCount: 0 } });
    await bare.store.listForModeration({ limit: 5, offset: 0 });
    await bare.store.countForModeration({ statuses: [], limit: 5, offset: 0 });
    expect(bare.callsOf('andWhere')).toHaveLength(0);

    const narrow = store();
    await narrow.store.countForModeration({
      businessId: BUSINESS,
      statuses: ['removed'],
      limit: 5,
      offset: 0,
    });
    expect(narrow.callsOf('andWhere').map((c) => c.args[1])).toEqual([
      { businessId: BUSINESS },
      { statuses: ['removed'] },
    ]);
  });
});

describe('data rights', () => {
  it('reads everything an account wrote and deletes votes and follows', async () => {
    const h = store();
    expect(await h.store.questionsByAuthor(USER)).toEqual([]);
    expect(await h.store.answersByAuthor(USER)).toEqual([]);
    expect(await h.store.votesByUser(USER)).toEqual([]);
    await h.store.deleteVotesBy(USER, h.manager);
    await h.store.deleteFollowsBy(USER, h.manager);
    expect(h.callsOf('delete').map((c) => c.entity)).toEqual([
      'BusinessAnswerVoteRow',
      'BusinessQuestionFollowRow',
    ]);
  });

  it('answers what it tombstoned, with a question id only for answers', async () => {
    const answers = store({ query: [[{ id: ANSWER, question_id: QUESTION }]] });
    expect(await answers.store.eraseAuthored('answer', USER, answers.manager)).toEqual([
      { id: ANSWER, questionId: QUESTION },
    ]);
    const questions = store({ query: [[{ id: QUESTION }]] });
    expect(await questions.store.eraseAuthored('question', USER, questions.manager)).toEqual([
      { id: QUESTION, questionId: null },
    ]);
    expect(questions.sql[0]).not.toContain('question_id');
  });
});
