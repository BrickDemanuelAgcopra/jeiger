/**
 * `device_tokens` — the push channel's addresses (`NOT-1`, P34 · TASK-034).
 *
 * The migration (`1789002300000-CreateDeviceTokens`) carries the reasoning: why
 * this is a notification row rather than one of `identity`'s `user_devices`,
 * why the token is stored in the clear, and which four properties the database
 * establishes instead of trusting a service to.
 *
 * Two things about this class in particular.
 *
 * **`token` is `select: false`.** Every read in this module except the
 * dispatcher's own wants the row *without* its token — the settings list, the
 * export, the removal — and the one that needs it asks for it explicitly. That
 * makes "does this response contain a live push token?" answerable by looking
 * at the query rather than at the mapping, which is the property a credential-
 * shaped column wants.
 *
 * **`lastSeenAt` is a plain column, not `@UpdateDateColumn`.** It means "the app
 * told us this token still works", which is a registration, not any write: a
 * decorator would also move it when a provider marked the row dead, and the
 * settings screen would then show a device as freshly seen at the moment it
 * stopped receiving.
 */

import { Column, CreateDateColumn, Entity, Index, PrimaryColumn } from 'typeorm';
import type { DeviceDisabledReason, PushPlatform } from '@jeiger/contracts';

@Entity({ name: 'device_tokens' })
// Mirrors the migration's partial index. TypeORM cannot express the `WHERE`, so
// the metadata names the columns and the migration owns the real definition —
// the arrangement every other partial index in this schema uses.
@Index('device_tokens_user_live_idx', ['userId'])
export class DeviceTokenRow {
  /**
   * `@PrimaryColumn` with a database default rather than
   * `@PrimaryGeneratedColumn('uuid')`, for the reason `InboxItemRow` gives:
   * TypeORM's uuid strategy attempts `CREATE EXTENSION` on every connect, and
   * DDL at boot is what ADR-001's migrations-only rule exists to prevent.
   */
  @PrimaryColumn({ type: 'uuid', default: () => 'gen_random_uuid()' })
  id!: string;

  @Column({ name: 'user_id', type: 'uuid' })
  userId!: string;

  /** Plaintext, and deliberately not selected by default. See the header. */
  @Column({ type: 'text', select: false })
  token!: string;

  /** Lower-case hex SHA-256. Unique across the table — not per user. */
  @Column({ name: 'token_hash', type: 'text' })
  tokenHash!: string;

  @Column({ type: 'text' })
  platform!: PushPlatform;

  @Column({ name: 'device_name', type: 'text', nullable: true })
  deviceName!: string | null;

  @Column({ name: 'app_version', type: 'text', nullable: true })
  appVersion!: string | null;

  /** BCP-47, as the phone reports it. What the dispatcher localises a push to. */
  @Column({ type: 'text', nullable: true })
  locale!: string | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @Column({ name: 'last_seen_at', type: 'timestamptz', default: () => 'now()' })
  lastSeenAt!: Date;

  @Column({ name: 'disabled_at', type: 'timestamptz', nullable: true })
  disabledAt!: Date | null;

  @Column({ name: 'disabled_reason', type: 'text', nullable: true })
  disabledReason!: DeviceDisabledReason | null;
}
