/**
 * `AUTH-6` for this module's tables: erase and export `dating_preferences`
 * (P65) and `dating_swipes` with its Cassandra history (P66). Registered in
 * `onModuleInit`, in every process that imports `DatingModule` — a module
 * absent from `api-worker.module.ts` is a module whose rows survive an
 * erasure, silently.
 *
 * ## Erasure is two-sided, and Cassandra goes first
 *
 * A swipe names two people, so the rows that mention an erased account sit in
 * *other* people's partitions. Cassandra deletes only by full primary key, and
 * `swipes_by_target` is what makes those rows findable (the migration's
 * argument, the `product_actions_by_user` precedent). The order, from
 * `ProductDataRightsContributor`: the twin rows in other partitions first, in
 * bounded batches; the person's own two partitions last, so a half-failed run
 * retries against rows that are still indexed rather than orphaned. Cassandra
 * before PostgreSQL, the `ErasureService` order: a failure leaves an account
 * that is still findable.
 *
 * ## Export is one-sided
 *
 * The person's own swipes and their own history — never who swiped on them.
 * "Who liked me" is Liked You, which feature map §15 sells blurred to Free
 * (`dating.liked_you.full`), and a data export that listed it would be the
 * paywall's back door.
 */

import { Injectable, type OnModuleInit } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';

import { CassandraService } from '../../infra/cassandra/cassandra.service.js';
import { DataRightsRegistry } from '../../infra/data-rights/data-rights.registry.js';
import type { ErasureOutcome } from '../../infra/data-rights/data-rights.types.js';
import { DatingPreferencesRow } from './preferences/dating-preferences.entity.js';
import { toPreferences } from './preferences/dating-preferences.store.js';
import { InstantMatchStore } from './instant-match/instant-match.store.js';
import { MatchStore } from './matches/match.store.js';
import { SwipeLogService } from './swipes/swipe-log.service.js';
import { SwipeStore } from './swipes/swipe.store.js';
import { DatingConsumablesStore } from './consumables/dating-consumables.store.js';
import { DateShareStore } from './share-date/date-share.store.js';
import { DatingVisibilityStore } from './visibility/dating-visibility.store.js';

/** Rows deleted per statement batch. Bounded so one batch cannot time out. */
const DELETE_BATCH = 50;

@Injectable()
export class DatingDataRightsContributor implements OnModuleInit {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly cassandra: CassandraService,
    private readonly registry: DataRightsRegistry,
    private readonly swipes: SwipeStore,
    private readonly history: SwipeLogService,
    private readonly matches: MatchStore,
    private readonly instantMatch: InstantMatchStore,
    private readonly consumables: DatingConsumablesStore,
    private readonly shares: DateShareStore,
    private readonly visibility: DatingVisibilityStore,
  ) {}

  onModuleInit(): void {
    this.registry.register({
      name: 'dating',
      erase: async (userId) => this.erase(userId),
      exportFor: async (userId) => this.exportFor(userId),
    });
  }

  private async erase(userId: string): Promise<ErasureOutcome> {
    const history = await this.eraseHistory(userId);

    const swipes = await this.swipes.eraseFor(userId);
    // P67. The match is both people's relation, and an id whose `users` row is
    // gone resolves to nobody; the chat is `modules/social`'s to erase.
    const matches = await this.matches.eraseFor(userId);
    // P68. A Note or SuperSwipe names two people like the swipe it rode on:
    // both seats go, with the person's Spotlight windows and Discover sets.
    const consumables = await this.consumables.eraseFor(userId);
    // P69. The Share Date links the person minted, and the contacts they named.
    const shares = await this.shares.eraseFor(userId);
    // P87c. Every Instant Match code this person showed and every one they
    // scanned — both deleted, the way a `matches` row goes when either party
    // does (an unspent leftover would let a copied code work again).
    const datingCodes = await this.instantMatch.eraseFor(userId);
    // P71. Snooze and Incognito.
    const visibility = await this.visibility.deleteFor(userId);
    const preferences = await this.dataSource
      .getRepository(DatingPreferencesRow)
      .delete({ userId });

    return {
      removed: {
        ...history,
        dating_swipes: swipes.asActor + swipes.asTarget,
        matches,
        ...consumables,
        date_shares: shares.shares,
        date_share_contacts: shares.contacts,
        dating_preferences: preferences.affected ?? 0,
        event_dating_codes: datingCodes,
        dating_visibility: visibility,
      },
    };
  }

  /**
   * The Cassandra half. Four steps, in this order: the rows in *other*
   * people's `swipe_actions` partitions that name this person (found through
   * `swipes_by_target`); the rows in other people's `swipes_by_target`
   * partitions that this person wrote (found through `swipe_actions`); then
   * the person's own two partitions. Counted first, because a Cassandra
   * `DELETE` reports nothing and the receipt must say a number.
   */
  private async eraseHistory(
    userId: string,
  ): Promise<{ swipe_actions: number; swipes_by_target: number }> {
    const core = this.cassandra.for('core');

    const namingMe = await core.rows(
      `SELECT ts, action_id, actor_id FROM swipes_by_target WHERE target_id = ?`,
      [userId],
    );
    for (let index = 0; index < namingMe.length; index += DELETE_BATCH) {
      const slice = namingMe.slice(index, index + DELETE_BATCH);
      // oxlint-disable-next-line no-await-in-loop -- batches are deliberately sequential
      await core.batch(
        slice.map((entry) => ({
          query: `DELETE FROM swipe_actions WHERE actor_id = ? AND ts = ? AND action_id = ?`,
          params: [entry.get('actor_id'), entry.get('ts'), entry.get('action_id')],
        })),
      );
    }

    const mine = await core.rows(
      `SELECT ts, action_id, target_id FROM swipe_actions WHERE actor_id = ?`,
      [userId],
    );
    for (let index = 0; index < mine.length; index += DELETE_BATCH) {
      const slice = mine.slice(index, index + DELETE_BATCH);
      // oxlint-disable-next-line no-await-in-loop -- batches are deliberately sequential
      await core.batch(
        slice.map((entry) => ({
          query: `DELETE FROM swipes_by_target WHERE target_id = ? AND ts = ? AND action_id = ?`,
          params: [entry.get('target_id'), entry.get('ts'), entry.get('action_id')],
        })),
      );
    }

    // The person's own partitions last — see the header.
    await core.execute(`DELETE FROM swipe_actions WHERE actor_id = ?`, [userId]);
    await core.execute(`DELETE FROM swipes_by_target WHERE target_id = ?`, [userId]);

    return {
      swipe_actions: mine.length + namingMe.length,
      swipes_by_target: mine.length + namingMe.length,
    };
  }

  /** The saved filters (or `null`), the person's own swipes, and their own history. */
  private async exportFor(userId: string): Promise<unknown> {
    const [
      row,
      swipes,
      history,
      matches,
      consumables,
      shares,
      verificationRequests,
      visibility,
      datingCodes,
    ] = await Promise.all([
      this.dataSource.getRepository(DatingPreferencesRow).findOne({ where: { userId } }),
      this.swipes.exportFor(userId),
      this.history.historyOf(userId),
      this.matches.exportFor(userId),
      this.consumables.exportFor(userId),
      this.shares.exportFor(userId),
      this.matches.verificationRequestsFor(userId),
      this.visibility.find(userId),
      this.instantMatch.exportFor(userId),
    ]);
    return {
      preferences:
        row === null ? null : { ...toPreferences(row), updatedAt: row.updatedAt.toISOString() },
      swipes: swipes.map((swipe) => ({
        targetId: swipe.targetId,
        action: swipe.action,
        at: swipe.createdAt.toISOString(),
        undoneAt: swipe.undoneAt === null ? null : swipe.undoneAt.toISOString(),
      })),
      history,
      // P67. The person's own side of each match: ids, status and instants —
      // never the other person's rule inputs, which are theirs.
      matches: matches.map((match) => ({
        id: match.id,
        otherUserId: match.userA === userId ? match.userB : match.userA,
        status: match.status,
        youMoveFirst: match.firstMover === userId,
        firstMessageAt: match.firstMessageAt === null ? null : match.firstMessageAt.toISOString(),
        expiresAt: match.expiresAt.toISOString(),
        extendCount: match.extendCount,
        rematchCount: match.rematchCount,
        unmatchedByYou: match.unmatchedBy === userId,
        // P87c. How it was made, and — for a scan — which event.
        origin: match.origin,
        originEventId: match.originEventId,
        createdAt: match.createdAt.toISOString(),
      })),
      // P87c. The Instant Match codes this person showed, and whether each was
      // scanned. Never who scanned it: that is the match above.
      datingCodes,
      // P68. The SuperSwipes and Notes the person sent, and their Spotlights.
      ...consumables,
      // P70. "Ask match to verify", asked or received. Erased with the match (FK cascade).
      verificationRequests,
      // P71. Snooze (with its Away status) and Incognito, as stored.
      visibility: {
        snoozedAt: visibility.snoozedAt === null ? null : visibility.snoozedAt.toISOString(),
        snoozeUntil: visibility.snoozeUntil === null ? null : visibility.snoozeUntil.toISOString(),
        snoozeStatusKey: visibility.snoozeStatusKey,
        incognito: visibility.incognito,
      },
      // P69. Share Date links: never the hash (it is a credential's fingerprint),
      // and each contact by name and channel.
      dateShares: shares.map(({ share, contacts }) => ({
        id: share.id,
        eventId: share.eventId,
        createdAt: share.createdAt.toISOString(),
        revokedAt: share.revokedAt === null ? null : share.revokedAt.toISOString(),
        viewCount: share.viewCount,
        contacts: contacts.map((contact) => ({
          name: contact.name,
          channel: contact.emailEncrypted === null ? 'sms' : 'email',
        })),
      })),
    };
  }
}
