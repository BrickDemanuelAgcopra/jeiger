/**
 * In-memory stand-ins for what `content/qa/` reaches outside itself.
 *
 * Beside `content-fakes.ts` rather than inside it, for the reason that file
 * gives for being beside `fakes.ts`: a single file would hide which service
 * grew a dependency.
 *
 * `FakeQaStore` is the largest thing here and is written to be **strict**
 * about the properties the real schema enforces — the tombstone rule (a
 * `published` row has a body and nothing else does), the vote primary key, the
 * recomputed `answer_count` — rather than permissive. A fake that let a second
 * vote through would let a test pass that the database would refuse, which is
 * the trap `FakeReviewStore`'s header records.
 */

import { randomUUID } from 'node:crypto';
import { vi } from 'vitest';
import type { CommunityPostStatus, QaSort } from '@jeiger/contracts';

import type {
  BusinessAnswerRow,
  BusinessAnswerVoteRow,
  BusinessQuestionRow,
} from '../../../../src/modules/content/qa/entities/qa.entity.js';
import type { QaPostKind } from '../../../../src/modules/content/qa/qa.store.js';

export const BUSINESS_ID = '11111111-1111-4111-8111-111111111111';
export const ASKER = '22222222-2222-4222-8222-222222222222';
export const ANSWERER = '33333333-3333-4333-8333-333333333333';
export const OWNER = '44444444-4444-4444-8444-444444444444';
export const CATEGORY = '55555555-5555-4555-8555-555555555555';

/** A `DataSource` whose `transaction` is the callback and a manager nothing reads. */
export function fakeDataSource(): {
  transaction: <T>(run: (m: never) => Promise<T>) => Promise<T>;
} {
  return {
    transaction: async <T>(run: (manager: never) => Promise<T>): Promise<T> => run({} as never),
  };
}

export class FakeQaStore {
  readonly questions = new Map<string, BusinessQuestionRow>();
  readonly answers = new Map<string, BusinessAnswerRow>();
  readonly votes = new Set<string>();
  readonly follows = new Set<string>();
  /** What `writtenSince` answers, per table; set by a test exercising a limit. */
  written: Record<string, number> = {};

  /* --------------------------------------------------------------- reading */

  async findQuestion(id: string): Promise<BusinessQuestionRow | null> {
    return this.questions.get(id) ?? null;
  }

  async findAnswer(id: string): Promise<BusinessAnswerRow | null> {
    return this.answers.get(id) ?? null;
  }

  async listQuestions(filter: {
    businessId: string;
    limit: number;
    offset: number;
    includeTombstones: boolean;
  }): Promise<BusinessQuestionRow[]> {
    return [...this.questions.values()]
      .filter((row) => row.businessId === filter.businessId)
      .filter((row) => filter.includeTombstones || row.status === 'published')
      .toSorted((left, right) => right.createdAt.getTime() - left.createdAt.getTime())
      .slice(filter.offset, filter.offset + filter.limit);
  }

  async countQuestions(filter: {
    businessId: string;
    includeTombstones: boolean;
  }): Promise<number> {
    return [...this.questions.values()].filter(
      (row) =>
        row.businessId === filter.businessId &&
        (filter.includeTombstones || row.status === 'published'),
    ).length;
  }

  async listAnswers(
    questionIds: readonly string[],
    options: { sort: QaSort; perQuestion: number | null; includeTombstones: boolean },
  ): Promise<BusinessAnswerRow[]> {
    const ordered = (rows: BusinessAnswerRow[]): BusinessAnswerRow[] =>
      rows.toSorted((left, right) =>
        options.sort === 'newest'
          ? right.createdAt.getTime() - left.createdAt.getTime()
          : right.helpfulCount - left.helpfulCount ||
            right.createdAt.getTime() - left.createdAt.getTime(),
      );

    // The window function the real store uses: N *per question*, never N overall.
    return questionIds.flatMap((questionId) => {
      const rows = ordered(
        [...this.answers.values()]
          .filter((row) => row.questionId === questionId)
          .filter((row) => options.includeTombstones || row.status === 'published'),
      );
      return options.perQuestion === null ? rows : rows.slice(0, options.perQuestion);
    });
  }

  async listAnswersForBusiness(businessId: string, limit: number): Promise<BusinessAnswerRow[]> {
    return [...this.answers.values()]
      .filter((row) => row.businessId === businessId && row.status === 'published')
      .toSorted((left, right) => right.helpfulCount - left.helpfulCount)
      .slice(0, limit);
  }

  /* --------------------------------------------------------------- writing */

  async insertQuestion(input: {
    businessId: string;
    authorId: string;
    body: string;
  }): Promise<BusinessQuestionRow> {
    const row = {
      id: randomUUID(),
      businessId: input.businessId,
      authorId: input.authorId,
      body: input.body,
      status: 'published' as CommunityPostStatus,
      answerCount: 0,
      editedAt: null,
      removedBy: null,
      removalReason: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    } as BusinessQuestionRow;
    this.questions.set(row.id, row);
    return row;
  }

  async insertAnswer(input: {
    questionId: string;
    businessId: string;
    authorId: string;
    body: string;
  }): Promise<BusinessAnswerRow> {
    const row = {
      id: randomUUID(),
      questionId: input.questionId,
      businessId: input.businessId,
      authorId: input.authorId,
      body: input.body,
      status: 'published' as CommunityPostStatus,
      helpfulCount: 0,
      editedAt: null,
      removedBy: null,
      removalReason: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    } as BusinessAnswerRow;
    this.answers.set(row.id, row);
    return row;
  }

  async updateBody(kind: QaPostKind, postId: string, body: string): Promise<void> {
    const row = this.rowOf(kind, postId);
    if (row === undefined) return;
    row.body = body;
    row.editedAt = new Date();
  }

  async countAnswers(questionId: string): Promise<number> {
    return [...this.answers.values()].filter((row) => row.questionId === questionId).length;
  }

  async deleteQuestion(questionId: string): Promise<void> {
    this.questions.delete(questionId);
  }

  async tombstone(kind: QaPostKind, postId: string): Promise<void> {
    const row = this.rowOf(kind, postId);
    if (row === undefined) return;
    row.status = 'deleted';
    // The tombstone CHECK: `published` ⇔ a body, so a deleted row loses it.
    row.body = null;
  }

  async markRemoved(
    kind: QaPostKind,
    postId: string,
    removedBy: string | null,
    reason: string,
  ): Promise<{ questionId: string | null } | null> {
    const row = this.rowOf(kind, postId);
    // `WHERE status <> 'removed'`: exactly one of two concurrent removals wins.
    if (row === undefined || row.status === 'removed') return null;
    row.status = 'removed';
    row.body = null;
    row.removedBy = removedBy;
    row.removalReason = reason;
    return { questionId: kind === 'answer' ? (row as BusinessAnswerRow).questionId : null };
  }

  async recomputeAnswerCount(questionId: string): Promise<void> {
    const question = this.questions.get(questionId);
    if (question === undefined) return;
    question.answerCount = [...this.answers.values()].filter(
      (row) => row.questionId === questionId && row.status === 'published',
    ).length;
  }

  /* ----------------------------------------------------------------- votes */

  async votedAmong(userId: string, answerIds: readonly string[]): Promise<Set<string>> {
    return new Set(answerIds.filter((id) => this.votes.has(`${id}:${userId}`)));
  }

  async addVote(answerId: string, userId: string): Promise<number> {
    const key = `${answerId}:${userId}`;
    const answer = this.answers.get(answerId);
    // The primary key: a second vote by the same person changes nothing.
    if (answer !== undefined && !this.votes.has(key)) {
      this.votes.add(key);
      answer.helpfulCount += 1;
    }
    return answer?.helpfulCount ?? 0;
  }

  async removeVote(answerId: string, userId: string): Promise<number> {
    const key = `${answerId}:${userId}`;
    const answer = this.answers.get(answerId);
    if (answer !== undefined && this.votes.delete(key)) answer.helpfulCount -= 1;
    return answer?.helpfulCount ?? 0;
  }

  async recountHelpful(answerId: string): Promise<void> {
    const answer = this.answers.get(answerId);
    if (answer === undefined) return;
    answer.helpfulCount = [...this.votes].filter((key) => key.startsWith(`${answerId}:`)).length;
  }

  async votesByUser(userId: string): Promise<BusinessAnswerVoteRow[]> {
    return [...this.votes]
      .filter((key) => key.endsWith(`:${userId}`))
      .map(
        (key) =>
          ({
            answerId: key.slice(0, key.lastIndexOf(':')),
            userId,
            createdAt: new Date(),
          }) as BusinessAnswerVoteRow,
      );
  }

  async deleteVotesBy(userId: string): Promise<void> {
    // Collected before deleting: mutating a Set while iterating it is the bug
    // the real `DELETE … WHERE user_id = $1` does not have.
    const stale = [...this.votes].filter((key) => key.endsWith(`:${userId}`));
    for (const key of stale) this.votes.delete(key);
  }

  /* --------------------------------------------------------------- follows */

  async follow(questionId: string, userId: string): Promise<void> {
    this.follows.add(`${questionId}:${userId}`);
  }

  async unfollow(questionId: string, userId: string): Promise<void> {
    this.follows.delete(`${questionId}:${userId}`);
  }

  async followedAmong(userId: string, questionIds: readonly string[]): Promise<Set<string>> {
    return new Set(questionIds.filter((id) => this.follows.has(`${id}:${userId}`)));
  }

  async followerIds(questionId: string): Promise<string[]> {
    return [...this.follows]
      .filter((key) => key.startsWith(`${questionId}:`))
      .map((key) => key.slice(key.lastIndexOf(':') + 1));
  }

  async deleteFollowsBy(userId: string): Promise<void> {
    const stale = [...this.follows].filter((key) => key.endsWith(`:${userId}`));
    for (const key of stale) this.follows.delete(key);
  }

  /* ------------------------------------------------------------ rate limits */

  async writtenSince(table: string): Promise<number> {
    return this.written[table] ?? 0;
  }

  /* ------------------------------------------------------------- moderation */

  async listForModeration(): Promise<BusinessQuestionRow[]> {
    return [...this.questions.values()];
  }

  async countForModeration(): Promise<number> {
    return this.questions.size;
  }

  async questionsByAuthor(authorId: string): Promise<BusinessQuestionRow[]> {
    return [...this.questions.values()].filter((row) => row.authorId === authorId);
  }

  async answersByAuthor(authorId: string): Promise<BusinessAnswerRow[]> {
    return [...this.answers.values()].filter((row) => row.authorId === authorId);
  }

  async eraseAuthored(
    kind: QaPostKind,
    userId: string,
  ): Promise<{ id: string; questionId: string | null }[]> {
    const rows = kind === 'question' ? [...this.questions.values()] : [...this.answers.values()];
    const touched: { id: string; questionId: string | null }[] = [];
    for (const row of rows) {
      if (row.authorId !== userId) continue;
      row.status = 'deleted';
      row.body = null;
      row.authorId = null;
      touched.push({
        id: row.id,
        questionId: kind === 'answer' ? (row as BusinessAnswerRow).questionId : null,
      });
    }
    return touched;
  }

  private rowOf(
    kind: QaPostKind,
    postId: string,
  ): BusinessQuestionRow | BusinessAnswerRow | undefined {
    return kind === 'question' ? this.questions.get(postId) : this.answers.get(postId);
  }
}

/** `BUSINESS_QA`, answering for one published listing. */
export function fakeBusinessQa(
  overrides: { categoryIds?: readonly string[]; published?: boolean } = {},
) {
  return {
    facts: vi.fn(
      async () =>
        new Map([
          [
            BUSINESS_ID,
            {
              businessId: BUSINESS_ID,
              name: 'Ramen Bar',
              slug: 'ramen-bar',
              published: overrides.published ?? true,
              categoryIds: overrides.categoryIds ?? [CATEGORY],
              country: 'US',
            },
          ],
        ]),
    ),
    grounding: vi.fn(async () => ({
      name: 'Ramen Bar',
      /*
       * Deliberately far longer than any excerpt a test sets: the listing is a
       * source too, and a fixture short enough to fit would let an
       * unexcerpted listing pass the bound test — which is exactly what
       * happened the first time this was written.
       */
      description: `A small counter serving tonkotsu. ${'The broth simmers for eighteen hours. '.repeat(20)}`,
      specialties: ['Tonkotsu'],
      history: null,
      highlights: [],
      priceLevel: 2,
      address: '1 Main St, Springfield, US',
      attributes: [{ label: 'Parking', value: 'Street' }],
      hours: ['Mon 11:00–22:00'],
    })),
  };
}

/** `ContentSubjectRegistry`, narrowed to what Q&A asks of it. */
export function fakeSubjects(visible = true) {
  return { isVisible: vi.fn(async () => visible) };
}

/** `CategoryService`, answering one path per category id. */
export function fakeCategories(path: readonly string[] = [CATEGORY]) {
  return { ancestors: vi.fn(async () => path.map((id) => ({ id }))) };
}

/** `NotificationsService`, recording what it was asked to send. */
export function fakeNotifications() {
  const sent: { templateKey: string; userId: string; variables: Record<string, unknown> }[] = [];
  return {
    sent,
    trigger: vi.fn(async (input: Record<string, unknown>) => {
      const recipients = input.recipients as { userId: string }[];
      sent.push({
        templateKey: input.templateKey as string,
        userId: recipients[0]?.userId ?? '',
        variables: (input.variables ?? {}) as Record<string, unknown>,
      });
      return { notificationId: randomUUID(), enqueued: 1 };
    }),
  };
}

/** `QaPresenter`, reduced to the one thing a service test cares about. */
export function fakePresenter() {
  return {
    present: vi.fn(
      async (questions: readonly BusinessQuestionRow[], answers: readonly BusinessAnswerRow[]) =>
        questions.map((question) => ({
          id: question.id,
          businessId: question.businessId,
          status: question.status,
          body: question.body,
          answerCount: question.answerCount,
          answers: answers.filter((answer) => answer.questionId === question.id),
        })),
    ),
  };
}
