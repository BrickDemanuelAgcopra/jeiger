/**
 * `greeting_cards` (TASK-176 · `EVT-17`; migration `1789012560000`, whose
 * header lists the invariants the database holds).
 */

import type {
  GreetingCardStatus,
  InvitationArt,
  InvitationEffect,
  InvitationFont,
  InvitationPaletteId,
} from '@jeiger/contracts';
import { Column, Entity, PrimaryGeneratedColumn } from 'typeorm';

@Entity({ name: 'greeting_cards' })
export class GreetingCardRow {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'owner_user_id', type: 'uuid' })
  ownerUserId!: string;

  @Column({ type: 'text', nullable: true })
  art!: InvitationArt | null;

  @Column({ type: 'text', nullable: true })
  palette!: InvitationPaletteId | null;

  @Column({ name: 'custom_hue', type: 'int', nullable: true })
  customHue!: number | null;

  @Column({ type: 'text' })
  font!: InvitationFont;

  @Column({ type: 'text' })
  effect!: InvitationEffect;

  @Column({ type: 'text' })
  message!: string;

  @Column({ name: 'to_name', type: 'text', nullable: true })
  toName!: string | null;

  @Column({ name: 'from_name', type: 'text', nullable: true })
  fromName!: string | null;

  @Column({ type: 'text', default: 'draft' })
  status!: GreetingCardStatus;

  /** SHA-256 of the share link's token, while shared. */
  @Column({ name: 'share_token_hash', type: 'text', nullable: true })
  shareTokenHash!: string | null;

  @Column({ name: 'shared_at', type: 'timestamptz', nullable: true })
  sharedAt!: Date | null;

  @Column({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @Column({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}
