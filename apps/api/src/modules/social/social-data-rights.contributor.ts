/**
 * What the social graph and messaging erase and export for one person
 * (`AUTH-6`, `SOC-1`).
 *
 * Six kinds of row carry an account id, and they do not all mean the same
 * thing when the person asks to be forgotten:
 *
 *  1. **Friendships they are part of.** Deleted, both directions of the pair.
 *     A friendship is a relationship between two accounts and leaving it would
 *     leave a record of who this person knew.
 *  2. **Follows they made, and follows *of* them.** Both halves. "Who this
 *     account was interested in" and "who was interested in this account" are
 *     both personal data about them.
 *  3. **Blocks they placed, and blocks placed on them.** Both, and the second
 *     is the awkward one: somebody else's decision to block this person is that
 *     other person's data too. It goes anyway, because the row is keyed by an
 *     account that is about to stop existing and a block against an id nothing
 *     resolves protects nobody.
 *  4. **Reports they filed.** Deleted — a report carries `reporter_id`, and
 *     leaving it would leave a record of who complained about what. Reports
 *     *about* them are **kept**: they are somebody else's account of what
 *     happened, they are the evidence a `TS-1` case rests on, and the reported
 *     account id is about to point at nothing.
 *  5. **Their participation in conversations.** The participant row and the
 *     read state go. The **conversation does not** — a two-person thread is two
 *     people's correspondence, and erasing one account must not delete the
 *     other person's copy of what they were told. That is the position
 *     `CollectionDataRightsContributor` takes towards a collaborative list, and
 *     it is the same trade.
 *  6. **The messages they sent.** Deleted from both Cassandra tables, which is
 *     what `messages_by_user` exists for: the thread's partition key is the
 *     *conversation*, so without the by-sender index a person's messages would
 *     survive an erasure silently. The thread keeps the shape of the exchange
 *     and loses this person's words.
 *
 * A conversation nobody is left in is deleted outright, because a thread with
 * no participants is a row nothing can ever open.
 *
 * Idempotent throughout: a redelivered erasure finds nothing and succeeds,
 * which is what `ErasureService`'s retry needs.
 */

import { Injectable, type OnModuleInit } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';

import { DataRightsRegistry } from '../../infra/data-rights/data-rights.registry.js';
import type { ErasureOutcome } from '../../infra/data-rights/data-rights.types.js';
import { BlockStore } from './blocks/block.store.js';
import { FollowStore } from './follows/follow.store.js';
import { FriendStore } from './friends/friend.store.js';
import { ConversationStore } from './messaging/conversation.store.js';
import { MessageStore } from './messaging/message.store.js';

/** How many `messages_by_user` rows one erasure page walks. */
const ERASURE_PAGE_SIZE = 500;

@Injectable()
export class SocialDataRightsContributor implements OnModuleInit {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly registry: DataRightsRegistry,
    private readonly friends: FriendStore,
    private readonly follows: FollowStore,
    private readonly blocks: BlockStore,
    private readonly conversations: ConversationStore,
    private readonly messages: MessageStore,
  ) {}

  onModuleInit(): void {
    this.registry.register({
      name: 'social',
      erase: async (userId) => this.erase(userId),
      exportFor: async (userId) => this.exportFor(userId),
    });
  }

  private async erase(userId: string): Promise<ErasureOutcome> {
    /*
     * Cassandra first, PostgreSQL last — the ordering `ErasureService` uses
     * across stores, for its reason: a failure has to leave an account that is
     * still findable rather than one whose relational rows are gone and whose
     * messages are not.
     */
    const messages = await this.messages.eraseMessagesFrom(userId, ERASURE_PAGE_SIZE);
    await this.messages.eraseTimelineFor(userId);

    const relational = await this.dataSource.transaction(async (manager) => {
      const orphans = await this.conversations.orphanedFor(userId, manager);
      const participants = await this.conversations.eraseParticipationFor(userId, manager);
      const conversations = await this.conversations.deleteMany(orphans, manager);

      const friendships = await this.friends.eraseFor(userId, manager);
      const follows = await this.follows.eraseFor(userId, manager);
      /*
       * Both directions of a block, and only the reports this person *filed*.
       * Reports about them stay: they are somebody else's account of what
       * happened and the evidence a `TS-1` case rests on. Raw statements
       * because both are `OR`-ed across two columns, which the repository API
       * cannot express in one delete; the counts are not needed, because the
       * total this returns is a log line rather than a receipt.
       */
      await manager.query(`DELETE FROM user_blocks WHERE blocker_id = $1 OR blocked_id = $1`, [
        userId,
      ]);
      await manager.query(`DELETE FROM user_reports WHERE reporter_id = $1`, [userId]);

      return { participants, conversations, friendships, follows };
    });

    /*
     * Counted per table rather than as one number, because that is what the
     * `AUTH-6` receipt says back to the person: "your messages, your
     * friendships, your follows". `messages` is the Cassandra count and the
     * rest are PostgreSQL — `ErasureOutcome.removed` is keyed by store slice
     * for exactly this reason.
     */
    return { removed: { messages, ...relational } };
  }

  /**
   * Everything this module holds about the person, as JSON.
   *
   * Their friendships, follows, blocks, reports and **their own messages** —
   * and nothing about anybody else. A conversation appears as its id, its kind
   * and the messages this person wrote in it; the other side's words are the
   * other side's data, and an export that included them would be a way to
   * obtain somebody else's correspondence by asking for your own.
   */
  private async exportFor(userId: string): Promise<unknown> {
    const [friendships, follows, blocks, conversationIds, sent] = await Promise.all([
      this.friends.rowsFor(userId),
      this.follows.rowsFor(userId),
      this.blocks.listPlacedBy(userId),
      this.conversations.conversationIdsFor(userId, { includeLeft: true }),
      this.messages.sentBy(userId, 10_000),
    ]);

    const messages = await Promise.all(
      sent.map(async (entry) => {
        const message = await this.messages.findOne(
          entry.conversationId,
          entry.bucket,
          entry.sentAt,
          entry.messageId,
        );
        return message === null
          ? null
          : {
              conversationId: message.conversationId,
              sentAt: message.sentAt.toISOString(),
              kind: message.kind,
              body: message.body,
              attachmentIds: message.attachmentIds,
              deletedAt: message.deletedAt?.toISOString() ?? null,
            };
      }),
    );

    return {
      friendships: friendships.map((row) => ({
        // The other account, whichever side of the normalised pair it is on.
        userId: row.userLowId === userId ? row.userHighId : row.userLowId,
        state: row.state,
        requestedByYou: row.requestedBy === userId,
        requestedAt: row.requestedAt.toISOString(),
        respondedAt: row.respondedAt?.toISOString() ?? null,
      })),
      follows: follows.map((row) => ({
        direction: row.followerId === userId ? 'following' : 'follower',
        targetType: row.targetType,
        targetId: row.targetId,
        followedAt: row.createdAt.toISOString(),
      })),
      blocks: blocks.map((row) => ({
        blockedUserId: row.blockedId,
        blockedAt: row.createdAt.toISOString(),
      })),
      conversationIds,
      messages: messages.filter((message) => message !== null),
    };
  }
}
