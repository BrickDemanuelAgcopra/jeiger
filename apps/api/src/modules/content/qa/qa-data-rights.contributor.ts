/* oxlint-disable no-await-in-loop -- every answer whose helpful count this
   erasure moved is recomputed one at a time inside one transaction. Fanning
   them out would issue N concurrent UPDATEs against rows the same transaction
   already holds locks on, which is a deadlock rather than a speed-up. */
/**
 * What Q&A erases and exports for one person (`AUTH-6`, `QA-1`).
 *
 * ## Tombstoned, not deleted — the opposite of reviews
 *
 * `ReviewDataRightsContributor` **deletes** a person's reviews, because a
 * review is one person's account of what happened to them and nothing hangs
 * off it. A Q&A post is the other case: a question is the root of other
 * people's answers, and an answer is what somebody else's question is *for*.
 * Deleting either takes words away from people who did not ask to be
 * forgotten, so both become bodiless tombstones with `author_id` set to null —
 * exactly what a `deleted` row already means, and what the nullable column was
 * created for.
 *
 * Nothing personal survives that: the body is gone, the byline is gone, and
 * `QaPresenter` renders no author for a non-published row in any case.
 *
 * ## Votes and follows go, and the counters move with them
 *
 * A vote row left behind is a record of what this person found helpful; a
 * follow row is a record of what they were watching. Both are deleted, and
 * every answer whose count that changed is **recomputed in the same
 * transaction** — a vote removed without its counter would leave a helpful
 * count nothing can reconcile, which is the trap `ReviewStore.eraseFor` states.
 *
 * Idempotent throughout: a redelivered erasure finds nothing and succeeds.
 */

import { Injectable, type OnModuleInit } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';

import { DataRightsRegistry } from '../../../infra/data-rights/data-rights.registry.js';
import type { ErasureOutcome } from '../../../infra/data-rights/data-rights.types.js';
import { QaStore } from './qa.store.js';

@Injectable()
export class QaDataRightsContributor implements OnModuleInit {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly store: QaStore,
    private readonly registry: DataRightsRegistry,
  ) {}

  onModuleInit(): void {
    this.registry.register({
      name: 'business_qa',
      erase: async (userId) => this.erase(userId),
      exportFor: async (userId) => this.exportFor(userId),
    });
  }

  private async erase(userId: string): Promise<ErasureOutcome> {
    return this.dataSource.transaction(async (manager) => {
      // The answers whose counts this person's votes were holding up, read
      // before the votes go, so the recount below knows which rows to fix.
      const votes = await this.store.votesByUser(userId, manager);
      await this.store.deleteVotesBy(userId, manager);
      for (const answerId of new Set(votes.map((vote) => vote.answerId))) {
        await this.store.recountHelpful(answerId, manager);
      }

      await this.store.deleteFollowsBy(userId, manager);

      const questions = await this.store.eraseAuthored('question', userId, manager);
      const answers = await this.store.eraseAuthored('answer', userId, manager);

      // Their answers stopped being published, so the questions they answered
      // are now counting one too many.
      for (const questionId of new Set(
        answers.map((row) => row.questionId).filter((id): id is string => id !== null),
      )) {
        await this.store.recomputeAnswerCount(questionId, manager);
      }

      return {
        removed: {
          business_answer_votes: votes.length,
        },
        retained: {
          business_questions: questions.length,
          business_answers: answers.length,
        },
      };
    });
  }

  /**
   * Everything this module holds about the person, as JSON.
   *
   * Their questions and answers, and nothing about anybody else: an answer
   * they found helpful appears as an id, not as somebody else's words.
   */
  private async exportFor(userId: string): Promise<unknown> {
    const [questions, answers, votes] = await Promise.all([
      this.store.questionsByAuthor(userId),
      this.store.answersByAuthor(userId),
      this.store.votesByUser(userId),
    ]);

    return {
      questions: questions.map((question) => ({
        id: question.id,
        businessId: question.businessId,
        body: question.body,
        status: question.status,
        answerCount: question.answerCount,
        createdAt: question.createdAt.toISOString(),
        editedAt: question.editedAt?.toISOString() ?? null,
      })),
      answers: answers.map((answer) => ({
        id: answer.id,
        questionId: answer.questionId,
        businessId: answer.businessId,
        body: answer.body,
        status: answer.status,
        helpfulCount: answer.helpfulCount,
        createdAt: answer.createdAt.toISOString(),
        editedAt: answer.editedAt?.toISOString() ?? null,
      })),
      helpfulVotes: votes.map((vote) => ({
        answerId: vote.answerId,
        createdAt: vote.createdAt.toISOString(),
      })),
    };
  }
}
