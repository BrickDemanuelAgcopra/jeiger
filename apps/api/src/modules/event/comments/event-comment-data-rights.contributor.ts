/**
 * P50's event comments under `AUTH-6` erasure and export (`EVT-9`, `SOC-4`).
 *
 * Its own `DataRightsRegistry` contributor, as P49's calendar one is, so the
 * receipt can say what happened to comments separately.
 *
 * ## Erasure
 *
 * - **Comments they wrote** lose their words and their author. A published one
 *   becomes a `deleted` tombstone, so other people's replies keep their place in
 *   the thread; a removed one keeps its status and the moderator's reason. The
 *   parents' reply counts are recomputed. Reported under `retained`: the row
 *   stays, and nothing in it is theirs any more.
 * - **Likes they gave** are deleted and the like counts recomputed.
 * - **Reports they filed** are deleted from the organizer's queue (the Trust &
 *   Safety case is trust's, and its own contributor answers for it).
 * - **Decisions they made** as an organizer keep their outcome and lose the id.
 *
 * ## Export
 *
 * Their comments with the words, their likes, and their reports.
 */

/* oxlint-disable no-await-in-loop -- one transaction manager is one connection */

import { Injectable, type OnModuleInit } from '@nestjs/common';

import { DataRightsRegistry } from '../../../infra/data-rights/data-rights.registry.js';
import type { ErasureOutcome } from '../../../infra/data-rights/data-rights.types.js';
import { EventCommentStore } from './event-comment.store.js';

export interface EventCommentExportSection {
  readonly comments: {
    readonly id: string;
    readonly eventId: string;
    readonly parentId: string | null;
    readonly body: string | null;
    readonly status: string;
    readonly createdAt: string;
  }[];
  readonly likes: { readonly commentId: string; readonly likedAt: string }[];
  readonly reports: {
    readonly commentId: string;
    readonly reason: string;
    readonly note: string | null;
    readonly status: string;
    readonly createdAt: string;
  }[];
}

@Injectable()
export class EventCommentDataRightsContributor implements OnModuleInit {
  constructor(
    private readonly registry: DataRightsRegistry,
    private readonly store: EventCommentStore,
  ) {}

  onModuleInit(): void {
    this.registry.register({
      name: 'event-comments',
      erase: async (userId) => this.erase(userId),
      exportFor: async (userId) => this.exportFor(userId),
    });
  }

  private async erase(userId: string): Promise<ErasureOutcome> {
    return this.store.transaction(async (manager) => {
      const likedComments = await this.store.deleteLikesBy(userId, manager);
      for (const commentId of new Set(likedComments)) {
        await this.store.recountLikes(commentId, manager);
      }
      const reports = await this.store.deleteReportsBy(userId, manager);
      const { changed, parents } = await this.store.anonymiseAuthor(userId, manager);
      for (const parentId of parents) {
        await this.store.recountReplies(parentId, manager);
      }
      const decisions = await this.store.forgetDecider(userId, manager);

      return {
        removed: {
          event_comment_likes: likedComments.length,
          event_comment_reports: reports,
        },
        retained: {
          event_comments_anonymised: changed,
          event_comment_decisions_anonymised: decisions,
        },
      };
    });
  }

  private async exportFor(userId: string): Promise<EventCommentExportSection> {
    const [comments, likes, reports] = await Promise.all([
      this.store.authoredBy(userId),
      this.store.likesBy(userId),
      this.store.reportsBy(userId),
    ]);
    return {
      comments: comments.map((row) => ({
        id: row.id,
        eventId: row.eventId,
        parentId: row.parentId,
        body: row.body,
        status: row.status,
        createdAt: row.createdAt.toISOString(),
      })),
      likes: likes.map((row) => ({
        commentId: row.commentId,
        likedAt: row.createdAt.toISOString(),
      })),
      reports: reports.map((row) => ({
        commentId: row.commentId,
        reason: row.reason,
        note: row.note,
        status: row.status,
        createdAt: row.createdAt.toISOString(),
      })),
    };
  }
}
