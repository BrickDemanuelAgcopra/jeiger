/**
 * The Invitation Style tables (TASK-172 · `EVT-15`; migration
 * `1789012510000-CreateInvitationStyles`, whose header lists the CHECKs).
 */

import type {
  InvitationArt,
  InvitationEffect,
  InvitationFont,
  InvitationMood,
  InvitationOccasion,
  InvitationPaletteId,
} from '@jeiger/contracts';
import { Column, Entity, PrimaryColumn, PrimaryGeneratedColumn } from 'typeorm';

/** `invitation_style_templates` — the library. */
@Entity({ name: 'invitation_style_templates' })
export class InvitationStyleTemplateRow {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ type: 'text' })
  occasion!: InvitationOccasion;

  @Column({ name: 'category_id', type: 'uuid', nullable: true })
  categoryId!: string | null;

  @Column({ type: 'text', array: true })
  moods!: InvitationMood[];

  @Column({ type: 'text' })
  art!: InvitationArt;

  @Column({ type: 'text' })
  palette!: InvitationPaletteId;

  @Column({ type: 'text' })
  font!: InvitationFont;

  @Column({ type: 'text' })
  effect!: InvitationEffect;

  @Column({ type: 'text' })
  status!: 'active' | 'hidden';

  @Column({ type: 'int' })
  position!: number;

  @Column({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;
}

/** `event_invitation_styles` — one event's choice. */
@Entity({ name: 'event_invitation_styles' })
export class EventInvitationStyleRow {
  @PrimaryColumn({ name: 'event_id', type: 'uuid' })
  eventId!: string;

  @Column({ name: 'template_id', type: 'uuid', nullable: true })
  templateId!: string | null;

  @Column({ name: 'poster_media_id', type: 'uuid', nullable: true })
  posterMediaId!: string | null;

  @Column({ type: 'text', nullable: true })
  palette!: InvitationPaletteId | null;

  @Column({ name: 'custom_hue', type: 'int', nullable: true })
  customHue!: number | null;

  @Column({ type: 'text' })
  font!: InvitationFont;

  @Column({ type: 'text' })
  effect!: InvitationEffect;

  @Column({ name: 'updated_by', type: 'uuid', nullable: true })
  updatedBy!: string | null;

  @Column({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}
