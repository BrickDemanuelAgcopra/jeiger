/**
 * The services module's rows (P80 · `SVC-1`; migration
 * `1789006100000-CreateServices`). `bigint` columns are strings, the TypeORM
 * convention every money column here follows; the store converts at the edge.
 *
 * `service_projects.geom` is not mapped: it is written and measured with SQL
 * (`ST_SetSRID(ST_MakePoint…)`, `ST_DWithin`) and read back as two numbers, the
 * arrangement `businesses.geom` already has.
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
  AppointmentMode,
  AppointmentStatus,
  ServiceAnswers,
  ServiceLeadSource,
  ServiceLeadStatus,
  ServiceProjectStatus,
  ServiceProjectTiming,
  ServiceQuestion,
  ServiceQuotePriceType,
  ServiceResponseKind,
  WeeklyHours,
} from '@jeiger/contracts';

@Entity({ name: 'service_questionnaires' })
export class ServiceQuestionnaireRow {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'category_id', type: 'uuid', unique: true })
  categoryId!: string;

  @Column({ type: 'int', default: 1 })
  version!: number;

  @Column({ type: 'boolean', default: true })
  active!: boolean;

  @Column({ type: 'jsonb', default: () => `'[]'::jsonb` })
  questions!: ServiceQuestion[];

  @Column({ name: 'updated_by', type: 'uuid', nullable: true })
  updatedBy!: string | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}

@Entity({ name: 'service_settings' })
export class ServiceSettingsRow {
  @PrimaryColumn({ name: 'business_id', type: 'uuid' })
  businessId!: string;

  @Column({ name: 'accepting_leads', type: 'boolean', default: false })
  acceptingLeads!: boolean;

  @Column({ name: 'nearby_jobs', type: 'boolean', default: false })
  nearbyJobs!: boolean;

  @Column({ name: 'appointment_mode', type: 'text', default: 'off' })
  appointmentMode!: AppointmentMode;

  @Column({ name: 'booking_url', type: 'text', nullable: true })
  bookingUrl!: string | null;

  @Column({ name: 'slot_minutes', type: 'int', nullable: true })
  slotMinutes!: number | null;

  @Column({ type: 'jsonb', default: () => `'{}'::jsonb` })
  windows!: WeeklyHours;

  @Column({ name: 'updated_by', type: 'uuid', nullable: true })
  updatedBy!: string | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}

@Entity({ name: 'service_projects' })
export class ServiceProjectRow {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'user_id', type: 'uuid' })
  userId!: string;

  @Column({ name: 'category_id', type: 'uuid' })
  categoryId!: string;

  @Column({ name: 'category_path', type: 'uuid', array: true })
  categoryPath!: string[];

  @Column({ type: 'text', default: 'draft' })
  status!: ServiceProjectStatus;

  @Column({ type: 'text' })
  title!: string;

  @Column({ type: 'text' })
  description!: string;

  @Column({ type: 'jsonb', default: () => `'{}'::jsonb` })
  answers!: ServiceAnswers;

  @Column({ type: 'jsonb', default: () => `'[]'::jsonb` })
  questions!: ServiceQuestion[];

  @Column({ name: 'questionnaire_version', type: 'int', nullable: true })
  questionnaireVersion!: number | null;

  @Column({ type: 'text' })
  timing!: ServiceProjectTiming;

  @Column({ name: 'desired_date', type: 'date', nullable: true })
  desiredDate!: string | null;

  @Column({ name: 'budget_min_minor', type: 'bigint', nullable: true })
  budgetMinMinor!: string | null;

  @Column({ name: 'budget_max_minor', type: 'bigint', nullable: true })
  budgetMaxMinor!: string | null;

  @Column({ name: 'budget_currency', type: 'char', length: 3, nullable: true })
  budgetCurrency!: string | null;

  @Column({ name: 'location_label', type: 'text' })
  locationLabel!: string;

  @Column({ name: 'photo_media_ids', type: 'uuid', array: true, default: () => `'{}'` })
  photoMediaIds!: string[];

  @Column({ name: 'nearby_opt_in', type: 'boolean', default: false })
  nearbyOptIn!: boolean;

  @Column({ type: 'char', length: 2, nullable: true })
  region!: string | null;

  @Column({ name: 'hired_lead_id', type: 'uuid', nullable: true })
  hiredLeadId!: string | null;

  @Column({ name: 'opened_at', type: 'timestamptz', nullable: true })
  openedAt!: Date | null;

  @Column({ name: 'expires_at', type: 'timestamptz', nullable: true })
  expiresAt!: Date | null;

  @Column({ name: 'closed_at', type: 'timestamptz', nullable: true })
  closedAt!: Date | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}

@Entity({ name: 'service_leads' })
export class ServiceLeadRow {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'project_id', type: 'uuid' })
  projectId!: string;

  @Column({ name: 'business_id', type: 'uuid' })
  businessId!: string;

  @Column({ type: 'text' })
  source!: ServiceLeadSource;

  @Column({ type: 'text', default: 'new' })
  status!: ServiceLeadStatus;

  @Column({ name: 'conversation_id', type: 'uuid', nullable: true })
  conversationId!: string | null;

  @Column({ name: 'delivered_at', type: 'timestamptz' })
  deliveredAt!: Date;

  @Column({ name: 'viewed_at', type: 'timestamptz', nullable: true })
  viewedAt!: Date | null;

  @Column({ name: 'first_response_at', type: 'timestamptz', nullable: true })
  firstResponseAt!: Date | null;

  @Column({ name: 'responded_via', type: 'text', nullable: true })
  respondedVia!: ServiceResponseKind | null;

  @Column({ name: 'decline_reason', type: 'text', nullable: true })
  declineReason!: string | null;

  @Column({ name: 'decided_by', type: 'uuid', nullable: true })
  decidedBy!: string | null;

  @Column({ name: 'decided_at', type: 'timestamptz', nullable: true })
  decidedAt!: Date | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}

@Entity({ name: 'service_quotes' })
export class ServiceQuoteRow {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'lead_id', type: 'uuid', unique: true })
  leadId!: string;

  @Column({ name: 'business_id', type: 'uuid' })
  businessId!: string;

  @Column({ name: 'price_type', type: 'text' })
  priceType!: ServiceQuotePriceType;

  @Column({ name: 'amount_minor', type: 'bigint', nullable: true })
  amountMinor!: string | null;

  @Column({ name: 'max_amount_minor', type: 'bigint', nullable: true })
  maxAmountMinor!: string | null;

  @Column({ type: 'char', length: 3, nullable: true })
  currency!: string | null;

  @Column({ name: 'earliest_start', type: 'date', nullable: true })
  earliestStart!: string | null;

  @Column({ name: 'availability_note', type: 'text', nullable: true })
  availabilityNote!: string | null;

  @Column({ type: 'text' })
  message!: string;

  @Column({ type: 'int', default: 1 })
  revision!: number;

  @Column({ name: 'valid_until', type: 'timestamptz' })
  validUntil!: Date;

  @Column({ name: 'created_by', type: 'uuid', nullable: true })
  createdBy!: string | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}

@Entity({ name: 'service_project_updates' })
export class ServiceProjectUpdateRow {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'project_id', type: 'uuid' })
  projectId!: string;

  @Column({ type: 'text' })
  body!: string;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;
}

@Entity({ name: 'service_appointments' })
export class ServiceAppointmentRow {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'business_id', type: 'uuid' })
  businessId!: string;

  @Column({ name: 'user_id', type: 'uuid', nullable: true })
  userId!: string | null;

  @Column({ name: 'lead_id', type: 'uuid', nullable: true })
  leadId!: string | null;

  @Column({ name: 'starts_at', type: 'timestamptz' })
  startsAt!: Date;

  @Column({ name: 'ends_at', type: 'timestamptz' })
  endsAt!: Date;

  @Column({ type: 'text', default: 'requested' })
  status!: AppointmentStatus;

  @Column({ type: 'text', nullable: true })
  note!: string | null;

  @Column({ name: 'decided_by', type: 'uuid', nullable: true })
  decidedBy!: string | null;

  @Column({ name: 'decided_at', type: 'timestamptz', nullable: true })
  decidedAt!: Date | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}

export const SERVICES_ENTITIES = [
  ServiceQuestionnaireRow,
  ServiceSettingsRow,
  ServiceProjectRow,
  ServiceLeadRow,
  ServiceQuoteRow,
  ServiceProjectUpdateRow,
  ServiceAppointmentRow,
];
