/**
 * Step 4 of PDD §12: the preference and suppression check.
 *
 * The two are one step in the pipeline and two different rules, and the
 * difference is the most consequential decision in this module:
 *
 *  - **Suppression always wins.** A bounce, a complaint or an unsubscribe stops
 *    the message whatever the template says. Continuing to send to a hard-bounced
 *    address or to someone who complained is what gets a sending domain
 *    blocklisted, and it is not a product decision anyone is allowed to override.
 *  - **Preferences win except for a transactional template.** A verification
 *    link the user cannot receive because they muted "account" email makes the
 *    account unverifiable; an OTP is the second factor of a login they are
 *    performing right now. So the seven Account templates — the only ones marked
 *    `transactional` in the catalogue — ignore the category toggle. Everything
 *    else honours it.
 *
 * That asymmetry is recorded as PRD §12 question 14, with the reasoning in
 * `docs/adr/ADR-016-notification-engine.md`.
 *
 * A recipient with **no user id** has no preferences — there is no user to have
 * them — so only suppression applies. That is the invited non-user of `CS-5`,
 * and inventing a default row for them would mean writing preference rows keyed
 * by an email address.
 */

import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Repository } from 'typeorm';
import {
  notificationPreferenceAllows,
  DEFAULT_PREFERENCE,
  NOTIFICATION_CATEGORIES,
  type NotificationCategory,
  type NotificationChannel,
  type NotificationPreference,
} from '@jeiger/contracts';

import { NotificationPreferenceRow } from './entities/notification-preference.entity.js';

/** What a channel decision came out as, and why. */
export type PreferenceVerdict = 'allowed' | 'opted_out';

@Injectable()
export class PreferencesService {
  constructor(
    @InjectRepository(NotificationPreferenceRow)
    private readonly preferences: Repository<NotificationPreferenceRow>,
  ) {}

  /**
   * Every category's preference for one user, defaults filled in.
   *
   * Always six rows, whether or not the user has ever saved anything: the
   * preference screen renders a complete grid, and making the client merge
   * defaults would put the defaults in three clients.
   */
  async forUser(userId: string): Promise<readonly NotificationPreference[]> {
    const stored = await this.preferences.find({ where: { userId } });
    const byCategory = new Map(stored.map((row) => [row.category, row]));

    return NOTIFICATION_CATEGORIES.map((category) => {
      const row = byCategory.get(category);
      return row === undefined
        ? { category, ...DEFAULT_PREFERENCE }
        : {
            category,
            email: row.email,
            sms: row.sms,
            push: row.push,
            inbox: row.inbox,
            marketingOptIn: row.marketingOptIn,
          };
    });
  }

  /** One category's preference, defaults filled in. */
  async forCategory(
    userId: string,
    category: NotificationCategory,
  ): Promise<NotificationPreference> {
    const row = await this.preferences.findOne({ where: { userId, category } });
    return row === null
      ? { category, ...DEFAULT_PREFERENCE }
      : {
          category,
          email: row.email,
          sms: row.sms,
          push: row.push,
          inbox: row.inbox,
          marketingOptIn: row.marketingOptIn,
        };
  }

  /**
   * Does this user accept this channel for this category?
   *
   * @param transactional templates the catalogue marks transactional bypass the
   * toggle; see the header.
   */
  async allows(
    userId: string,
    category: NotificationCategory,
    channel: NotificationChannel,
    transactional: boolean,
  ): Promise<PreferenceVerdict> {
    if (transactional) return 'allowed';
    const preference = await this.forCategory(userId, category);
    // P90d · an opt-in family (marketing) also needs `marketingOptIn`, which
    // defaults off — the rule is the contracts' so the fan-out agrees with it.
    return notificationPreferenceAllows(preference, channel, { category, transactional })
      ? 'allowed'
      : 'opted_out';
  }

  /**
   * Write one category's toggles.
   *
   * An upsert rather than a read-then-write: two devices saving the preference
   * screen at once must not lose one of the changes, and the primary key makes
   * `ON CONFLICT` the whole of the concurrency story.
   */
  async set(userId: string, preference: NotificationPreference): Promise<void> {
    await this.preferences
      .createQueryBuilder()
      .insert()
      .into(NotificationPreferenceRow)
      .values({
        userId,
        category: preference.category,
        email: preference.email,
        sms: preference.sms,
        push: preference.push,
        inbox: preference.inbox,
        marketingOptIn: preference.marketingOptIn,
        // Set explicitly: `@UpdateDateColumn` is populated by `save()`, not by
        // the query builder, so an upsert that relied on it would leave the
        // column at the row's original insert time forever.
        updatedAt: new Date(),
      })
      .orUpdate(
        ['email', 'sms', 'push', 'inbox', 'marketing_opt_in', 'updated_at'],
        ['user_id', 'category'],
      )
      .execute();
  }

  /**
   * Switch every category's channel off — what an unsubscribe link does for a
   * recipient who turns out to have an account.
   *
   * The suppression entry is the authority (it works for a recipient with no
   * account, and it is what the next send checks first); this is what makes the
   * user's own preference screen agree with the choice they made from an email,
   * so they are not told they are subscribed to something that will never arrive.
   */
  async optOutOfChannel(userId: string, channel: NotificationChannel): Promise<void> {
    const existing = await this.preferences.find({ where: { userId } });
    const byCategory = new Map(existing.map((row) => [row.category, row]));

    const rows = NOTIFICATION_CATEGORIES.map((category) => {
      const row = byCategory.get(category);
      const current = row ?? { category, ...DEFAULT_PREFERENCE };
      return {
        userId,
        category,
        email: channel === 'email' ? false : current.email,
        sms: channel === 'sms' ? false : current.sms,
        push: channel === 'push' ? false : current.push,
        inbox: channel === 'inbox' ? false : current.inbox,
        // Unsubscribing from a channel withdraws marketing consent on it too:
        // leaving the flag set would mean that the day the channel is switched
        // back on, marketing resumes without anyone opting in again.
        marketingOptIn: false,
        updatedAt: new Date(),
      };
    });

    await this.preferences
      .createQueryBuilder()
      .insert()
      .into(NotificationPreferenceRow)
      .values(rows)
      .orUpdate(
        ['email', 'sms', 'push', 'inbox', 'marketing_opt_in', 'updated_at'],
        ['user_id', 'category'],
      )
      .execute();
  }

  /** Every stored row for a set of users. For the erasure sweep (AUTH-8). */
  async removeForUsers(userIds: readonly string[]): Promise<number> {
    if (userIds.length === 0) return 0;
    const result = await this.preferences.delete({ userId: In([...userIds]) });
    return result.affected ?? 0;
  }
}
