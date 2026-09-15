/**
 * P50's group discussions and organizer reputation under `AUTH-6` erasure and
 * export (`GRP-4`, `SOC-4`). Its own contributor, beside P42's `group`, so each
 * can be read — and fail — separately.
 *
 * ## Erasure
 *
 * - **What they wrote** loses its words and its author: a published discussion
 *   or reply becomes a `deleted` tombstone so other people's replies keep their
 *   place; a removed one keeps its status and the moderator's reason. Counts are
 *   recomputed. Reported under `retained`.
 * - **Likes, follows and reports they filed** are deleted.
 * - **Moderation they did** keeps its outcome and loses the id.
 * - **Their reputation row** is deleted. The Super Organizer badge is
 *   `user_badges`, which profile's own contributor erases.
 *
 * ## Export
 *
 * Their discussions and replies with the words, what they follow, their
 * reports, and their reputation (score and recognitions).
 */

/* oxlint-disable no-await-in-loop -- one transaction manager is one connection */

import { Injectable, type OnModuleInit } from '@nestjs/common';

import { DataRightsRegistry } from '../../../infra/data-rights/data-rights.registry.js';
import type { ErasureOutcome } from '../../../infra/data-rights/data-rights.types.js';
import { GroupInsightsStore } from '../insights/group-insights.store.js';
import { DiscussionStore } from './discussion.store.js';

@Injectable()
export class DiscussionDataRightsContributor implements OnModuleInit {
  constructor(
    private readonly registry: DataRightsRegistry,
    private readonly store: DiscussionStore,
    private readonly insights: GroupInsightsStore,
  ) {}

  onModuleInit(): void {
    this.registry.register({
      name: 'group-discussions',
      erase: async (userId) => this.erase(userId),
      exportFor: async (userId) => this.exportFor(userId),
    });
  }

  private async erase(userId: string): Promise<ErasureOutcome> {
    return this.store.transaction(async (manager) => {
      const engagement = await this.store.eraseEngagement(userId, manager);
      for (const discussionId of new Set(engagement.likedDiscussions)) {
        await this.store.recountDiscussionLikes(discussionId, manager);
      }
      for (const replyId of new Set(engagement.likedReplies)) {
        await this.store.recountReplyLikes(replyId, manager);
      }
      const authored = await this.store.eraseAuthor(userId, manager);
      for (const discussionId of authored.touched) {
        await this.store.recountDiscussion(discussionId, manager);
      }
      const moderation = await this.store.forgetModerator(userId, manager);
      const reputation = await this.insights.deleteReputation(userId, manager);

      return {
        removed: {
          group_discussion_likes: engagement.likes,
          group_discussion_follows: engagement.follows,
          group_discussion_reports: engagement.reports,
          organizer_reputation: reputation,
        },
        retained: {
          group_discussions_anonymised: authored.discussions,
          group_discussion_replies_anonymised: authored.replies,
          group_discussion_moderation_anonymised: moderation,
        },
      };
    });
  }

  private async exportFor(userId: string): Promise<Record<string, unknown>> {
    const [discussions, replies, follows, reports, reputation] = await Promise.all([
      this.store.authoredDiscussions(userId),
      this.store.authoredReplies(userId),
      this.store.followsBy(userId),
      this.store.reportsBy(userId),
      this.insights.reputationOf(userId),
    ]);
    return {
      discussions: discussions.map((row) => ({
        id: row.id,
        groupId: row.groupId,
        title: row.title,
        body: row.body,
        status: row.status,
        createdAt: row.createdAt.toISOString(),
      })),
      replies: replies.map((row) => ({
        id: row.id,
        discussionId: row.discussionId,
        body: row.body,
        status: row.status,
        createdAt: row.createdAt.toISOString(),
      })),
      follows: follows.map((row) => ({ discussionId: row.discussionId })),
      reports: reports.map((row) => ({
        discussionId: row.discussionId,
        replyId: row.replyId,
        reason: row.reason,
        note: row.note,
        status: row.status,
        createdAt: row.createdAt.toISOString(),
      })),
      reputation:
        reputation === undefined
          ? null
          : {
              score: reputation.score,
              superOrganizer: reputation.superOrganizer,
              featured: reputation.featured,
              computedAt: reputation.computedAt.toISOString(),
            },
    };
  }
}
