/**
 * `inbox_items` — the in-app inbox `NOT-1` calls the fourth channel.
 *
 * PostgreSQL rather than Cassandra, unlike `notification_log` next to it, and
 * the split is deliberate. The log is append-only time series nobody mutates;
 * an inbox item is mutable state a user reads, marks read and expects to see
 * consistently on two devices — a read receipt is a read-modify-write, and
 * PDD §5.1 puts transactional truth in PostgreSQL.
 *
 * `(user_id, created_at DESC)` is the only access path: the inbox screen, newest
 * first, plus an unread count. The index in the migration matches it exactly.
 *
 * The rendered `title` and `body` are stored rather than the template key plus
 * its variables. An inbox item is a record of what the user was actually shown:
 * re-rendering it later against an edited template would silently rewrite
 * history, and against a *deleted* template would empty the inbox.
 */

import { Column, CreateDateColumn, Entity, Index, PrimaryColumn } from 'typeorm';
import type { NotificationCategory } from '@jeiger/contracts';

@Entity({ name: 'inbox_items' })
@Index('inbox_items_user_created_idx', ['userId', 'createdAt'])
export class InboxItemRow {
  /**
   * `@PrimaryColumn` with an explicit database default rather than
   * `@PrimaryGeneratedColumn('uuid')`, for the reason `AdminAudit` gives:
   * TypeORM's uuid strategy runs `CREATE EXTENSION "uuid-ossp"` on every
   * connect, and an application that attempts DDL at boot is what ADR-001's
   * migrations-only rule exists to prevent. `gen_random_uuid()` is core
   * PostgreSQL since 13.
   */
  @PrimaryColumn({ type: 'uuid', default: () => 'gen_random_uuid()' })
  id!: string;

  @Column({ name: 'user_id', type: 'uuid' })
  userId!: string;

  /** Provenance, and what the "mute this kind" action in the UI acts on. */
  @Column({ name: 'template_key', type: 'text' })
  templateKey!: string;

  /** Denormalised from the template so the inbox can group without a join. */
  @Column({ type: 'text' })
  category!: NotificationCategory;

  @Column({ type: 'text' })
  title!: string;

  @Column({ type: 'text' })
  body!: string;

  /** `https://jeiger.com/…`, rendered at send time; `null` when there is none. */
  @Column({ name: 'link_web', type: 'text', nullable: true })
  linkWeb!: string | null;

  /** `jeiger://…` — the same destination on mobile. */
  @Column({ name: 'link_app', type: 'text', nullable: true })
  linkApp!: string | null;

  /**
   * The notification this item belongs to, so one trigger's inbox item, email
   * and push can be correlated in `notification_log` — and so a redelivered job
   * updates the row it already wrote instead of adding a second one.
   */
  @Column({ name: 'notification_id', type: 'uuid' })
  notificationId!: string;

  @Column({ name: 'read_at', type: 'timestamptz', nullable: true })
  readAt!: Date | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;
}
