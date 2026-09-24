/**
 * `event_templates`, `event_template_versions`, `event_template_applications` —
 * P87b · `EVT-10`'s "Pro templates".
 *
 * The migration's header carries the argument for the tables; this is the
 * mapping. Three columns are worth a note.
 *
 * `version` on the parent is a **sequence**, not a count. Saving a new body
 * bumps it with an `UPDATE … RETURNING` inside the transaction that already
 * holds the row lock (P58), so two browser tabs saving at once get 2 and 3
 * rather than both writing 2 and one losing. Counting `event_template_versions`
 * instead would be derivable and wrong the moment anything else could insert.
 *
 * `content` is `jsonb` parsed with `EventTemplateContentSchema` on the way out,
 * never cast. A row written by an older build that no longer parses is a
 * template the owner is told about rather than one that silently applies
 * half-filled.
 *
 * `produces_type` is a `CreatableEventType` — every kind but `template`. A
 * template of templates is not a thing, and the CHECK says so.
 */

import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';
import type { CreatableEventType, EventTemplateContent } from '@jeiger/contracts';

@Entity({ name: 'event_templates' })
/** "My templates", newest first; and the `event.max_templates` count. */
@Index('event_templates_owner_idx', ['ownerUserId', 'createdAt'])
export class EventTemplateRow {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  /**
   * The organizer whose blueprint this is. No `REFERENCES users` — see the
   * migration. Null once the account is erased, which cannot happen while the
   * data-rights contributor deletes the row; the column is nullable so the
   * database is not the thing that would stop an erasure.
   */
  @Column({ name: 'owner_user_id', type: 'uuid', nullable: true })
  ownerUserId!: string | null;

  @Column({ type: 'text' })
  name!: string;

  /** The kind applying it produces. Never `template`. */
  @Column({ name: 'produces_type', type: 'text' })
  producesType!: CreatableEventType;

  /** The current version. A sequence bumped under the row lock, never a count. */
  @Column({ type: 'int', default: 1 })
  version!: number;

  @Column({ name: 'created_by', type: 'uuid', nullable: true })
  createdBy!: string | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}

@Entity({ name: 'event_template_versions' })
export class EventTemplateVersionRow {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'template_id', type: 'uuid' })
  templateId!: string;

  @Column({ type: 'int' })
  version!: number;

  /** Parsed with `EventTemplateContentSchema` on every read. */
  @Column({ type: 'jsonb' })
  content!: EventTemplateContent;

  @Column({ name: 'created_by', type: 'uuid', nullable: true })
  createdBy!: string | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;
}

@Entity({ name: 'event_template_applications' })
@Index('event_template_applications_template_idx', ['templateId', 'appliedAt'])
export class EventTemplateApplicationRow {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'template_id', type: 'uuid' })
  templateId!: string;

  /** Which body produced the event — the point of keeping versions at all. */
  @Column({ type: 'int' })
  version!: number;

  @Column({ name: 'event_id', type: 'uuid' })
  eventId!: string;

  @Column({ name: 'applied_by', type: 'uuid', nullable: true })
  appliedBy!: string | null;

  @CreateDateColumn({ name: 'applied_at', type: 'timestamptz' })
  appliedAt!: Date;
}
