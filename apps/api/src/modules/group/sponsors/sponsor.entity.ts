/**
 * `sponsors` — feature map §25 row 5 (P82 · `PAGE-1`).
 *
 * > "Sponsors (group / network / global): logo, name, URL, description, order,
 * > remove | See | Add/reorder | Approve, file validation, URL policy,
 * > visibility rules"
 *
 * One table for all three scopes, because the *workflow* is identical — an
 * organizer or an administrator adds a logo, a name and a link; an
 * administrator approves it; approved ones render in the owner's order — and
 * only who may write differs. The `verifications` argument, and the same
 * consequence: **`scope_id` carries no foreign key**, because a group sponsor
 * points at `groups` and a platform sponsor at nothing, and a database cannot
 * constrain that. The owning service deletes explicitly.
 *
 * **It ships `pending` and shows nobody.** Unlike a business post, which
 * appears on the author's own page, a sponsor appears on a page other people's
 * members read — so a second reader before it is live is the whole point, and
 * `approved → pending` on an edit is what stops an approved row from quietly
 * becoming a different sponsor.
 *
 * **`network` is catalogued and unreachable.** `NET-1` is P2 and the API has no
 * network concept, so nothing creates one until TASK-101. Catalogued rather
 * than omitted because the alternative is widening a CHECK on a long-lived
 * database later (P75).
 *
 * The link is checked against `sponsor.url_policy` by `isProductUrlAllowed` —
 * the same function the product's Visit Site link uses, because "the admin
 * console previewing a block-list and the API refusing a write have to apply
 * the identical rule".
 */

import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';
import type { SponsorScope, SponsorStatus } from '@jeiger/contracts';

@Entity({ name: 'sponsors' })
/** The public read: one scope's approved sponsors, in the owner's order. */
@Index('sponsors_scope_idx', ['scope', 'scopeId', 'status', 'position'])
/** The approval queue, oldest first. */
@Index('sponsors_status_created_idx', ['status', 'createdAt'])
export class SponsorRow {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ type: 'text' })
  scope!: SponsorScope;

  /** Null exactly when the scope is `global` — the CHECK says so. */
  @Column({ name: 'scope_id', type: 'uuid', nullable: true })
  scopeId!: string | null;

  @Column({ type: 'text' })
  name!: string;

  /** A `media` item owned by the group (or, for a platform sponsor, by nobody). */
  @Column({ name: 'logo_media_id', type: 'uuid' })
  logoMediaId!: string;

  @Column({ type: 'text', nullable: true })
  url!: string | null;

  @Column({ type: 'text', nullable: true })
  description!: string | null;

  @Column({ type: 'int', default: 0 })
  position!: number;

  @Column({ type: 'text', default: 'pending' })
  status!: SponsorStatus;

  /** Why an administrator refused it, shown to the organizer. */
  @Column({ name: 'decision_note', type: 'text', nullable: true })
  decisionNote!: string | null;

  @Column({ name: 'decided_by', type: 'uuid', nullable: true })
  decidedBy!: string | null;

  @Column({ name: 'decided_at', type: 'timestamptz', nullable: true })
  decidedAt!: Date | null;

  @Column({ name: 'created_by', type: 'uuid', nullable: true })
  createdBy!: string | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}
