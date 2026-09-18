/**
 * `dating_like_signals`, `dating_spotlights`, `dating_discover_sets` (P68 ·
 * `DATE-5`, `DATE-3`). See `1789004400000-CreateDatingConsumables.ts` for the
 * CHECKs. Every write is a raw statement in `DatingConsumablesStore`, taken
 * under the swipe locks where it touches a pair.
 */

import { Column, Entity, PrimaryColumn, PrimaryGeneratedColumn } from 'typeorm';
import type { DatingLikeSignal } from '@jeiger/contracts';

@Entity({ name: 'dating_like_signals' })
export class DatingLikeSignalRow {
  @PrimaryColumn({ name: 'actor_id', type: 'uuid' })
  actorId!: string;

  @PrimaryColumn({ name: 'target_id', type: 'uuid' })
  targetId!: string;

  @Column({ type: 'text' })
  kind!: DatingLikeSignal;

  @Column({ name: 'note_text', type: 'text', nullable: true })
  noteText!: string | null;

  @Column({ name: 'anchor_kind', type: 'text', nullable: true })
  anchorKind!: 'photo' | 'prompt' | null;

  @Column({ name: 'anchor_id', type: 'text', nullable: true })
  anchorId!: string | null;

  @Column({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;
}

@Entity({ name: 'dating_spotlights' })
export class DatingSpotlightRow {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'user_id', type: 'uuid' })
  userId!: string;

  @Column({ name: 'starts_at', type: 'timestamptz' })
  startsAt!: Date;

  @Column({ name: 'ends_at', type: 'timestamptz' })
  endsAt!: Date;

  @Column({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;
}

@Entity({ name: 'dating_discover_sets' })
export class DatingDiscoverSetRow {
  @PrimaryColumn({ name: 'user_id', type: 'uuid' })
  userId!: string;

  /** `YYYY-MM-DD` — the Discover day in the refresh zone. */
  @PrimaryColumn({ type: 'date' })
  day!: string;

  @Column({ type: 'jsonb' })
  items!: { userId: string; distanceKm: number | null }[];

  @Column({ name: 'refreshes_at', type: 'timestamptz' })
  refreshesAt!: Date;

  @Column({ type: 'char', length: 2, nullable: true })
  country!: string | null;

  @Column({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;
}

export const DATING_CONSUMABLE_ENTITIES = [
  DatingLikeSignalRow,
  DatingSpotlightRow,
  DatingDiscoverSetRow,
] as const;
