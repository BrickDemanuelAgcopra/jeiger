/**
 * `groups` — feature map §10, `GRP-1`, `GRP-2` (PDD §5.1 names the table and
 * leaves the columns to the module that owns it).
 *
 * The migration's header carries the seven invariants; what is worth saying
 * about the *entity* is which of §10's fields are deliberately not columns:
 * topics are `topic_assignments`, the cover and the albums are `media`, the
 * organizer roles are `user_roles`, and every decision made about the group is
 * `admin_audit`. This row is the group itself plus the reviewer's evidence.
 *
 * **The reviewer's evidence lives here rather than in a queue table.** §10 has
 * one kind of submission — a group — where §8 has seven kinds over one listing,
 * so `status` *is* the queue and `decision_note`, `duplicate_of_id`,
 * `duplicate_score` and `policyFindings` sit on the thing being decided. See
 * the migration.
 *
 * **`memberCount` is denormalised.** Written only inside the transaction that
 * changes a membership, because `group_index` carries it and a `COUNT(*)` per
 * document per reindex is the cost the column exists to avoid.
 */

import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';
import type {
  GroupHiddenSection,
  GroupMembershipPolicy,
  GroupSocialLink,
  GroupStatus,
  GroupVisibility,
  PolicyFinding,
} from '@jeiger/contracts';

@Entity({ name: 'groups' })
/** §10's approval queue, and the admin console's list. */
@Index('groups_status_created_idx', ['status', 'createdAt'])
/** "The groups I run", and the transfer's own read. */
@Index('groups_primary_organizer_idx', ['primaryOrganizerId'])
/** The `groups.max` count, and the erasure sweep. */
@Index('groups_created_by_idx', ['createdBy'])
export class GroupRow {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  /** §10's "custom URL". Chosen by the organizer, validated against `group.slug_rules`. */
  @Column({ type: 'text' })
  slug!: string;

  @Column({ type: 'text' })
  name!: string;

  @Column({ type: 'text', nullable: true })
  description!: string | null;

  /** A `media` row this module does not read; ownership is `MediaOwnerRegistry`'s. */
  @Column({ name: 'cover_media_id', type: 'uuid', nullable: true })
  coverMediaId!: string | null;

  @Column({ name: 'category_id', type: 'uuid', nullable: true })
  categoryId!: string | null;

  @Column({ name: 'location_id', type: 'uuid', nullable: true })
  locationId!: string | null;

  /** ISO-4217. §10 lists currency on the group because §14's dues are charged in it. */
  @Column({ type: 'text' })
  currency!: string;

  /*
   * P82 · `PAGE-1` — §25 row 4's group branding, which reads "logo, header,
   * name, description, website & social links". P42 built four of the six:
   * `name`, `description`, `coverMediaId` (the header) and `socialLinks`. The
   * two below are the additions, and unlike the four they are gated by
   * `can('branding')` — a group with no plan still has a name.
   */

  /** A `media` item this group owns. */
  @Column({ name: 'logo_media_id', type: 'uuid', nullable: true })
  logoMediaId!: string | null;

  /** Checked against `sponsor.url_policy`'s sibling rules before it is stored. */
  @Column({ name: 'website_url', type: 'text', nullable: true })
  websiteUrl!: string | null;

  @Column({ name: 'social_links_json', type: 'jsonb', default: () => `'[]'::jsonb` })
  socialLinks!: GroupSocialLink[];

  @Column({ type: 'text', default: 'pending' })
  status!: GroupStatus;

  @Column({ type: 'text', default: 'public' })
  visibility!: GroupVisibility;

  /** Only meaningful while `private`; kept across a change so nothing is lost. */
  @Column({ name: 'hidden_sections', type: 'text', array: true, default: () => `'{}'::text[]` })
  hiddenSections!: GroupHiddenSection[];

  /** §10's "permanent privacy change". Once true, the group cannot go back to public. */
  @Column({ name: 'privacy_locked', type: 'boolean', default: false })
  privacyLocked!: boolean;

  @Column({ name: 'membership_policy', type: 'text', default: 'open' })
  membershipPolicy!: GroupMembershipPolicy;

  /** §10's "photo requirement": a joiner must have a profile photo. */
  @Column({ name: 'photo_required', type: 'boolean', default: false })
  photoRequired!: boolean;

  /** Null once the organizer's account is erased; the group survives, ownerless. */
  @Column({ name: 'primary_organizer_id', type: 'uuid', nullable: true })
  primaryOrganizerId!: string | null;

  @Column({ name: 'member_count', type: 'int', default: 0 })
  memberCount!: number;

  @Column({ name: 'decision_note', type: 'text', nullable: true })
  decisionNote!: string | null;

  @Column({ name: 'decided_by', type: 'uuid', nullable: true })
  decidedBy!: string | null;

  @Column({ name: 'decided_at', type: 'timestamptz', nullable: true })
  decidedAt!: Date | null;

  /** What §10's duplicate detection found, if anything reached the review score. */
  @Column({ name: 'duplicate_of_id', type: 'uuid', nullable: true })
  duplicateOfId!: string | null;

  @Column({ name: 'duplicate_score', type: 'double precision', nullable: true })
  duplicateScore!: number | null;

  /** What the policy scan flagged, for the reviewer. Advisory: it never refuses. */
  @Column({ name: 'policy_findings_json', type: 'jsonb', default: () => `'[]'::jsonb` })
  policyFindings!: PolicyFinding[];

  /** Who created it. Distinct from `primaryOrganizerId`, which a transfer moves. */
  @Column({ name: 'created_by', type: 'uuid', nullable: true })
  createdBy!: string | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}
