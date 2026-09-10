/**
 * Request and response shapes for the consumer-facing Trust & Safety surfaces
 * (`TS-1`).
 *
 * Three things are absent from every request DTO here and all three are
 * decisions:
 *
 * - **The reporter.** It is the authenticated principal, always.
 * - **The case.** A client names an *entity*, never a case: which case a report
 *   joins is the platform's business, and a payload that could name one could
 *   attach a report to somebody else's.
 * - **The configured limits.** `trust.report_rate_per_day` and
 *   `trust.evidence_max_items` are administrator rules checked in the service.
 *   The bounds here are the *schema* ceilings — what a malformed request meets
 *   first — exactly as the collections and social DTOs do it.
 */

import {
  APPEAL_STATUSES,
  CASE_ENTITY_TYPES,
  REPORT_STATES,
  type AppealStatus,
  type CaseEntityType,
  type ReportState,
} from '@jeiger/contracts';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsArray,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Max,
  Min,
  ValidateNested,
} from 'class-validator';

/** One piece of evidence. See `CaseEvidenceSchema` for why it is this narrow. */
export class CaseEvidenceDto {
  @ApiProperty({ enum: ['media', 'message', 'url', 'text'] })
  @IsIn(['media', 'message', 'url', 'text'])
  kind!: 'media' | 'message' | 'url' | 'text';

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID('4')
  refId?: string;

  @ApiProperty({ maxLength: 2000 })
  @IsString()
  @Length(1, 2000)
  value!: string;
}

export class FileReportDto {
  @ApiProperty({ enum: CASE_ENTITY_TYPES })
  @IsIn(CASE_ENTITY_TYPES)
  entityType!: CaseEntityType;

  @ApiProperty({ format: 'uuid' })
  @IsUUID('4')
  entityId!: string;

  @ApiProperty({
    maxLength: 120,
    description:
      'A `report_reasons` catalogue key. `GET /report-reasons?entityType=…` lists the ones this deployment publishes for the entity type.',
  })
  @IsString()
  @Length(1, 120)
  reason!: string;

  @ApiPropertyOptional({
    maxLength: 2000,
    description:
      'Required when the reason’s catalogue metadata says so, or when `social.report_note_required_for` names it.',
  })
  @IsOptional()
  @IsString()
  @Length(1, 2000)
  note?: string;

  @ApiPropertyOptional({ type: [CaseEvidenceDto], maxItems: 20 })
  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => CaseEvidenceDto)
  evidence?: CaseEvidenceDto[];
}

/**
 * What the reporter gets back.
 *
 * **No case id.** Learning that a report joined an existing case is learning
 * that other people complained about the same thing, which is somebody else's
 * business.
 */
export class ReportReceiptResponse {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty({ enum: CASE_ENTITY_TYPES })
  entityType!: CaseEntityType;

  @ApiProperty({ format: 'uuid' })
  entityId!: string;

  @ApiProperty()
  reason!: string;

  @ApiProperty({ enum: REPORT_STATES })
  state!: ReportState;

  @ApiProperty({ format: 'date-time' })
  createdAt!: string;
}

export class ReportListResponse {
  @ApiProperty({ type: [ReportReceiptResponse] })
  items!: ReportReceiptResponse[];

  @ApiProperty()
  total!: number;
}

export class ReportReasonResponse {
  @ApiProperty()
  key!: string;

  @ApiProperty()
  label!: string;

  @ApiProperty({ nullable: true, type: String })
  description!: string | null;

  @ApiProperty()
  position!: number;

  @ApiProperty({ description: 'Whether a note is mandatory for this reason.' })
  requiresNote!: boolean;
}

export class ReportReasonListResponse {
  @ApiProperty({ type: [ReportReasonResponse] })
  items!: ReportReasonResponse[];
}

export class ReportReasonQueryDto {
  @ApiProperty({ enum: CASE_ENTITY_TYPES })
  @IsIn(CASE_ENTITY_TYPES)
  entityType!: CaseEntityType;

  @ApiPropertyOptional({ description: 'BCP-47. Falls back to `notification.default_locale`.' })
  @IsOptional()
  @IsString()
  @Length(2, 35)
  locale?: string;
}

/** Offset paging, the shape every list in this module uses. */
export class TrustPageQueryDto {
  @ApiPropertyOptional({ minimum: 1, maximum: 100, default: 25 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;

  @ApiPropertyOptional({ minimum: 0, default: 0 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  offset?: number;
}

export class CaseIdParamDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID('4')
  caseId!: string;
}

/**
 * Appealing.
 *
 * The reason is mandatory and has a floor, not just a ceiling: an appeal that
 * says "no" gives the reviewer nothing to review, and a floor is the cheapest
 * way to ask somebody to make their case. Ten characters is
 * `ADMIN_REASON_MIN_LENGTH`, which is the same floor this platform already puts
 * on an administrator's reason — a person appealing a ban is owed at least the
 * same expectation.
 */
export class AppealRequestDto {
  @ApiProperty({ minLength: 10, maxLength: 2000 })
  @IsString()
  @Length(10, 2000)
  reason!: string;
}

/** The subject's own view of their appeal. Never the case's internals. */
export class AppealStatusResponse {
  @ApiProperty({ format: 'uuid' })
  caseId!: string;

  @ApiProperty({ enum: APPEAL_STATUSES })
  appealStatus!: AppealStatus;

  @ApiProperty({ nullable: true, type: String })
  appealReason!: string | null;

  @ApiProperty({ format: 'date-time', nullable: true, type: String })
  appealedAt!: string | null;

  @ApiProperty({ description: 'Whether the case itself is open again.' })
  caseReopened!: boolean;
}
