/**
 * `notification_preferences(user_id, category, email, sms, push, inbox,
 * marketing_opt_in)` — the P09 prompt's column list, feature map §32's
 * "per-category email/push/SMS/inbox toggles, marketing opt-in".
 *
 * Keyed by **(user_id, category)**: one row per family per user, so a user who
 * mutes dating pushes keeps their event pushes, which is what a per-category
 * screen means.
 *
 * **Absence is meaningful and is not a row.** A user who has never opened the
 * screen has no rows at all and resolves to `DEFAULT_PREFERENCE` — every channel
 * on, marketing off. Writing six rows at registration would be six writes that
 * say nothing, and would make "the user chose this" indistinguishable from "we
 * guessed this" the day a default changes.
 *
 * There is no foreign key to `users` yet: that table arrives with P10. The
 * migration adds it then; until then the column is a `uuid` with an index, which
 * is what the queries need.
 */

import { Column, Entity, PrimaryColumn, UpdateDateColumn } from 'typeorm';
import type { NotificationCategory } from '@jeiger/contracts';

@Entity({ name: 'notification_preferences' })
export class NotificationPreferenceRow {
  @PrimaryColumn({ name: 'user_id', type: 'uuid' })
  userId!: string;

  /** One of `NOTIFICATION_CATEGORIES`; a CHECK constraint mirrors the enum. */
  @PrimaryColumn({ type: 'text' })
  category!: NotificationCategory;

  @Column({ type: 'boolean', default: true })
  email!: boolean;

  @Column({ type: 'boolean', default: true })
  sms!: boolean;

  @Column({ type: 'boolean', default: true })
  push!: boolean;

  @Column({ type: 'boolean', default: true })
  inbox!: boolean;

  /**
   * Consent, not a preference — which is why it defaults to **false** while the
   * four channels default to true. A transactional message is what the user
   * asked for by using the product; marketing is what they have to opt into
   * (PRD §8 privacy).
   */
  @Column({ name: 'marketing_opt_in', type: 'boolean', default: false })
  marketingOptIn!: boolean;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}
