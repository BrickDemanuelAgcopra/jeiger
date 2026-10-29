/**
 * `event_cohosts` — who co-hosts a Meetup Event (TASK-171 · `EVT-14`;
 * migration `1789012500000-CreateEventCohosts`, whose header lists the
 * invariants the database holds).
 */

import type { EventCohostStatus } from '@jeiger/contracts';
import { Column, Entity, PrimaryColumn } from 'typeorm';

@Entity({ name: 'event_cohosts' })
export class EventCohostRow {
  @PrimaryColumn({ name: 'event_id', type: 'uuid' })
  eventId!: string;

  @PrimaryColumn({ name: 'user_id', type: 'uuid' })
  userId!: string;

  @Column({ type: 'text' })
  status!: EventCohostStatus;

  /** Null once the inviter's account is erased. */
  @Column({ name: 'invited_by', type: 'uuid', nullable: true })
  invitedBy!: string | null;

  @Column({ name: 'invited_at', type: 'timestamptz' })
  invitedAt!: Date;

  /** Null exactly while the invitation is pending. */
  @Column({ name: 'answered_at', type: 'timestamptz', nullable: true })
  answeredAt!: Date | null;
}
