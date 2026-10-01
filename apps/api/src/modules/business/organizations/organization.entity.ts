/**
 * The enterprise organization tables (P101a · `ADS-3`; ADR-141). The migration
 * `1789009900000-CreateEnterpriseOrganizations` is the schema; these map it.
 * The partial unique indexes are the migration's and are not restated here —
 * nothing synchronizes.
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
  OrganizationImportProblem,
  OrganizationImportResult,
  OrganizationImportRow,
  OrganizationImportStatus,
  OrganizationLocationStatus,
  OrganizationStatus,
} from '@jeiger/contracts';

@Entity({ name: 'business_organizations' })
export class OrganizationRow {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ type: 'text' })
  name!: string;

  @Column({ type: 'text', nullable: true })
  description!: string | null;

  @Column({ type: 'text', default: 'active' })
  status!: OrganizationStatus;

  /** Who founded it. Null once that account is erased; the organization survives. */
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

@Entity({ name: 'organization_locations' })
export class OrganizationLocationRow {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'organization_id', type: 'uuid' })
  organizationId!: string;

  @Column({ name: 'business_id', type: 'uuid' })
  businessId!: string;

  @Column({ name: 'store_code', type: 'text', nullable: true })
  storeCode!: string | null;

  @Column({ type: 'text', default: 'active' })
  status!: OrganizationLocationStatus;

  @Column({ name: 'added_by', type: 'uuid', nullable: true })
  addedBy!: string | null;

  @Column({ name: 'joined_at', type: 'timestamptz', default: () => 'now()' })
  joinedAt!: Date;

  @Column({ name: 'ended_at', type: 'timestamptz', nullable: true })
  endedAt!: Date | null;
}

@Entity({ name: 'organization_location_groups' })
export class OrganizationLocationGroupRow {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'organization_id', type: 'uuid' })
  organizationId!: string;

  @Column({ type: 'text' })
  name!: string;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}

@Entity({ name: 'organization_location_group_members' })
export class OrganizationLocationGroupMemberRow {
  @PrimaryColumn({ name: 'group_id', type: 'uuid' })
  groupId!: string;

  @PrimaryColumn({ name: 'business_id', type: 'uuid' })
  businessId!: string;

  @Column({ name: 'added_at', type: 'timestamptz', default: () => 'now()' })
  addedAt!: Date;
}

@Entity({ name: 'organization_imports' })
export class OrganizationImportRecordRow {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'organization_id', type: 'uuid' })
  organizationId!: string;

  @Column({ type: 'text', default: 'validated' })
  status!: OrganizationImportStatus;

  @Column({ name: 'rows_json', type: 'jsonb', default: () => `'[]'::jsonb` })
  rows!: OrganizationImportRow[];

  @Column({ name: 'problems_json', type: 'jsonb', default: () => `'[]'::jsonb` })
  problems!: OrganizationImportProblem[];

  @Column({ name: 'results_json', type: 'jsonb', nullable: true })
  results!: OrganizationImportResult[] | null;

  @Column({ name: 'created_by', type: 'uuid', nullable: true })
  createdBy!: string | null;

  @Column({ name: 'applied_by', type: 'uuid', nullable: true })
  appliedBy!: string | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @Column({ name: 'applied_at', type: 'timestamptz', nullable: true })
  appliedAt!: Date | null;
}
