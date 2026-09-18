/**
 * `person_verifications` and `location_spoof_findings` (P70 · `VER-1`,
 * `GEO-3`; ADR-078). The migration's header sets out what each CHECK and index
 * promises; this file only maps the columns. Nothing outside `modules/trust`
 * reads either table.
 */

import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';
import type {
  IdDocumentType,
  PersonVerificationKind,
  PersonVerificationStatus,
  VerificationRejectionCode,
} from '@jeiger/contracts';

@Entity({ name: 'person_verifications' })
export class PersonVerificationRow {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'user_id', type: 'uuid' })
  userId!: string;

  @Column({ type: 'text' })
  kind!: PersonVerificationKind;

  @Column({ type: 'text' })
  status!: PersonVerificationStatus;

  /** The face-compare provider for a selfie, the ID provider for a document. */
  @Column({ type: 'text' })
  provider!: string;

  @Column({ name: 'selfie_media_id', type: 'uuid', nullable: true })
  selfieMediaId!: string | null;

  @Column({ name: 'provider_session_id', type: 'text', nullable: true })
  providerSessionId!: string | null;

  @Column({ name: 'compare_score', type: 'double precision', nullable: true })
  compareScore!: number | null;

  @Column({ name: 'underage_suspected', type: 'boolean', default: false })
  underageSuspected!: boolean;

  /** `photoCompareDecision`'s reasons, for the reviewer. */
  @Column({ type: 'text', array: true, default: () => `'{}'::text[]` })
  signals!: string[];

  @Column({ name: 'document_type', type: 'text', nullable: true })
  documentType!: IdDocumentType | null;

  @Column({ name: 'document_country', type: 'text', nullable: true })
  documentCountry!: string | null;

  @Column({ name: 'rejection_code', type: 'text', nullable: true })
  rejectionCode!: VerificationRejectionCode | null;

  /** The reviewer's reason, shown to reviewers only. */
  @Column({ type: 'text', nullable: true })
  note!: string | null;

  @Column({ name: 'decided_by', type: 'uuid', nullable: true })
  decidedBy!: string | null;

  @Column({ name: 'decided_at', type: 'timestamptz', nullable: true })
  decidedAt!: Date | null;

  @Column({ name: 'revoked_at', type: 'timestamptz', nullable: true })
  revokedAt!: Date | null;

  @Column({ name: 'revoked_by', type: 'uuid', nullable: true })
  revokedBy!: string | null;

  /** The Trust & Safety case an under-age signal opened. */
  @Column({ name: 'case_id', type: 'uuid', nullable: true })
  caseId!: string | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}

@Entity({ name: 'location_spoof_findings' })
export class LocationSpoofFindingRow {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'user_id', type: 'uuid' })
  userId!: string;

  /** `YYYY-MM-DD`, UTC. One finding per account per day. */
  @Column({ name: 'finding_day', type: 'date' })
  findingDay!: string;

  @Column({ type: 'text', array: true })
  signals!: string[];

  @Column({ type: 'integer' })
  score!: number;

  @Column({ name: 'speed_kmh', type: 'double precision', nullable: true })
  speedKmh!: number | null;

  @Column({ name: 'ip_distance_km', type: 'double precision', nullable: true })
  ipDistanceKm!: number | null;

  @Column({ name: 'case_id', type: 'uuid', nullable: true })
  caseId!: string | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;
}

export const TRUST_VERIFICATION_ENTITIES = [
  PersonVerificationRow,
  LocationSpoofFindingRow,
] as const;
