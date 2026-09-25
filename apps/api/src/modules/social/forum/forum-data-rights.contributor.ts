/* oxlint-disable no-await-in-loop -- every thread whose reply count this
   erasure moved is recomputed one at a time inside one transaction; fanning
   them out would issue concurrent UPDATEs against rows the same transaction
   already holds, which is a deadlock rather than a speed-up. */
/**
 * What the Talk forum erases and exports for one person (`AUTH-6`, `SOC-4`).
 *
 * **Tombstoned, not deleted.** A thread is the root of other people's
 * replies, and a reply is part of a conversation other people wrote into, so
 * both become bodiless `deleted` rows with `author_id` set to null — P50's and
 * Q&A's arrangement. The words and the byline go; the shape of the thread
 * stays. Every thread whose published replies changed is recounted in the
 * same transaction.
 *
 * **A moderator is forgotten, the decision is not.** `removed_by` and
 * `locked_by` lose the person's id; the removal, its reason and the lock stay,
 * because they are about the post rather than about the moderator.
 *
 * There is nothing else to erase: the forum keeps no likes, follows or report
 * queue — a person's reports are trust's rows, erased by trust.
 *
 * Idempotent: a redelivered erasure finds nothing and succeeds.
 */

import { Injectable, type OnModuleInit } from '@nestjs/common';

import { DataRightsRegistry } from '../../../infra/data-rights/data-rights.registry.js';
import type { ErasureOutcome } from '../../../infra/data-rights/data-rights.types.js';
import { ForumStore } from './forum.store.js';

@Injectable()
export class ForumDataRightsContributor implements OnModuleInit {
  constructor(
    private readonly registry: DataRightsRegistry,
    private readonly store: ForumStore,
  ) {}

  onModuleInit(): void {
    this.registry.register({
      name: 'talk_forum',
      erase: async (userId) => this.erase(userId),
      exportFor: async (userId) => this.exportFor(userId),
    });
  }

  private async erase(userId: string): Promise<ErasureOutcome> {
    return this.store.transaction(async (manager) => {
      const authored = await this.store.eraseAuthor(userId, manager);
      for (const threadId of authored.touched) {
        await this.store.recountThread(threadId, manager);
      }
      const moderation = await this.store.forgetModerator(userId, manager);
      return {
        removed: {},
        retained: {
          forum_threads_anonymised: authored.threads,
          forum_replies_anonymised: authored.replies,
          forum_moderation_anonymised: moderation,
        },
      };
    });
  }

  /** Their threads and replies — and nothing somebody else wrote. */
  private async exportFor(userId: string): Promise<Record<string, unknown>> {
    const [threads, replies] = await Promise.all([
      this.store.authoredThreads(userId),
      this.store.authoredReplies(userId),
    ]);
    return {
      threads: threads.map((row) => ({
        id: row.id,
        cityId: row.locationId,
        categoryId: row.categoryId,
        title: row.title,
        body: row.body,
        status: row.status,
        createdAt: row.createdAt.toISOString(),
        editedAt: row.editedAt?.toISOString() ?? null,
      })),
      replies: replies.map((row) => ({
        id: row.id,
        threadId: row.threadId,
        body: row.body,
        status: row.status,
        createdAt: row.createdAt.toISOString(),
        editedAt: row.editedAt?.toISOString() ?? null,
      })),
    };
  }
}
