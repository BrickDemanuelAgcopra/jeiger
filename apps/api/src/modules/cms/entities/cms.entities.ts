/**
 * P90's rows (`CMS-1`; ADR-116). The invariants the database holds — live
 * means a body, a draft has no versions, a revision is never rewritten, one
 * acceptance per account and version — are listed in `1789008000000-CreateCms`.
 */

import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryColumn,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';
import type {
  CmsDocumentStatus,
  CmsDocumentType,
  FlagPlatform,
  LegalDocumentKind,
} from '@jeiger/contracts';

/** `cms_documents` — one page, legal document, band, menu, announcement or SEO entry. */
@Entity({ name: 'cms_documents' })
export class CmsDocumentRow {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ type: 'text' })
  type!: CmsDocumentType;

  /** A slug, a legal kind, a menu, or a path — `CMS_KEY_SCHEMAS[type]`. */
  @Column({ type: 'text' })
  key!: string;

  @Column({ type: 'text', default: 'draft' })
  status!: CmsDocumentStatus;

  /** What the console edits. Validated against the type's body schema on every write. */
  @Column({ name: 'draft_json', type: 'jsonb' })
  draftJson!: unknown;

  /** What every surface reads. `null` unless `status = 'published'`. */
  @Column({ name: 'published_json', type: 'jsonb', nullable: true })
  publishedJson!: unknown;

  @Column({ name: 'published_version', type: 'int', nullable: true })
  publishedVersion!: number | null;

  @Column({ name: 'published_at', type: 'timestamptz', nullable: true })
  publishedAt!: Date | null;

  @Column({ name: 'published_by', type: 'uuid', nullable: true })
  publishedBy!: string | null;

  /** The last revision number allocated — a sequence on the parent, never a count. */
  @Column({ name: 'version_seq', type: 'int', default: 0 })
  versionSeq!: number;

  @Column({ name: 'updated_by', type: 'uuid', nullable: true })
  updatedBy!: string | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}

/** `cms_document_revisions` — one publish, frozen. Append-only by trigger. */
@Entity({ name: 'cms_document_revisions' })
export class CmsRevisionRow {
  @PrimaryColumn({ name: 'document_id', type: 'uuid' })
  documentId!: string;

  @PrimaryColumn({ type: 'int' })
  version!: number;

  @Column({ name: 'body_json', type: 'jsonb' })
  bodyJson!: unknown;

  /** A legal version every account is asked to accept again. `false` for every other type. */
  @Column({ name: 'requires_acceptance', type: 'boolean', default: false })
  requiresAcceptance!: boolean;

  @Column({ name: 'published_at', type: 'timestamptz' })
  publishedAt!: Date;

  @Column({ name: 'published_by', type: 'uuid', nullable: true })
  publishedBy!: string | null;
}

/** `legal_acceptances` — an account agreed to one version of one legal document. */
@Entity({ name: 'legal_acceptances' })
export class LegalAcceptanceRow {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'user_id', type: 'uuid' })
  userId!: string;

  @Column({ type: 'text' })
  kind!: LegalDocumentKind;

  @Column({ type: 'int' })
  version!: number;

  /** The language the text was shown in. */
  @Column({ type: 'text', nullable: true })
  locale!: string | null;

  @Column({ type: 'text', nullable: true })
  platform!: FlagPlatform | null;

  @Column({ name: 'accepted_at', type: 'timestamptz' })
  acceptedAt!: Date;
}
