/**
 * Every query against the four `business_question*` / `business_answer*`
 * tables (P83a · `QA-1`; ADR-091).
 *
 * One class, so they have one reader — what makes "no module reads another
 * module's tables" checkable by looking at the imports of one file, and what
 * keeps the answer order from being restated in three places with three subtly
 * different `ORDER BY`s.
 *
 * ## The counts are recomputed, never incremented
 *
 * {@link QaStore.recomputeAnswerCount} rebuilds a question's `answer_count`
 * from its published answers in one statement, and every write that could move
 * it calls it inside its own transaction — the `ReviewStore.recomputeAggregate`
 * arrangement, for its reasons: an increment is wrong the first time an answer
 * moves from `published` to `removed`, and wrong in a way nothing detects,
 * because there is nothing left to compare against.
 *
 * `helpful_count` is the one exception and deliberately so: it is moved by
 * `± 1` beside the vote row that caused it, inside the same transaction, which
 * is what `review_votes` does. {@link QaStore.recountHelpful} exists for the
 * erasure path, which deletes many votes at once, and for the integration
 * suite that proves the two agree.
 *
 * ## The answer order
 *
 * `compareQaAnswers` in SQL: `helpful_count DESC, created_at DESC, id`. The
 * trailing id is not decoration — two answers written in the same second with
 * no votes would otherwise page inconsistently, and a reader would see one
 * twice and another never.
 */

import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, In, type EntityManager, type ObjectLiteral, type Repository } from 'typeorm';
import type { CommunityPostStatus, QaSort } from '@jeiger/contracts';

import {
  BusinessAnswerRow,
  BusinessAnswerVoteRow,
  BusinessQuestionFollowRow,
  BusinessQuestionRow,
} from './entities/qa.entity.js';

/** `business_answers` as PostgreSQL hands it back, before the mapper. */
interface AnswerRecord {
  readonly id: string;
  readonly question_id: string;
  readonly business_id: string;
  readonly author_id: string | null;
  readonly body: string | null;
  readonly status: CommunityPostStatus;
  readonly helpful_count: number;
  readonly edited_at: Date | null;
  readonly removed_by: string | null;
  readonly removal_reason: string | null;
  readonly created_at: Date;
  readonly updated_at: Date;
}

/** The one place `business_answers`' column names are spelled by hand. */
function toAnswerRow(record: AnswerRecord): BusinessAnswerRow {
  const row = new BusinessAnswerRow();
  row.id = record.id;
  row.questionId = record.question_id;
  row.businessId = record.business_id;
  row.authorId = record.author_id;
  row.body = record.body;
  row.status = record.status;
  row.helpfulCount = Number(record.helpful_count);
  row.editedAt = record.edited_at;
  row.removedBy = record.removed_by;
  row.removalReason = record.removal_reason;
  row.createdAt = record.created_at;
  row.updatedAt = record.updated_at;
  return row;
}

/** Which of the two post tables a call is about. */
export type QaPostKind = 'question' | 'answer';

/**
 * The table a post kind lives in.
 *
 * The **only** place either table name is interpolated into SQL, and it takes
 * a closed union rather than a string, so nothing reachable from a request can
 * reach it.
 */
export function tableOf(kind: QaPostKind): 'business_questions' | 'business_answers' {
  return kind === 'question' ? 'business_questions' : 'business_answers';
}

/** What a list route asks for. */
export interface QaQuestionFilter {
  readonly businessId: string;
  readonly limit: number;
  readonly offset: number;
  /** Moderators see tombstones; the public page does not. */
  readonly includeTombstones: boolean;
}

/** What the admin console asks for: any listing, any status, newest first. */
export interface QaModerationFilter {
  readonly businessId?: string | undefined;
  readonly statuses?: readonly CommunityPostStatus[] | undefined;
  readonly limit: number;
  readonly offset: number;
}

@Injectable()
export class QaStore {
  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  /* -------------------------------------------------------------- questions */

  async findQuestion(id: string, manager?: EntityManager): Promise<BusinessQuestionRow | null> {
    return this.repository(BusinessQuestionRow, manager).findOne({ where: { id } });
  }

  async listQuestions(filter: QaQuestionFilter): Promise<BusinessQuestionRow[]> {
    return this.questionQuery(filter)
      .orderBy('question.created_at', 'DESC')
      .addOrderBy('question.id', 'ASC')
      .skip(filter.offset)
      .take(filter.limit)
      .getMany();
  }

  async countQuestions(filter: QaQuestionFilter): Promise<number> {
    return this.questionQuery(filter).getCount();
  }

  private questionQuery(
    filter: QaQuestionFilter,
  ): ReturnType<Repository<BusinessQuestionRow>['createQueryBuilder']> {
    const query = this.repository(BusinessQuestionRow)
      .createQueryBuilder('question')
      .where('question.business_id = :businessId', { businessId: filter.businessId });
    if (!filter.includeTombstones) {
      query.andWhere('question.status = :status', { status: 'published' });
    }
    return query;
  }

  async insertQuestion(
    input: { businessId: string; authorId: string; body: string },
    manager: EntityManager,
  ): Promise<BusinessQuestionRow> {
    const repository = manager.getRepository(BusinessQuestionRow);
    return repository.save(repository.create({ ...input, status: 'published' }));
  }

  /* ---------------------------------------------------------------- answers */

  async findAnswer(id: string, manager?: EntityManager): Promise<BusinessAnswerRow | null> {
    return this.repository(BusinessAnswerRow, manager).findOne({ where: { id } });
  }

  /**
   * The answers to each of these questions, in {@link compareQaAnswers} order.
   *
   * `perQuestion` of `null` is every answer, which is what the detail route
   * wants. A list page takes `qa.limits.answersPerQuestion` **of each
   * question**, which is a window function rather than a `LIMIT`: a single
   * `LIMIT` across several questions takes the first N answers overall, so the
   * most-answered question would swallow the allowance and every question
   * after it would render as though nobody had answered it.
   *
   * Raw SQL and one mapper, because TypeORM's query builder cannot express
   * `ROW_NUMBER() OVER (PARTITION BY …)` in a `WHERE`. The mapper is the only
   * place these column names are spelled by hand.
   */
  async listAnswers(
    questionIds: readonly string[],
    options: { sort: QaSort; perQuestion: number | null; includeTombstones: boolean },
  ): Promise<BusinessAnswerRow[]> {
    if (questionIds.length === 0) return [];

    const order =
      options.sort === 'newest'
        ? 'created_at DESC, id ASC'
        : 'helpful_count DESC, created_at DESC, id ASC';
    const visible = options.includeTombstones ? '' : ` AND status = 'published'`;

    const rows = await this.dataSource.query<AnswerRecord[]>(
      options.perQuestion === null
        ? `SELECT * FROM business_answers
            WHERE question_id = ANY($1::uuid[])${visible}
            ORDER BY ${order}`
        : `SELECT * FROM (
             SELECT *, row_number() OVER (PARTITION BY question_id ORDER BY ${order}) AS rank
               FROM business_answers
              WHERE question_id = ANY($1::uuid[])${visible}
           ) ranked
            WHERE rank <= $2
            ORDER BY ${order}`,
      options.perQuestion === null
        ? [[...questionIds]]
        : [[...questionIds], options.perQuestion],
    );
    return rows.map(toAnswerRow);
  }

  async insertAnswer(
    input: { questionId: string; businessId: string; authorId: string; body: string },
    manager: EntityManager,
  ): Promise<BusinessAnswerRow> {
    const repository = manager.getRepository(BusinessAnswerRow);
    return repository.save(repository.create({ ...input, status: 'published' }));
  }

  /**
   * A listing's most helpful published answers, whatever question they answer.
   *
   * The RAG grounding's: "what has already been said about this business",
   * most helpful first, because a helpful vote is the only signal the platform
   * has that an answer was right. Bounded by `qa.rag_grounding.answers`.
   */
  async listAnswersForBusiness(
    businessId: string,
    limit: number,
  ): Promise<BusinessAnswerRow[]> {
    return this.repository(BusinessAnswerRow)
      .createQueryBuilder('answer')
      .where('answer.business_id = :businessId', { businessId })
      .andWhere('answer.status = :status', { status: 'published' })
      .orderBy('answer.helpful_count', 'DESC')
      .addOrderBy('answer.created_at', 'DESC')
      .addOrderBy('answer.id', 'ASC')
      .take(limit)
      .getMany();
  }

  /**
   * Rebuild a question's `answer_count` from its published answers.
   *
   * `UPDATE … FROM (SELECT …)` in one statement, so no reader can see a count
   * that disagrees with the rows beneath it.
   */
  async recomputeAnswerCount(questionId: string, manager: EntityManager): Promise<void> {
    await manager.query(
      `UPDATE business_questions
          SET answer_count = (
                SELECT count(*) FROM business_answers
                 WHERE question_id = $1 AND status = 'published'
              ),
              updated_at = now()
        WHERE id = $1`,
      [questionId],
    );
  }

  /* --------------------------------------------------- editing and removal */

  /** Reword a post. `edited_at` is what a reader is shown, so it moves here. */
  async updateBody(
    kind: QaPostKind,
    postId: string,
    body: string,
    manager: EntityManager,
  ): Promise<void> {
    await manager.query(
      `UPDATE ${tableOf(kind)} SET body = $2, edited_at = now(), updated_at = now() WHERE id = $1`,
      [postId, body],
    );
  }

  /** Every answer a question has, tombstones included — what decides a delete. */
  async countAnswers(questionId: string, manager: EntityManager): Promise<number> {
    const rows = await manager.query<{ count: string }[]>(
      `SELECT count(*)::text AS count FROM business_answers WHERE question_id = $1`,
      [questionId],
    );
    return Number(rows[0]?.count ?? '0');
  }

  async deleteQuestion(questionId: string, manager: EntityManager): Promise<void> {
    await manager.query('DELETE FROM business_questions WHERE id = $1', [questionId]);
  }

  /** The author's own withdrawal: a bodiless row that keeps the thread's shape. */
  async tombstone(kind: QaPostKind, postId: string, manager: EntityManager): Promise<void> {
    await manager.query(
      `UPDATE ${tableOf(kind)}
          SET status = 'deleted', body = NULL, updated_at = now()
        WHERE id = $1`,
      [postId],
    );
  }

  /**
   * A moderator's removal, as **one conditional `UPDATE … RETURNING`**.
   *
   * `WHERE status <> 'removed'` is what makes a redelivered `trust.action`, a
   * sweep and two administrators clicking at once reduce to "exactly one
   * matched" — and the `RETURNING` is wrapped in a CTE because TypeORM hands
   * back `[rows, affected]` for a bare `UPDATE … RETURNING` through
   * `manager.query`, so every caller would otherwise read `undefined` (P50's
   * rule, P58's second sighting).
   *
   * Answers `null` when nothing matched, and the answer's `question_id` when
   * one did, so the caller can recompute the count without a second read.
   */
  async markRemoved(
    kind: QaPostKind,
    postId: string,
    removedBy: string | null,
    reason: string,
    manager: EntityManager,
  ): Promise<{ questionId: string | null } | null> {
    const rows = await manager.query<{ id: string; question_id?: string }[]>(
      `WITH removed AS (
         UPDATE ${tableOf(kind)}
            SET status = 'removed', body = NULL, removed_by = $2,
                removal_reason = $3, updated_at = now()
          WHERE id = $1 AND status <> 'removed'
          RETURNING id${kind === 'answer' ? ', question_id' : ''}
       ) SELECT * FROM removed`,
      [postId, removedBy, reason],
    );
    const row = rows[0];
    if (row === undefined) return null;
    return { questionId: row.question_id ?? null };
  }

  /* ------------------------------------------------------------------ votes */

  async hasVoted(answerId: string, userId: string): Promise<boolean> {
    return (
      (await this.repository(BusinessAnswerVoteRow).countBy({ answerId, userId })) > 0
    );
  }

  /** Which of these answers this person has already found helpful. One query. */
  async votedAmong(userId: string, answerIds: readonly string[]): Promise<Set<string>> {
    if (answerIds.length === 0) return new Set();
    const rows = await this.repository(BusinessAnswerVoteRow).find({
      where: { userId, answerId: In([...answerIds]) },
      select: { answerId: true },
    });
    return new Set(rows.map((row) => row.answerId));
  }

  async addVote(answerId: string, userId: string, manager: EntityManager): Promise<number> {
    const inserted: unknown = await manager.query(
      `INSERT INTO business_answer_votes (answer_id, user_id)
       VALUES ($1, $2) ON CONFLICT DO NOTHING RETURNING user_id`,
      [answerId, userId],
    );
    if (Array.isArray(inserted) && inserted.length > 0) {
      await manager.query(
        `UPDATE business_answers SET helpful_count = helpful_count + 1 WHERE id = $1`,
        [answerId],
      );
    }
    return this.helpfulCount(answerId, manager);
  }

  async removeVote(answerId: string, userId: string, manager: EntityManager): Promise<number> {
    const result = await manager.getRepository(BusinessAnswerVoteRow).delete({ answerId, userId });
    if ((result.affected ?? 0) > 0) {
      await manager.query(
        `UPDATE business_answers SET helpful_count = helpful_count - 1 WHERE id = $1`,
        [answerId],
      );
    }
    return this.helpfulCount(answerId, manager);
  }

  /** Rebuild an answer's `helpful_count` from its votes. The erasure path's. */
  async recountHelpful(answerId: string, manager: EntityManager): Promise<void> {
    await manager.query(
      `UPDATE business_answers
          SET helpful_count = (SELECT count(*) FROM business_answer_votes WHERE answer_id = $1)
        WHERE id = $1`,
      [answerId],
    );
  }

  private async helpfulCount(answerId: string, manager: EntityManager): Promise<number> {
    const row = await this.findAnswer(answerId, manager);
    return row?.helpfulCount ?? 0;
  }

  /* ---------------------------------------------------------------- follows */

  async follow(questionId: string, userId: string, manager?: EntityManager): Promise<void> {
    await this.repository(BusinessQuestionFollowRow, manager)
      .createQueryBuilder()
      .insert()
      .values({ questionId, userId })
      .orIgnore()
      .execute();
  }

  async unfollow(questionId: string, userId: string): Promise<void> {
    await this.repository(BusinessQuestionFollowRow).delete({ questionId, userId });
  }

  /** Which of these questions this person follows. One query. */
  async followedAmong(userId: string, questionIds: readonly string[]): Promise<Set<string>> {
    if (questionIds.length === 0) return new Set();
    const rows = await this.repository(BusinessQuestionFollowRow).find({
      where: { userId, questionId: In([...questionIds]) },
      select: { questionId: true },
    });
    return new Set(rows.map((row) => row.questionId));
  }

  /** Everyone following a question — the new-answer notice's audience. */
  async followerIds(questionId: string): Promise<string[]> {
    const rows = await this.repository(BusinessQuestionFollowRow).find({
      where: { questionId },
      select: { userId: true },
    });
    return rows.map((row) => row.userId);
  }

  /* ------------------------------------------------------------ rate limits */

  /**
   * How many questions or answers this person has written since an instant.
   *
   * Counted from the rows rather than from a Redis window, because the rows
   * are the record: a limit enforced against a counter that a restart cleared
   * would be no limit at all on the day it mattered. Tombstones count — a
   * person cannot buy themselves another question by deleting one.
   */
  async writtenSince(
    table: 'business_questions' | 'business_answers',
    authorId: string,
    since: Date,
  ): Promise<number> {
    const rows = await this.dataSource.query<{ count: string }[]>(
      `SELECT count(*)::text AS count FROM ${table} WHERE author_id = $1 AND created_at >= $2`,
      [authorId, since],
    );
    return Number(rows[0]?.count ?? '0');
  }

  /* ------------------------------------------------------------- moderation */

  async listForModeration(filter: QaModerationFilter): Promise<BusinessQuestionRow[]> {
    return this.moderationQuery(filter)
      .orderBy('question.created_at', 'DESC')
      .addOrderBy('question.id', 'ASC')
      .skip(filter.offset)
      .take(filter.limit)
      .getMany();
  }

  async countForModeration(filter: QaModerationFilter): Promise<number> {
    return this.moderationQuery(filter).getCount();
  }

  private moderationQuery(
    filter: QaModerationFilter,
  ): ReturnType<Repository<BusinessQuestionRow>['createQueryBuilder']> {
    const query = this.repository(BusinessQuestionRow).createQueryBuilder('question');
    if (filter.businessId !== undefined) {
      query.andWhere('question.business_id = :businessId', { businessId: filter.businessId });
    }
    if (filter.statuses !== undefined && filter.statuses.length > 0) {
      query.andWhere('question.status IN (:...statuses)', { statuses: [...filter.statuses] });
    }
    return query;
  }

  /* ------------------------------------------------------------- data rights */

  async questionsByAuthor(authorId: string, manager?: EntityManager): Promise<BusinessQuestionRow[]> {
    return this.repository(BusinessQuestionRow, manager).find({ where: { authorId } });
  }

  async answersByAuthor(authorId: string, manager?: EntityManager): Promise<BusinessAnswerRow[]> {
    return this.repository(BusinessAnswerRow, manager).find({ where: { authorId } });
  }

  async votesByUser(userId: string, manager?: EntityManager): Promise<BusinessAnswerVoteRow[]> {
    return this.repository(BusinessAnswerVoteRow, manager).find({ where: { userId } });
  }

  async deleteVotesBy(userId: string, manager: EntityManager): Promise<void> {
    await manager.getRepository(BusinessAnswerVoteRow).delete({ userId });
  }

  async deleteFollowsBy(userId: string, manager: EntityManager): Promise<void> {
    await manager.getRepository(BusinessQuestionFollowRow).delete({ userId });
  }

  /**
   * Tombstone everything this person wrote, detaching the byline.
   *
   * `status`, `body` and `author_id` move in **one** statement: the tombstone
   * CHECK holds either way round, but doing it in two would leave a moment in
   * which a `published` row had no author. A row already tombstoned is
   * rewritten identically, which is what makes a redelivered erasure a no-op
   * rather than a failure.
   *
   * Answers the ids it touched, so the caller can recompute what they counted
   * towards. `question_id` is returned for answers because their questions are
   * now counting one too many.
   */
  async eraseAuthored(
    kind: QaPostKind,
    userId: string,
    manager: EntityManager,
  ): Promise<{ id: string; questionId: string | null }[]> {
    const rows = await manager.query<{ id: string; question_id?: string }[]>(
      `WITH erased AS (
         UPDATE ${tableOf(kind)}
            SET status = 'deleted', body = NULL, author_id = NULL, updated_at = now()
          WHERE author_id = $1
          RETURNING id${kind === 'answer' ? ', question_id' : ''}
       ) SELECT * FROM erased`,
      [userId],
    );
    return rows.map((row) => ({ id: row.id, questionId: row.question_id ?? null }));
  }

  private repository<TEntity extends ObjectLiteral>(
    entity: new () => TEntity,
    manager?: EntityManager,
  ): Repository<TEntity> {
    return (manager ?? this.dataSource.manager).getRepository(entity);
  }
}
