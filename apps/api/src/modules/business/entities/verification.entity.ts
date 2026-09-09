/**
 * `verifications` — `VER-2`, "business, licence and organizer verification
 * workflows" (feature map §30, row 3).
 *
 * One table for all three kinds, because the *workflow* is identical — submit
 * documents, an administrator with `permission.business.verify` decides, a
 * badge appears — and only the evidence differs. P42 fills in the organizer
 * kind without a second table.
 *
 * **`VER-1` is not here.** Selfie and government-ID verification are a
 * *person's* identity, run through a third-party provider (Veriff) with its own
 * retry, risk and under-age semantics, and P70 owns them. Putting a selfie
 * result in the same table as a trading licence would mean one moderation queue
 * mixing a face with a PDF, and one permission gating both.
 *
 * **`subject_type` is polymorphic and carries no foreign key**, for the reason
 * `service_areas.owner_id` records: a business verification points at
 * `businesses` and an organizer verification at `users`, and a database cannot
 * constrain that. The owning service deletes explicitly.
 *
 * **`expires_at` is what makes a licence badge honest.** A trading licence has
 * a validity period, and a badge that outlived its document is worse than no
 * badge — so `expired` is a status reachable without anybody deciding anything,
 * and `verifiedAt` on the listing is recomputed from the live row rather than
 * being a second copy of it.
 *
 * The evidence is `media` ids, never files: P17 already owns private buckets,
 * magic-byte validation and signed URLs, and a verification document is exactly
 * the kind of upload that must not become a second, less careful path.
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
  VerificationKind,
  VerificationStatus,
  VerificationSubjectType,
} from '@jeiger/contracts';

@Entity({ name: 'verifications' })
/** "What is verified about this subject" — the badge read. */
@Index('verifications_subject_idx', ['subjectType', 'subjectId', 'kind'])
/** The §30 review queue: oldest pending first. */
@Index('verifications_status_created_idx', ['status', 'createdAt'])
/** The expiry sweep. */
@Index('verifications_expires_idx', ['expiresAt'])
export class VerificationRow {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'subject_type', type: 'text' })
  subjectType!: VerificationSubjectType;

  @Column({ name: 'subject_id', type: 'uuid' })
  subjectId!: string;

  @Column({ type: 'text' })
  kind!: VerificationKind;

  @Column({ type: 'text', default: 'pending' })
  status!: VerificationStatus;

  /** `media` ids (P17). Private bucket, signed URLs, moderation already applied. */
  @Column({ name: 'document_media_ids', type: 'uuid', array: true, default: () => `'{}'::uuid[]` })
  documentMediaIds!: string[];

  /** A licence number, a registration number — whatever this kind is proved by. */
  @Column({ type: 'text', nullable: true })
  reference!: string | null;

  @Column({ name: 'submitted_by', type: 'uuid', nullable: true })
  submittedBy!: string | null;

  @Column({ type: 'text', nullable: true })
  note!: string | null;

  @Column({ name: 'decided_by', type: 'uuid', nullable: true })
  decidedBy!: string | null;

  @Column({ name: 'decided_at', type: 'timestamptz', nullable: true })
  decidedAt!: Date | null;

  /** When the document expires. The badge expires with it. */
  @Column({ name: 'expires_at', type: 'timestamptz', nullable: true })
  expiresAt!: Date | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}
