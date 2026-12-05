/**
 * `event_visibility` — TASK-258b (`EVT-24`, PRD §12 q1486): public, unlisted or
 * private, beside the event it belongs to. No row reads as public.
 */

import { Column, CreateDateColumn, Entity, PrimaryColumn, UpdateDateColumn } from 'typeorm';
import type { EventVisibility } from '@jeiger/contracts';

@Entity({ name: 'event_visibility' })
export class EventVisibilityRow {
  @PrimaryColumn({ name: 'event_id', type: 'uuid' })
  eventId!: string;

  @Column({ type: 'text' })
  visibility!: EventVisibility;

  @Column({ name: 'updated_by', type: 'uuid', nullable: true })
  updatedBy!: string | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}
