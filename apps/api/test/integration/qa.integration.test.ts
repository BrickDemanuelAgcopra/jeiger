/**
 * Business Q&A against a real PostgreSQL (`QA-1`; P83a · TASK-083a; ADR-091).
 *
 * Everything here is something a fake cannot prove:
 *
 * 1. **The migration's own CHECKs** — the tombstone equivalence, the removal
 *    equivalence and the two non-negative counters — because a constraint
 *    either refuses or it does not, and only PostgreSQL can say. Each test
 *    **constructs the state the constraint refuses** rather than relying on
 *    which seeded row happens to be in it (the P57 rule).
 * 2. **One vote and one follow per person**, by primary key, and the cascade
 *    that takes them with their post.
 * 3. **`answer_count` recomputed from the rows**, which is the property that
 *    makes an increment unnecessary — asserted by moving an answer through
 *    `published` → `removed` and back to the count.
 * 4. **The per-question answer window**, because `row_number() OVER
 *    (PARTITION BY …)` is the one piece of this store's SQL that a fake
 *    re-implements rather than exercises, and the bug it prevents — the
 *    most-answered question swallowing the whole page's allowance — is
 *    invisible until there are two questions.
 * 5. **The erasure's one statement**, which sets three columns at once
 *    precisely so no moment exists in which a `published` row has no author.
 */

import { DataSource } from 'typeorm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { dataSourceOptionsFrom } from '../../src/infra/database/data-source.options.js';
import { CreateConfigAndAdminAudit1789000000000 } from '../../src/migrations/1789000000000-CreateConfigAndAdminAudit.js';
import { CreateIdentityTables1789000300000 } from '../../src/migrations/1789000300000-CreateIdentityTables.js';
import { CreatePhoneOauthAndProfiles1789000400000 } from '../../src/migrations/1789000400000-CreatePhoneOauthAndProfiles.js';
import { CreateGeoHierarchy1789000800000 } from '../../src/migrations/1789000800000-CreateGeoHierarchy.js';
import { CreateTaxonomyAndCatalogs1789000900000 } from '../../src/migrations/1789000900000-CreateTaxonomyAndCatalogs.js';
import { CreateMediaTables1789001000000 } from '../../src/migrations/1789001000000-CreateMediaTables.js';
import { CreateProfileTables1789001100000 } from '../../src/migrations/1789001100000-CreateProfileTables.js';
import { CreateBusinessTables1789001200000 } from '../../src/migrations/1789001200000-CreateBusinessTables.js';
import { AddEmailChangeTokens1789002100000 } from '../../src/migrations/1789002100000-AddEmailChangeTokens.js';
import { CreateBusinessQa1789006400000 } from '../../src/migrations/1789006400000-CreateBusinessQa.js';
import { QaStore } from '../../src/modules/content/qa/qa.store.js';

const env = {
  DATABASE_URL: process.env['DATABASE_URL'] ?? '',
  DATABASE_POOL_MAX: 5,
  OTEL_SERVICE_NAME: 'jeiger-api-integration',
};

const ASKER = 'aaaaaaaa-0000-4000-8000-0000000000a1';
const ANSWERER = 'aaaaaaaa-0000-4000-8000-0000000000a2';
const VOTER = 'aaaaaaaa-0000-4000-8000-0000000000a3';
const BUSINESS = 'bbbbbbbb-0000-4000-8000-0000000000b1';

describe('business Q&A against a real PostgreSQL', () => {
  let dataSource: DataSource;
  let store: QaStore;

  beforeAll(async () => {
    dataSource = new DataSource(dataSourceOptionsFrom(env));
    await dataSource.initialize();
  }, 60_000);

  afterAll(async () => {
    if (dataSource.isInitialized) await dataSource.destroy();
  });

  beforeAll(async () => {
    await dataSource.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public');
    await dataSource.query('CREATE EXTENSION IF NOT EXISTS postgis');

    const runner = dataSource.createQueryRunner();
    try {
      await new CreateConfigAndAdminAudit1789000000000().up(runner);
      await new CreateIdentityTables1789000300000().up(runner);
      await new CreatePhoneOauthAndProfiles1789000400000().up(runner);
      await new CreateGeoHierarchy1789000800000().up(runner);
      await new CreateTaxonomyAndCatalogs1789000900000().up(runner);
      await new CreateMediaTables1789001000000().up(runner);
      await new CreateProfileTables1789001100000().up(runner);
      await new AddEmailChangeTokens1789002100000().up(runner);
      await new CreateBusinessTables1789001200000().up(runner);
      await new CreateBusinessQa1789006400000().up(runner);
    } finally {
      await runner.release();
    }

    store = new QaStore(dataSource);
  }, 180_000);

  beforeEach(async () => {
    await dataSource.query('TRUNCATE business_questions CASCADE');
  });

  /* ----------------------------------------------------- the constraints */

  describe('the CHECKs the migration writes', () => {
    it('refuses a published question with no body', async () => {
      await expect(
        dataSource.query(
          `INSERT INTO business_questions (business_id, author_id, body, status)
           VALUES ($1, $2, NULL, 'published')`,
          [BUSINESS, ASKER],
        ),
      ).rejects.toThrow(/business_questions_tombstone_check/u);
    });

    it('refuses a tombstone that kept its words', async () => {
      await expect(
        dataSource.query(
          `INSERT INTO business_questions (business_id, author_id, body, status)
           VALUES ($1, $2, 'still here', 'deleted')`,
          [BUSINESS, ASKER],
        ),
      ).rejects.toThrow(/business_questions_tombstone_check/u);
    });

    it('refuses a removal with no reason, and a reason with no removal', async () => {
      await expect(
        dataSource.query(
          `INSERT INTO business_questions (business_id, body, status, removal_reason)
           VALUES ($1, NULL, 'removed', NULL)`,
          [BUSINESS],
        ),
      ).rejects.toThrow(/business_questions_removal_check/u);

      await expect(
        dataSource.query(
          `INSERT INTO business_questions (business_id, body, status, removal_reason)
           VALUES ($1, 'here', 'published', 'because')`,
          [BUSINESS],
        ),
      ).rejects.toThrow(/business_questions_removal_check/u);
    });

    it('refuses a status outside the catalogue', async () => {
      await expect(
        dataSource.query(
          `INSERT INTO business_questions (business_id, body, status)
           VALUES ($1, 'here', 'archived')`,
          [BUSINESS],
        ),
      ).rejects.toThrow(/business_questions_status_check/u);
    });

    it('refuses a negative count on either table', async () => {
      const questionId = await askQuestion();
      await expect(
        dataSource.query('UPDATE business_questions SET answer_count = -1 WHERE id = $1', [
          questionId,
        ]),
      ).rejects.toThrow(/business_questions_answer_count_check/u);

      const answerId = await writeAnswer(questionId);
      await expect(
        dataSource.query('UPDATE business_answers SET helpful_count = -1 WHERE id = $1', [
          answerId,
        ]),
      ).rejects.toThrow(/business_answers_helpful_count_check/u);
    });

    it('lets an erased author keep a tombstone, which is what erasure writes', async () => {
      const questionId = await askQuestion();
      await expect(
        dataSource.query(
          `UPDATE business_questions
              SET status = 'deleted', body = NULL, author_id = NULL WHERE id = $1`,
          [questionId],
        ),
      ).resolves.toBeDefined();
    });
  });

  /* ------------------------------------------------- votes and follows */

  describe('one vote and one follow per person', () => {
    it('refuses a second vote by the same person, and counts one', async () => {
      const questionId = await askQuestion();
      const answerId = await writeAnswer(questionId);

      await dataSource.transaction(async (manager) => {
        expect(await store.addVote(answerId, VOTER, manager)).toBe(1);
        expect(await store.addVote(answerId, VOTER, manager)).toBe(1);
      });

      // The primary key, not the service: a raw second insert is refused.
      await expect(
        dataSource.query(
          'INSERT INTO business_answer_votes (answer_id, user_id) VALUES ($1, $2)',
          [answerId, VOTER],
        ),
      ).rejects.toThrow(/business_answer_votes_pkey/u);
    });

    it('takes votes and follows with the post they hang off', async () => {
      const questionId = await askQuestion();
      const answerId = await writeAnswer(questionId);
      await dataSource.transaction(async (manager) => store.addVote(answerId, VOTER, manager));
      await store.follow(questionId, ASKER);

      await dataSource.query('DELETE FROM business_questions WHERE id = $1', [questionId]);

      expect(await count('business_answers')).toBe(0);
      expect(await count('business_answer_votes')).toBe(0);
      expect(await count('business_question_follows')).toBe(0);
    });

    it('is idempotent on a follow, which is what an auto-follow needs', async () => {
      const questionId = await askQuestion();
      await store.follow(questionId, ASKER);
      await store.follow(questionId, ASKER);
      expect(await store.followerIds(questionId)).toEqual([ASKER]);
    });
  });

  /* --------------------------------------------------- the recomputation */

  describe('answer_count is recomputed, never incremented', () => {
    it('follows an answer through published, removed and back', async () => {
      const questionId = await askQuestion();
      const answerId = await writeAnswer(questionId);

      await dataSource.transaction(async (manager) =>
        store.recomputeAnswerCount(questionId, manager),
      );
      expect(await answerCount(questionId)).toBe(1);

      await dataSource.transaction(async (manager) => {
        await store.markRemoved('answer', answerId, null, 'Abusive', manager);
        await store.recomputeAnswerCount(questionId, manager);
      });
      expect(await answerCount(questionId)).toBe(0);

      // A second removal matches nothing — the conditional UPDATE's whole job.
      await dataSource.transaction(async (manager) => {
        expect(await store.markRemoved('answer', answerId, null, 'Abusive', manager)).toBeNull();
      });
    });

    it('rebuilds a helpful count from the votes, which is the erasure path', async () => {
      const questionId = await askQuestion();
      const answerId = await writeAnswer(questionId);
      await dataSource.transaction(async (manager) => {
        await store.addVote(answerId, VOTER, manager);
        await store.addVote(answerId, ASKER, manager);
      });

      // Delete the rows behind its back, as an erasure sweep does.
      await dataSource.query('DELETE FROM business_answer_votes WHERE user_id = $1', [VOTER]);
      await dataSource.transaction(async (manager) => store.recountHelpful(answerId, manager));

      const rows = await dataSource.query<{ helpful_count: number }[]>(
        'SELECT helpful_count FROM business_answers WHERE id = $1',
        [answerId],
      );
      expect(Number(rows[0]?.helpful_count)).toBe(1);
    });
  });

  /* ------------------------------------------------ the per-question window */

  describe('the answer window', () => {
    it('takes N answers of *each* question, not N of the page', async () => {
      const busy = await askQuestion('Which one is busiest?');
      const quiet = await askQuestion('And this one?');
      /* Written one at a time so their `created_at` order is the order they
         were written in, which is half of what the sort under test asserts. */
      // oxlint-disable-next-line no-await-in-loop
      for (let index = 0; index < 5; index += 1) await writeAnswer(busy, `busy ${index}`);
      await writeAnswer(quiet, 'quiet 0');

      const answers = await store.listAnswers([busy, quiet], {
        sort: 'helpful',
        perQuestion: 2,
        includeTombstones: false,
      });

      // A single `LIMIT 2` across both would have returned two `busy` rows and
      // left `quiet` looking unanswered.
      expect(answers.filter((row) => row.questionId === busy)).toHaveLength(2);
      expect(answers.filter((row) => row.questionId === quiet)).toHaveLength(1);
    });

    it('orders by helpful count, then recency, then id', async () => {
      const questionId = await askQuestion();
      const first = await writeAnswer(questionId, 'first');
      const second = await writeAnswer(questionId, 'second');
      await dataSource.transaction(async (manager) => store.addVote(second, VOTER, manager));

      const answers = await store.listAnswers([questionId], {
        sort: 'helpful',
        perQuestion: null,
        includeTombstones: false,
      });
      expect(answers.map((row) => row.id)).toEqual([second, first]);
      expect(answers[0]?.helpfulCount).toBe(1);
    });

    it('leaves tombstones out unless a moderator asks for them', async () => {
      const questionId = await askQuestion();
      const answerId = await writeAnswer(questionId);
      await dataSource.transaction(async (manager) =>
        store.tombstone('answer', answerId, manager),
      );

      const page = { sort: 'helpful' as const, perQuestion: null, includeTombstones: false };
      expect(await store.listAnswers([questionId], page)).toHaveLength(0);
      expect(
        await store.listAnswers([questionId], { ...page, includeTombstones: true }),
      ).toHaveLength(1);
    });
  });

  /* ---------------------------------------------------------- the erasure */

  describe('erasure', () => {
    it('tombstones and detaches in one statement, and says what it touched', async () => {
      const questionId = await askQuestion();
      const answerId = await writeAnswer(questionId);

      const touched = await dataSource.transaction(async (manager) => {
        const questions = await store.eraseAuthored('question', ASKER, manager);
        const answers = await store.eraseAuthored('answer', ANSWERER, manager);
        return { questions, answers };
      });

      expect(touched.questions).toEqual([{ id: questionId, questionId: null }]);
      expect(touched.answers).toEqual([{ id: answerId, questionId }]);

      const rows = await dataSource.query<
        { status: string; body: string | null; author_id: string | null }[]
      >('SELECT status, body, author_id FROM business_questions WHERE id = $1', [questionId]);
      expect(rows[0]).toEqual({ status: 'deleted', body: null, author_id: null });
    });

    it('succeeds again on a redelivery, having nothing left to match', async () => {
      await askQuestion();
      await dataSource.transaction(async (manager) =>
        store.eraseAuthored('question', ASKER, manager),
      );
      const second = await dataSource.transaction(async (manager) =>
        store.eraseAuthored('question', ASKER, manager),
      );
      expect(second).toEqual([]);
    });
  });

  /* ---------------------------------------------------------------- helpers */

  async function askQuestion(body = 'Do you have parking?'): Promise<string> {
    const rows = await dataSource.query<{ id: string }[]>(
      `INSERT INTO business_questions (business_id, author_id, body)
       VALUES ($1, $2, $3) RETURNING id`,
      [BUSINESS, ASKER, body],
    );
    return rows[0]!.id;
  }

  async function writeAnswer(questionId: string, body = 'Yes, behind the building.'): Promise<string> {
    const rows = await dataSource.query<{ id: string }[]>(
      `INSERT INTO business_answers (question_id, business_id, author_id, body)
       VALUES ($1, $2, $3, $4) RETURNING id`,
      [questionId, BUSINESS, ANSWERER, body],
    );
    return rows[0]!.id;
  }

  async function answerCount(questionId: string): Promise<number> {
    const rows = await dataSource.query<{ answer_count: number }[]>(
      'SELECT answer_count FROM business_questions WHERE id = $1',
      [questionId],
    );
    return Number(rows[0]?.answer_count);
  }

  async function count(table: string): Promise<number> {
    const rows = await dataSource.query<{ count: string }[]>(
      `SELECT count(*)::text AS count FROM ${table}`,
    );
    return Number(rows[0]?.count ?? '0');
  }
});
