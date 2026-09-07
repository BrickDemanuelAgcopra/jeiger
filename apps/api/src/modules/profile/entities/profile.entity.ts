/**
 * `profiles` — PDD §5.2, and for now only its `dating_enabled` column
 * (`AUTH-5`).
 *
 * PDD §5.2 writes the row as
 * `profiles(user_id PK, display_name, bio, home_location_id, language,
 * dating_enabled, completion_pct)`. Five of those seven belong to P18 ·
 * TASK-018, which owns the profile proper; they are not declared here because a
 * column nothing reads is a column that acquires a meaning by accident, and
 * `home_location_id` would need a foreign key onto a `locations` table P15 has
 * not built yet.
 *
 * **`user_id` is the primary key, not a surrogate.** One profile per account,
 * enforced by the database rather than by whichever service happens to insert
 * — which matters because the row is created lazily, on the first Date Mode
 * write, and two concurrent requests would otherwise make two profiles.
 *
 * **There is no `dating_enabled_at`/`dating_disabled_at` pair.** One
 * `dating_changed_at` says when the current state began, which is the only
 * question a settings screen or a support agent asks; the *history* of a toggle
 * is `user.mode_changed` on the event bus and, from P12, the user audit trail —
 * neither of which a mutable column can substitute for.
 */

import { Column, CreateDateColumn, Entity, PrimaryColumn, UpdateDateColumn } from 'typeorm';

@Entity({ name: 'profiles' })
export class Profile {
  @PrimaryColumn({ name: 'user_id', type: 'uuid' })
  userId!: string;

  /** Date Mode (`AUTH-5`). Off until a verified phone lets it be turned on. */
  @Column({ name: 'dating_enabled', type: 'boolean', default: false })
  datingEnabled!: boolean;

  /** When the current value of `dating_enabled` was set. Null if never touched. */
  @Column({ name: 'dating_changed_at', type: 'timestamptz', nullable: true })
  datingChangedAt!: Date | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}
