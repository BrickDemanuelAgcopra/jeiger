/**
 * `networks` and `network_groups` (P100a · `NET-1`; ADR-135). The migration
 * `1789009400000-CreateProNetworks` is the schema; these map it. The two partial
 * unique indexes on `network_groups` are the migration's and are not restated
 * here — nothing synchronizes.
 */

import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';
import type { GroupSocialLink, NetworkGroupStatus, NetworkStatus } from '@jeiger/contracts';

@Entity({ name: 'networks' })
export class NetworkRow {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  /** Validated against `group.slug_rules` — one answer to "what is a slug". */
  @Column({ type: 'text' })
  slug!: string;

  @Column({ type: 'text' })
  name!: string;

  @Column({ type: 'text', nullable: true })
  description!: string | null;

  @Column({ type: 'text', default: 'pending' })
  status!: NetworkStatus;

  @Column({ name: 'website_url', type: 'text', nullable: true })
  websiteUrl!: string | null;

  @Column({ name: 'links_json', type: 'jsonb', default: () => `'[]'::jsonb` })
  socialLinks!: GroupSocialLink[];

  /** `media` rows this module does not read; ownership is `MediaOwnerRegistry`'s. */
  @Column({ name: 'logo_media_id', type: 'uuid', nullable: true })
  logoMediaId!: string | null;

  @Column({ name: 'header_media_id', type: 'uuid', nullable: true })
  headerMediaId!: string | null;

  /** Who founded it. Null once that account is erased; the network survives. */
  @Column({ name: 'owner_user_id', type: 'uuid', nullable: true })
  ownerUserId!: string | null;

  @Column({ name: 'created_by', type: 'uuid', nullable: true })
  createdBy!: string | null;

  @Column({ name: 'decided_by', type: 'uuid', nullable: true })
  decidedBy!: string | null;

  @Column({ name: 'decided_at', type: 'timestamptz', nullable: true })
  decidedAt!: Date | null;

  @Column({ name: 'decision_note', type: 'text', nullable: true })
  decisionNote!: string | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}

@Entity({ name: 'network_groups' })
export class NetworkGroupRow {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'network_id', type: 'uuid' })
  networkId!: string;

  @Column({ name: 'group_id', type: 'uuid' })
  groupId!: string;

  @Column({ type: 'text', default: 'invited' })
  status!: NetworkGroupStatus;

  @Column({ name: 'invited_by', type: 'uuid', nullable: true })
  invitedBy!: string | null;

  @Column({ name: 'decided_by', type: 'uuid', nullable: true })
  decidedBy!: string | null;

  @Column({ name: 'invited_at', type: 'timestamptz' })
  invitedAt!: Date;

  @Column({ name: 'joined_at', type: 'timestamptz', nullable: true })
  joinedAt!: Date | null;

  @Column({ name: 'ended_at', type: 'timestamptz', nullable: true })
  endedAt!: Date | null;
}
