/**
 * Blocks and reports — `SOC-1`, feature map §19 ("Block / report users").
 *
 * ## What blocking does, in one transaction
 *
 * Feature map §19 says a block "hides both directions **everywhere** — search,
 * dating, groups, events". Two mechanisms carry that, and both are needed:
 *
 *  1. **The row.** Every module that asks a question at read time asks
 *     `SOCIAL_GRAPH`, which answers from `user_blocks`. Nothing else reads the
 *     table.
 *  2. **The severance.** The friendship and both follows are *deleted* in the
 *     same transaction as the insert, because a block that left a friend-list
 *     entry or a follower count behind would be a block the two people can
 *     still see each other through.
 *
 * The friendship is deleted rather than moved to `removed`, and that is the one
 * decision here worth arguing. `removed` is a state a later request may reopen
 * after the cool-off; a blocked pair must not keep a row with a path back to a
 * friendship neither of them asked for again. Unblocking gives you a stranger,
 * not your friend back — which is what somebody who blocked a person meant.
 *
 * ## Unblocking undoes the block and nothing else
 *
 * It deletes the row. It does not restore the friendship, the follows, or the
 * conversation's visibility in anybody's inbox, because none of those is what
 * "unblock" means.
 *
 * ## Reports are intake, not moderation
 *
 * `TS-1` (P25) owns cases, queues, enforcement and appeals. This files the row
 * and refuses a reason that needs a note without one
 * (`social.report_note_required_for`, which ships requiring one for `other` —
 * a reason that says nothing on its own is a queue item a moderator cannot
 * action).
 *
 * Reporting does **not** block. They are two buttons in every product that has
 * both, because "I want to be left alone" and "somebody should look at this"
 * are different asks and conflating them either over-blocks or under-reports.
 */

import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import type { UserReportReason } from '@jeiger/contracts';

import { FollowStore } from '../follows/follow.store.js';
import { FriendStore } from '../friends/friend.store.js';
import { SocialEvents } from '../social.events.js';
import { BlockStore } from './block.store.js';
import type { UserBlockRow } from '../entities/user-block.entity.js';
import type { UserReportRow } from '../entities/user-report.entity.js';

export class BlockRejectedError extends Error {
  constructor(
    readonly reason: 'self' | 'not_found' | 'note_required',
    message: string,
  ) {
    super(message);
    this.name = 'BlockRejectedError';
  }
}

@Injectable()
export class BlockService {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly store: BlockStore,
    private readonly friends: FriendStore,
    private readonly follows: FollowStore,
    private readonly events: SocialEvents,
  ) {}

  /**
   * Block an account.
   *
   * Idempotent: blocking somebody you have already blocked changes nothing and
   * answers 204. The severance runs again anyway, which costs two `DELETE`s
   * that match no rows and means a block placed while a follow was in flight
   * still ends up consistent.
   */
  async block(blockerId: string, blockedId: string): Promise<void> {
    if (blockerId === blockedId) {
      throw new BlockRejectedError('self', 'You cannot block yourself.');
    }

    await this.dataSource.transaction(async (manager) => {
      await this.store.place(blockerId, blockedId, manager);
      await this.friends.deletePair(blockerId, blockedId, manager);
      await this.follows.unfollowBetweenUsers(blockerId, blockedId, manager);
    });

    // Outside the transaction: announcing a change that then rolled back is the
    // ordering this avoids, and a lost event costs a stale index until the next
    // write rather than a wrong one.
    await this.events.blocked(blockerId, blockedId, true);
  }

  /** Lift a block this account placed. Restores nothing else — see the header. */
  async unblock(blockerId: string, blockedId: string): Promise<void> {
    const removed = await this.store.remove(blockerId, blockedId);
    if (!removed) {
      throw new BlockRejectedError('not_found', 'You have not blocked this account.');
    }
    await this.events.blocked(blockerId, blockedId, false);
  }

  /** This account's own block list. Nobody else can read it. */
  list(blockerId: string): Promise<UserBlockRow[]> {
    return this.store.listPlacedBy(blockerId);
  }

  /**
   * File a report.
   *
   * The note requirement is config (`social.report_note_required_for`) rather
   * than a schema rule, because which reasons need explaining is a moderation
   * decision feature map §31 puts in the Super Admin's hands.
   */
  async report(
    reporterId: string,
    input: {
      reportedUserId: string;
      reason: UserReportReason;
      note?: string | undefined;
      conversationId?: string | undefined;
    },
    noteRequiredFor: readonly string[],
  ): Promise<UserReportRow> {
    if (reporterId === input.reportedUserId) {
      throw new BlockRejectedError('self', 'You cannot report yourself.');
    }
    const note = input.note?.trim() ?? '';
    if (noteRequiredFor.includes(input.reason) && note.length === 0) {
      throw new BlockRejectedError(
        'note_required',
        `A report of "${input.reason}" needs a short explanation.`,
      );
    }

    return this.store.report({
      reporterId,
      reportedUserId: input.reportedUserId,
      conversationId: input.conversationId ?? null,
      reason: input.reason,
      note: note.length === 0 ? null : note,
    });
  }
}
