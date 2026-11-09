/**
 * The four tables that hang off `events` (`EVT-5`, `EVT-6`, `EVT-3`, `EVT-1`).
 *
 * In one file because each is a handful of columns whose meaning is the parent
 * row's, and four files of twenty lines would scatter one aggregate. The
 * invariants are the migration's; see `CreateEventTables`.
 */

import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryColumn,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';
import type { EventHostRole, EventParticipantStatus, EventType } from '@jeiger/contracts';

/** `event_themes` — a registered product at a position (`EVT-5`). */
@Entity({ name: 'event_themes' })
export class EventThemeRow {
  @PrimaryColumn({ name: 'event_id', type: 'uuid' })
  eventId!: string;

  @PrimaryColumn({ name: 'product_id', type: 'uuid' })
  productId!: string;

  @Column({ type: 'int' })
  position!: number;

  /** TASK-230 (PRD §12 q1343): how many of the product the event needs, 1..999. */
  @Column({ type: 'smallint', default: 1 })
  quantity!: number;
}

/**
 * `event_participants` — PDD §5.2, `EVT-6`.
 *
 * **Email and phone are never plaintext here.** Each is a `CONTACT_VAULT`
 * envelope with its blind index beside it, and neither index is ever put into a
 * response: it is the same keyed HMAC `users.email_index` uses, which makes it
 * an account lookup key.
 */
@Entity({ name: 'event_participants' })
export class EventParticipantRow {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'event_id', type: 'uuid' })
  eventId!: string;

  @Column({ name: 'user_id', type: 'uuid', nullable: true })
  userId!: string | null;

  @Column({ type: 'text' })
  name!: string;

  @Column({ name: 'email_encrypted', type: 'bytea', nullable: true })
  emailEncrypted!: Buffer | null;

  @Column({ name: 'email_index', type: 'text', nullable: true })
  emailIndex!: string | null;

  @Column({ name: 'phone_encrypted', type: 'bytea', nullable: true })
  phoneEncrypted!: Buffer | null;

  @Column({ name: 'phone_index', type: 'text', nullable: true })
  phoneIndex!: string | null;

  /** P45's apportionment. */
  @Column({ name: 'share_pct', type: 'smallint', nullable: true })
  sharePct!: number | null;

  @Column({ type: 'text', default: 'Invited' })
  status!: EventParticipantStatus;

  /** P46's. SHA-256 hex of the single-use link's token; the token itself is never stored. */
  @Column({ name: 'invite_token_hash', type: 'text', nullable: true })
  inviteTokenHash!: string | null;

  /** P46's. When the link was spent — by the first answer, through the link or in-app. */
  @Column({ name: 'invite_token_used_at', type: 'timestamptz', nullable: true })
  inviteTokenUsedAt!: Date | null;

  @Column({ name: 'responded_at', type: 'timestamptz', nullable: true })
  respondedAt!: Date | null;

  @Column({ name: 'created_by', type: 'uuid', nullable: true })
  createdBy!: string | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}

/** `event_hosts` — feature map §11's "speakers, hosts". */
@Entity({ name: 'event_hosts' })
export class EventHostRow {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'event_id', type: 'uuid' })
  eventId!: string;

  /** Required for a host; optional for a speaker, who may be a name on the page. */
  @Column({ name: 'user_id', type: 'uuid', nullable: true })
  userId!: string | null;

  @Column({ type: 'text' })
  name!: string;

  @Column({ type: 'text' })
  role!: EventHostRole;

  @Column({ type: 'int', default: 0 })
  position!: number;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;
}

/**
 * `event_type_rules` — the read model of `EVENT_TYPE_RULES`, upserted on every
 * deploy. Nothing in the API reads it; it is for an auditor with `psql` and for
 * P55's console, which is the arrangement `roles` has.
 */
@Entity({ name: 'event_type_rules' })
export class EventTypeRuleRow {
  @PrimaryColumn({ type: 'text' })
  type!: EventType;

  @Column({ name: 'feature_key', type: 'text' })
  featureKey!: string;

  @Column({ name: 'flag_key', type: 'text', nullable: true })
  flagKey!: string | null;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}
