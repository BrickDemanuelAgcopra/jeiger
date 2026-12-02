/**
 * `event_occasions` — TASK-251 (`EVT-23`, PRD §12 q1479): a party's or a
 * friendly game's details, beside the Meetup event they belong to.
 */

import { Column, CreateDateColumn, Entity, PrimaryColumn, UpdateDateColumn } from 'typeorm';
import type { EventOccasion } from '@jeiger/contracts';

@Entity({ name: 'event_occasions' })
export class EventOccasionRow {
  @PrimaryColumn({ name: 'event_id', type: 'uuid' })
  eventId!: string;

  @Column({ type: 'text' })
  occasion!: EventOccasion;

  /** `PartyDetails` or `GameDetails`; parsed again on every read. */
  @Column({ type: 'jsonb' })
  details!: Record<string, unknown>;

  @Column({ name: 'updated_by', type: 'uuid', nullable: true })
  updatedBy!: string | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}
