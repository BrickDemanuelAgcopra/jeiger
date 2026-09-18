/**
 * `dating_visibility` — Snooze and Incognito, one row per dater (P71 ·
 * `DATE-7`; migration `1789005400000`, whose header states the CHECKs).
 */

import { Column, Entity, PrimaryColumn, UpdateDateColumn } from 'typeorm';

@Entity({ name: 'dating_visibility' })
export class DatingVisibilityRow {
  @PrimaryColumn({ name: 'user_id', type: 'uuid' })
  userId!: string;

  /** When the current snooze began; `null` when not snoozed. */
  @Column({ name: 'snoozed_at', type: 'timestamptz', nullable: true })
  snoozedAt!: Date | null;

  /** When it ends; `null` with a `snoozedAt` is indefinite. */
  @Column({ name: 'snooze_until', type: 'timestamptz', nullable: true })
  snoozeUntil!: Date | null;

  /** A `snooze_statuses` catalogue key shown to matches, or none. */
  @Column({ name: 'snooze_status_key', type: 'text', nullable: true })
  snoozeStatusKey!: string | null;

  @Column({ type: 'boolean', default: false })
  incognito!: boolean;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}
