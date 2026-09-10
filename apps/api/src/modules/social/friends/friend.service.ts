/**
 * Friends — `SOC-1`, feature map §19 row 1.
 *
 * "request/accept/decline/remove, list, friends' event activity, nearby
 * discovery, privacy, disable", and each of those clauses lands somewhere
 * specific:
 *
 * - **request/accept/decline/remove** is the state machine in
 *   `@jeiger/contracts` (`FRIENDSHIP_TRANSITIONS`), applied here under a row
 *   lock. The table is stated as data rather than as `if`s because the web and
 *   mobile clients render their buttons from the same table, and two
 *   hand-maintained copies of a state machine diverge.
 * - **disable** is the `friends_enabled` feature flag, checked on every entry
 *   point. P08 catalogued that flag for exactly the sentence "§19 lists
 *   'disable' as an administrator control".
 * - **privacy** is two things: a block refuses everything in both directions,
 *   and the friend *list* is only ever this account's own — there is no "show
 *   me their friends" endpoint, because no document asks for one and a social
 *   graph published by default is not a privacy setting anybody chose.
 * - **friends' event activity** is `FriendActivityRegistry`, empty until P43
 *   registers the `event` module into it.
 * - **nearby discovery** is `PEOPLE_DISCOVERY`, a port `modules/profile`
 *   exports, because who is near whom is a profile fact and this module may not
 *   read `profiles`.
 *
 * ## Every refusal is the same 404 when a block is involved
 *
 * Requesting somebody who blocked you answers exactly like requesting an id
 * that was never real. A distinct 403 would confirm the account exists *and*
 * that it blocked you, which is the one thing a block has to keep quiet about.
 * The `CollectionService` argument, one module along.
 *
 * ## Two ceilings, and they are not the same ceiling
 *
 * `social.friends_max` bounds accepted friendships — a plan-scoped number, so
 * a tier can differ without a `FeatureKey`. `social.friend_requests_pending_max`
 * bounds *outstanding requests*, which is the anti-spam half: an account that
 * has asked five hundred strangers and been answered by none is the shape this
 * refuses.
 */

import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, type EntityManager } from 'typeorm';
import {
  isFriendshipTransitionAllowed,
  type ConfigContext,
  type FriendActivity,
  type FriendshipState,
} from '@jeiger/contracts';

import { FlagsService } from '../../flags/flags.service.js';
import type { FlagContext } from '@jeiger/contracts';
import { BlockStore } from '../blocks/block.store.js';
import { MessagingRulesService } from '../messaging/messaging-rules.service.js';
import { FriendActivityRegistry } from './friend-activity.registry.js';
import { FriendStore, type FriendView } from './friend.store.js';
import type { FriendshipRow } from '../entities/friendship.entity.js';

/** A refusal the controller turns into a status code. */
export class FriendRejectedError extends Error {
  constructor(
    readonly reason:
      | 'not_found'
      | 'disabled'
      | 'self'
      | 'exists'
      | 'not_pending'
      | 'cooloff'
      | 'friends_max'
      | 'pending_max'
      | 'invalid_transition',
    message: string,
  ) {
    super(message);
    this.name = 'FriendRejectedError';
  }
}

/** What every entry point needs to resolve flags and plan-scoped config. */
export interface SocialContext {
  readonly flags: FlagContext;
  readonly config: ConfigContext;
}

@Injectable()
export class FriendService {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly store: FriendStore,
    private readonly blocks: BlockStore,
    private readonly rules: MessagingRulesService,
    private readonly flagsService: FlagsService,
    private readonly activity: FriendActivityRegistry,
  ) {}

  /**
   * Friends are off for this caller.
   *
   * Thrown rather than returned, because every one of the entry points below
   * has to ask and none of them has anything sensible to do with a `false`.
   *
   * Public, because `/friends/nearby` is governed by the same flag and is
   * assembled in the controller from two other services — so it has to be able
   * to ask the question directly rather than by making a list call it discards.
   */
  async assertEnabled(context: SocialContext): Promise<void> {
    if (!(await this.flagsService.isOn('friends_enabled', context.flags))) {
      throw new FriendRejectedError('disabled', 'Friends are not available.');
    }
  }

  /**
   * Ask to be somebody's friend.
   *
   * The whole of the interesting path is in one transaction with a row lock,
   * because "is there already a row, and may it move to pending" is a
   * read-modify-write and two clients can hold the same answer at once.
   */
  async request(
    requesterId: string,
    targetId: string,
    context: SocialContext,
  ): Promise<FriendshipState> {
    await this.assertEnabled(context);
    if (requesterId === targetId) {
      throw new FriendRejectedError('self', 'You cannot befriend yourself.');
    }
    if (await this.blocks.existsBetween(requesterId, targetId)) {
      // Deliberately indistinguishable from an id that never existed.
      throw new FriendRejectedError('not_found', 'No such account.');
    }

    const [friendsMax, pendingMax, cooloffHours] = await Promise.all([
      this.rules.friendsMax(context.config),
      this.rules.pendingRequestsMax(context.config),
      this.rules.friendRequestCooloffHours(context.config),
    ]);

    return this.dataSource.transaction(async (manager) => {
      const existing = await this.store.findForUpdate(requesterId, targetId, manager);
      const now = new Date();

      if (existing !== null) {
        if (existing.state === 'accepted') {
          throw new FriendRejectedError('exists', 'You are already friends.');
        }
        if (existing.state === 'pending') {
          /*
           * Somebody asked already. If it was *them*, this request is an
           * acceptance in everything but name — the person has looked at the
           * other's request and asked back — so it is treated as one. Refusing
           * with "they already asked you" would be technically true and useless.
           */
          if (existing.requestedBy === targetId) {
            await this.store.setState(requesterId, targetId, 'accepted', now, manager);
            return 'accepted';
          }
          throw new FriendRejectedError('exists', 'You have already asked.');
        }
        if (!isFriendshipTransitionAllowed(existing.state, 'pending')) {
          throw new FriendRejectedError(
            'invalid_transition',
            `A ${existing.state} friendship cannot be reopened.`,
          );
        }
        if (existing.state === 'declined' && existing.requestedBy === requesterId) {
          // The cool-off applies to the person who was turned down, not to the
          // person who did the turning down: being declined and then asking
          // back is the loop the setting exists to slow.
          const readyAt = new Date(
            (existing.respondedAt ?? existing.requestedAt).getTime() + cooloffHours * 3_600_000,
          );
          if (now < readyAt) {
            throw new FriendRejectedError(
              'cooloff',
              `You can ask again after ${readyAt.toISOString()}.`,
            );
          }
        }
      }

      const [accepted, pending] = await Promise.all([
        this.store.countAccepted(requesterId),
        this.store.countOutgoingPending(requesterId),
      ]);
      if (accepted >= friendsMax) {
        throw new FriendRejectedError('friends_max', `You can hold at most ${friendsMax} friends.`);
      }
      if (pending >= pendingMax) {
        throw new FriendRejectedError(
          'pending_max',
          `You already have ${pendingMax} requests waiting for an answer.`,
        );
      }

      await this.store.request(requesterId, targetId, now, manager);
      return 'pending';
    });
  }

  /** Accept a request somebody else opened. */
  async accept(userId: string, otherId: string, context: SocialContext): Promise<void> {
    await this.assertEnabled(context);
    const friendsMax = await this.rules.friendsMax(context.config);

    await this.dataSource.transaction(async (manager) => {
      const row = await this.requirePending(userId, otherId, manager);
      if (row.requestedBy === userId) {
        throw new FriendRejectedError('not_pending', 'You cannot accept your own request.');
      }
      if ((await this.store.countAccepted(userId)) >= friendsMax) {
        throw new FriendRejectedError('friends_max', `You can hold at most ${friendsMax} friends.`);
      }
      await this.store.setState(userId, otherId, 'accepted', new Date(), manager);
    });
  }

  /** Turn a request down. The row stays, so the cool-off has something to measure. */
  async decline(userId: string, otherId: string, context: SocialContext): Promise<void> {
    await this.assertEnabled(context);
    await this.dataSource.transaction(async (manager) => {
      const row = await this.requirePending(userId, otherId, manager);
      if (row.requestedBy === userId) {
        // Withdrawing your own request is `remove`, not `decline` — the row goes
        // to `removed` rather than `declined`, so the cool-off does not apply to
        // somebody who simply changed their mind.
        await this.store.setState(userId, otherId, 'removed', new Date(), manager);
        return;
      }
      await this.store.setState(userId, otherId, 'declined', new Date(), manager);
    });
  }

  /** Unfriend, or withdraw a request. Either side may, at any time. */
  async remove(userId: string, otherId: string, context: SocialContext): Promise<void> {
    await this.assertEnabled(context);
    await this.dataSource.transaction(async (manager) => {
      const row = await this.store.findForUpdate(userId, otherId, manager);
      if (row === null || row.state === 'removed') {
        throw new FriendRejectedError('not_found', 'You are not connected to this account.');
      }
      if (!isFriendshipTransitionAllowed(row.state, 'removed')) {
        throw new FriendRejectedError(
          'invalid_transition',
          `A ${row.state} friendship cannot be removed.`,
        );
      }
      await this.store.setState(userId, otherId, 'removed', new Date(), manager);
    });
  }

  async list(
    userId: string,
    state: FriendshipState,
    page: { limit: number; offset: number },
    context: SocialContext,
  ): Promise<{ items: FriendView[]; total: number }> {
    await this.assertEnabled(context);
    return this.store.list(userId, state, page.limit, page.offset);
  }

  async pending(
    userId: string,
    direction: 'incoming' | 'outgoing',
    page: { limit: number; offset: number },
    context: SocialContext,
  ): Promise<{ items: FriendView[]; total: number }> {
    await this.assertEnabled(context);
    return this.store.pending(userId, direction, page.limit, page.offset);
  }

  /** Used by `SOCIAL_GRAPH` and by the DM-control check. Never flag-gated. */
  areFriends(a: string, b: string): Promise<boolean> {
    return this.store.areFriends(a, b);
  }

  /**
   * The row for a pair that must currently be `pending`.
   *
   * Both `accept` and `decline` need exactly this, under the same lock, and a
   * pair with no row is deliberately the same 404 as a pair whose request has
   * already been answered — a client that raced itself should see "there is
   * nothing to answer", not a distinction it cannot act on.
   */
  private async requirePending(
    userId: string,
    otherId: string,
    manager: EntityManager,
  ): Promise<FriendshipRow> {
    const row = await this.store.findForUpdate(userId, otherId, manager);
    if (row === null || row.state !== 'pending') {
      throw new FriendRejectedError('not_pending', 'There is no request waiting.');
    }
    return row;
  }

  /**
   * What this account's friends have been doing (§19, "friends' event
   * activity").
   *
   * Answers `[]` until a module registers into `FriendActivityRegistry`, which
   * is P43's `event` module. That is the honest answer rather than a
   * placeholder: `claimed()` says whether anything can contribute, so the
   * emptiness is a fact a test and an operator can both check.
   */
  async activityOfFriends(
    userId: string,
    limit: number,
    context: SocialContext,
  ): Promise<readonly FriendActivity[]> {
    await this.assertEnabled(context);
    const friendIds = await this.store.friendIds(userId);
    if (friendIds.length === 0) return [];
    return this.activity.collect(friendIds, limit);
  }
}
