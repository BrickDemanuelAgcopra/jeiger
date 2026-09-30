/**
 * `events` — PDD §5.2, `EVT-1`, `EVT-2`, `EVT-3`.
 *
 * PDD §5.2 writes the row as `events(id, type, group_id NULL, organizer_user_id,
 * title, description, starts_at, duration_min, timezone, venue_business_id,
 * location_id, online_url, state, cost_scheme_id, estimated_cost, currency,
 * invite_expires_at, max_rounds, created_from_product_id)`. Every column is here.
 * Four additions carry P43's decisions (ADR-051):
 *
 * 1. **`status` beside `state`.** `state` is §8.1's negotiation machine and P43
 *    never moves it; `status` is publication, and it is what the indexer, the
 *    calendar and the announcement read.
 * 2. **`format` and `is_paid`.** The two dimensions of feature map §11's "types"
 *    that are not a kind. Each gates a capability of its own on top of the kind's.
 * 3. **`estimated_cost_minor`**, not `estimated_cost`. CLAUDE.md forbids float
 *    money, and a column named without its unit is how a float gets in.
 * 4. **The cancellation and archive columns**, so *restore* has a status to
 *    return to and a cancellation has a reason somebody can read.
 *
 * `title`, `starts_at`, `duration_min` and `timezone` are nullable because a
 * draft is somebody's unfinished form; the migration's
 * `events_published_complete_check` makes them required from publication on.
 */

import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';
import type { EventFormat, EventState, EventStatus, EventType } from '@jeiger/contracts';

@Entity({ name: 'events' })
export class EventRow {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ type: 'text' })
  type!: EventType;

  /** Publication. P43's. */
  @Column({ type: 'text', default: 'draft' })
  status!: EventStatus;

  /** PDD §8.1's negotiation state. P45's; always `Draft` from P43. */
  @Column({ type: 'text', default: 'Draft' })
  state!: EventState;

  /** Null for a standalone event, which a Date Event always is. */
  @Column({ name: 'group_id', type: 'uuid', nullable: true })
  groupId!: string | null;

  /**
   * P100b · `NET-1`. The Pro Network a `network` event belongs to; null on every
   * other row (and on a `network` row older than P100b). ADR-136.
   */
  @Column({ name: 'network_id', type: 'uuid', nullable: true })
  networkId!: string | null;

  /**
   * P100b. The groups a network event runs in, the home group (`groupId`)
   * first. Null exactly when `networkId` is.
   */
  @Column({ name: 'network_group_ids', type: 'uuid', array: true, nullable: true })
  networkGroupIds!: string[] | null;

  /** Null once the organizer's account is erased; the event survives, cancelled. */
  @Column({ name: 'organizer_user_id', type: 'uuid', nullable: true })
  organizerUserId!: string | null;

  @Column({ type: 'text', nullable: true })
  title!: string | null;

  @Column({ type: 'text', nullable: true })
  description!: string | null;

  @Column({ name: 'starts_at', type: 'timestamptz', nullable: true })
  startsAt!: Date | null;

  @Column({ name: 'duration_min', type: 'int', nullable: true })
  durationMin!: number | null;

  /** IANA, e.g. `Europe/Berlin`. The zone the start is shown in. */
  @Column({ type: 'text', nullable: true })
  timezone!: string | null;

  @Column({ type: 'text', default: 'in_person' })
  format!: EventFormat;

  /** The meeting link. Shown only through `EventOnlineAccess` (P49, `EVT-8`). */
  @Column({ name: 'online_url', type: 'text', nullable: true })
  onlineUrl!: string | null;

  @Column({ name: 'is_paid', type: 'boolean', default: false })
  isPaid!: boolean;

  @Column({ name: 'venue_business_id', type: 'uuid', nullable: true })
  venueBusinessId!: string | null;

  @Column({ name: 'location_id', type: 'uuid', nullable: true })
  locationId!: string | null;

  @Column({ type: 'text', nullable: true })
  address!: string | null;

  /** Feature map §11's "how to find us". */
  @Column({ type: 'text', nullable: true })
  directions!: string | null;

  @Column({ name: 'category_id', type: 'uuid', nullable: true })
  categoryId!: string | null;

  @Column({ name: 'cover_media_id', type: 'uuid', nullable: true })
  coverMediaId!: string | null;

  @Column({ type: 'text' })
  currency!: string;

  /** P45's. Minor units, as every money column in JEIGER is. */
  @Column({ name: 'estimated_cost_minor', type: 'bigint', nullable: true })
  estimatedCostMinor!: string | null;

  @Column({ name: 'cost_scheme_id', type: 'uuid', nullable: true })
  costSchemeId!: string | null;

  @Column({ name: 'invite_expires_at', type: 'timestamptz', nullable: true })
  inviteExpiresAt!: Date | null;

  @Column({ name: 'max_rounds', type: 'int', nullable: true })
  maxRounds!: number | null;

  @Column({ name: 'created_from_product_id', type: 'uuid', nullable: true })
  createdFromProductId!: string | null;

  @Column({ name: 'created_from_draft_id', type: 'uuid', nullable: true })
  createdFromDraftId!: string | null;

  @Column({ name: 'published_at', type: 'timestamptz', nullable: true })
  publishedAt!: Date | null;

  @Column({ name: 'cancelled_at', type: 'timestamptz', nullable: true })
  cancelledAt!: Date | null;

  @Column({ name: 'cancelled_by', type: 'uuid', nullable: true })
  cancelledBy!: string | null;

  @Column({ name: 'cancel_reason', type: 'text', nullable: true })
  cancelReason!: string | null;

  /** Set exactly while archived; what *restore* returns to. */
  @Column({ name: 'archived_from_status', type: 'text', nullable: true })
  archivedFromStatus!: Extract<EventStatus, 'published' | 'cancelled'> | null;

  /*
   * P49 · `EVT-8`. An occurrence of a repeating event (ADR-057): its series, the
   * instant the rule generated it for (stable when the occurrence is moved), and
   * whether it was edited on its own — a series-wide edit then leaves it alone.
   */
  @Column({ name: 'series_id', type: 'uuid', nullable: true })
  seriesId!: string | null;

  @Column({ name: 'occurrence_starts_at', type: 'timestamptz', nullable: true })
  occurrenceStartsAt!: Date | null;

  @Column({ name: 'series_detached', type: 'boolean', default: false })
  seriesDetached!: boolean;

  /*
   * P49 · `EVT-8`. The rest of the online bundle beside `online_url`. Shown only
   * through `EventOnlineAccess`; never in a list, an index document or a log.
   */
  @Column({ name: 'online_password', type: 'text', nullable: true })
  onlinePassword!: string | null;

  @Column({ name: 'online_instructions', type: 'text', nullable: true })
  onlineInstructions!: string | null;

  /** The `event.online_providers` entry the link matched. */
  @Column({ name: 'online_provider', type: 'text', nullable: true })
  onlineProvider!: string | null;

  /** The organizer's "hide link until RSVP"; `event.online_link_policy` may hide it anyway. */
  @Column({ name: 'online_link_hidden', type: 'boolean', default: true })
  onlineLinkHidden!: boolean;

  /** A meeting JEIGER created (Zoom), and the account whose connection owns it. */
  @Column({ name: 'online_meeting_id', type: 'text', nullable: true })
  onlineMeetingId!: string | null;

  @Column({ name: 'online_meeting_owner_id', type: 'uuid', nullable: true })
  onlineMeetingOwnerId!: string | null;

  @Column({ name: 'created_by', type: 'uuid', nullable: true })
  createdBy!: string | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}
