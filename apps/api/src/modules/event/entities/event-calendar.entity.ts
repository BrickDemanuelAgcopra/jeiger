/**
 * P49's rows (`EVT-8`, `EVT-9`; ADR-057): repeating-event series, saved events,
 * the personal calendar feed token, and the Zoom / Google Calendar connections
 * with the events synced through them. `1789003100000-EventRecurrenceOnlineCalendar`
 * records the invariants the database holds on each.
 */

import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryColumn,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';
import type {
  EventIntegrationProvider,
  EventSeriesStatus,
  IntegrationConnectionStatus,
} from '@jeiger/contracts';

/** `event_series` — a recurrence rule and what it has produced so far. */
@Entity({ name: 'event_series' })
export class EventSeriesRow {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  /** Null once the organizer's account is erased. */
  @Column({ name: 'organizer_user_id', type: 'uuid', nullable: true })
  organizerUserId!: string | null;

  /** Normalised by `normaliseRrule`; no `RRULE:` prefix, no `DTSTART`. */
  @Column({ type: 'text' })
  rrule!: string;

  /** IANA zone the rule's wall-clock time is kept in. */
  @Column({ type: 'text' })
  timezone!: string;

  /** The first occurrence's instant: the rule's `DTSTART`. */
  @Column({ name: 'first_starts_at', type: 'timestamptz' })
  firstStartsAt!: Date;

  /** `min(COUNT, event.recurrence_max_occurrences)` when the rule was set. */
  @Column({ name: 'max_occurrences', type: 'int' })
  maxOccurrences!: number;

  @Column({ type: 'text', default: 'draft' })
  status!: EventSeriesStatus;

  /** Occurrences up to this instant exist as events. */
  @Column({ name: 'materialised_through', type: 'timestamptz', nullable: true })
  materialisedThrough!: Date | null;

  @Column({ name: 'cancelled_at', type: 'timestamptz', nullable: true })
  cancelledAt!: Date | null;

  @Column({ name: 'cancelled_by', type: 'uuid', nullable: true })
  cancelledBy!: string | null;

  @Column({ name: 'cancel_reason', type: 'text', nullable: true })
  cancelReason!: string | null;

  @Column({ name: 'created_by', type: 'uuid', nullable: true })
  createdBy!: string | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}

/** `saved_events` — one person saved one event (`EVT-9`). */
@Entity({ name: 'saved_events' })
export class SavedEventRow {
  @PrimaryColumn({ name: 'user_id', type: 'uuid' })
  userId!: string;

  @PrimaryColumn({ name: 'event_id', type: 'uuid' })
  eventId!: string;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;
}

/** `calendar_feed_tokens` — the SHA-256 of a person's `.ics` subscription token. */
@Entity({ name: 'calendar_feed_tokens' })
export class CalendarFeedTokenRow {
  @PrimaryColumn({ name: 'user_id', type: 'uuid' })
  userId!: string;

  @Column({ name: 'token_hash', type: 'text' })
  tokenHash!: string;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @Column({ name: 'last_used_at', type: 'timestamptz', nullable: true })
  lastUsedAt!: Date | null;
}

/**
 * `event_integration_connections` — a Zoom or Google Calendar account connected
 * by one person. Both tokens are `CREDENTIAL_VAULT` envelopes; nothing but
 * `IntegrationConnections` opens them, and no response or log ever carries one.
 */
@Entity({ name: 'event_integration_connections' })
export class IntegrationConnectionRow {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'user_id', type: 'uuid' })
  userId!: string;

  @Column({ type: 'text' })
  provider!: EventIntegrationProvider;

  @Column({ type: 'text', default: 'active' })
  status!: IntegrationConnectionStatus;

  @Column({ name: 'access_token_encrypted', type: 'bytea' })
  accessTokenEncrypted!: Buffer;

  @Column({ name: 'refresh_token_encrypted', type: 'bytea', nullable: true })
  refreshTokenEncrypted!: Buffer | null;

  @Column({ name: 'access_expires_at', type: 'timestamptz', nullable: true })
  accessExpiresAt!: Date | null;

  @Column({ type: 'text', array: true, default: () => "'{}'" })
  scopes!: string[];

  /** A short machine reason (`http-401`), never a provider's response body. */
  @Column({ name: 'last_error', type: 'text', nullable: true })
  lastError!: string | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}

/** `calendar_sync_items` — one event JEIGER put into one person's external calendar. */
@Entity({ name: 'calendar_sync_items' })
export class CalendarSyncItemRow {
  @PrimaryColumn({ name: 'user_id', type: 'uuid' })
  userId!: string;

  @PrimaryColumn({ type: 'text' })
  provider!: EventIntegrationProvider;

  @PrimaryColumn({ name: 'event_id', type: 'uuid' })
  eventId!: string;

  @Column({ name: 'external_event_id', type: 'text' })
  externalEventId!: string;

  /** SHA-256 of what was last written, so an unchanged event is not re-sent. */
  @Column({ name: 'content_hash', type: 'text' })
  contentHash!: string;

  @Column({ name: 'synced_at', type: 'timestamptz' })
  syncedAt!: Date;
}
