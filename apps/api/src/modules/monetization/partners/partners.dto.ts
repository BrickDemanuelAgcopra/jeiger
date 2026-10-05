/**
 * DTOs for the Certified Partner Program routes (TASK-106a · `MON-3`).
 * `class-validator` shapes each request for the global pipe and OpenAPI; the
 * rules that need more than one field (unique criterion keys, low ≤ high, a
 * reason for a suspension, a corrected value only when upheld) are the
 * contracts schemas', applied by the controllers, so the console and the API
 * cannot disagree about them.
 */

import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateNested,
} from 'class-validator';
import {
  CERTIFICATION_DECISIONS,
  CERTIFICATION_STATES,
  CERTIFIED_PROGRAM_ACTIONS,
  PARTNER_STATEMENT_STATUSES,
  REFERRAL_JOB_STATES,
  type PartnerStatementStatus,
  type CertificationDecision,
  type CertificationState,
  type CertifiedProgramAction,
  type ReferralJobState,
} from '@jeiger/contracts';

import { PARTNERS_MAX_PAGE } from './partners.constants.js';

const KEY = /^[a-z][a-z0-9_]{1,39}$/u;
const COUNTRY = /^[A-Z]{2}$/u;
const CURRENCY = /^[A-Z]{3}$/u;
const MAX_VALUE = 100_000_000_000;

export class ProgramIdParamDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  programId!: string;
}

export class CertificationIdParamDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  certificationId!: string;
}

export class JobIdParamDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  jobId!: string;
}

export class BusinessIdParamDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  businessId!: string;
}

export class BusinessCertificationParamDto extends BusinessIdParamDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  certificationId!: string;
}

export class BusinessJobParamDto extends BusinessIdParamDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  jobId!: string;
}

export class CertifiedCriterionDto {
  @ApiProperty({ example: 'licensed_insured' })
  @Matches(KEY)
  key!: string;

  @ApiProperty({ maxLength: 200 })
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  label!: string;
}

export class FairPriceEstimateDto {
  @ApiProperty({ example: 'water_heater_install' })
  @Matches(KEY)
  key!: string;

  @ApiProperty({ maxLength: 120 })
  @IsString()
  @MinLength(1)
  @MaxLength(120)
  label!: string;

  @ApiProperty({ example: 'CA', description: 'ISO-3166-1 alpha-2.' })
  @Matches(COUNTRY)
  region!: string;

  @ApiProperty({ example: 'CAD' })
  @Matches(CURRENCY)
  currency!: string;

  @ApiProperty({ minimum: 0, description: 'Minor units.' })
  @IsInt()
  @Min(0)
  @Max(MAX_VALUE)
  lowMinor!: number;

  @ApiProperty({ minimum: 0, description: 'Minor units; at least `lowMinor`.' })
  @IsInt()
  @Min(0)
  @Max(MAX_VALUE)
  highMinor!: number;
}

export class UpdateCertifiedProgramDto {
  @ApiProperty({ maxLength: 120 })
  @IsString()
  @MinLength(1)
  @MaxLength(120)
  name!: string;

  @ApiProperty({ type: String, nullable: true, maxLength: 2000 })
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  description!: string | null;

  @ApiProperty({ maxLength: 40, example: 'Certified Plumber' })
  @IsString()
  @MinLength(1)
  @MaxLength(40)
  badgeLabel!: string;

  @ApiProperty({ type: [CertifiedCriterionDto], minItems: 1, maxItems: 20 })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(20)
  @ValidateNested({ each: true })
  @Type(() => CertifiedCriterionDto)
  criteria!: CertifiedCriterionDto[];

  @ApiProperty({ type: [FairPriceEstimateDto], maxItems: 200 })
  @IsArray()
  @ArrayMaxSize(200)
  @ValidateNested({ each: true })
  @Type(() => FairPriceEstimateDto)
  estimates!: FairPriceEstimateDto[];
}

export class CreateCertifiedProgramDto extends UpdateCertifiedProgramDto {
  @ApiProperty({ format: 'uuid', description: 'The service category; one program per category.' })
  @IsUUID()
  categoryId!: string;
}

export class CertifiedProgramTransitionDto {
  @ApiProperty({ enum: CERTIFIED_PROGRAM_ACTIONS })
  @IsIn(CERTIFIED_PROGRAM_ACTIONS)
  action!: CertifiedProgramAction;
}

export class EstimatesQueryDto {
  @ApiProperty({ example: 'CA', description: 'The country whose ranges to show.' })
  @Matches(COUNTRY)
  region!: string;
}

export class CertificationListQueryDto {
  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  programId?: string;

  @ApiPropertyOptional({ enum: CERTIFICATION_STATES })
  @IsOptional()
  @IsIn(CERTIFICATION_STATES)
  state?: CertificationState;

  @ApiPropertyOptional({ format: 'uuid', description: 'The last id of the previous page.' })
  @IsOptional()
  @IsUUID()
  after?: string;

  @ApiPropertyOptional({ minimum: 1, maximum: PARTNERS_MAX_PAGE })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(PARTNERS_MAX_PAGE)
  limit?: number;
}

export class ReferralJobListQueryDto {
  @ApiPropertyOptional({ enum: REFERRAL_JOB_STATES })
  @IsOptional()
  @IsIn(REFERRAL_JOB_STATES)
  state?: ReferralJobState;

  @ApiPropertyOptional({ format: 'uuid', description: 'The last id of the previous page.' })
  @IsOptional()
  @IsUUID()
  after?: string;

  @ApiPropertyOptional({ minimum: 1, maximum: PARTNERS_MAX_PAGE })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(PARTNERS_MAX_PAGE)
  limit?: number;
}

export class BusinessPageQueryDto {
  @ApiPropertyOptional({ format: 'uuid', description: 'The last id of the previous page.' })
  @IsOptional()
  @IsUUID()
  after?: string;

  @ApiPropertyOptional({ minimum: 1, maximum: PARTNERS_MAX_PAGE })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(PARTNERS_MAX_PAGE)
  limit?: number;
}

export class CertificationApplyDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  programId!: string;
}

export class AuditResultDto {
  @ApiProperty({ example: 'licensed_insured' })
  @Matches(KEY)
  criterionKey!: string;

  @ApiProperty()
  @IsBoolean()
  passed!: boolean;

  @ApiProperty({ type: String, nullable: true, maxLength: 1000 })
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  note!: string | null;
}

export class CertificationAuditDto {
  @ApiProperty({ type: [AuditResultDto], description: 'One result per criterion of the program.' })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(20)
  @ValidateNested({ each: true })
  @Type(() => AuditResultDto)
  results!: AuditResultDto[];

  @ApiProperty({ type: String, nullable: true, maxLength: 2000 })
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  note!: string | null;
}

export class CertificationDecisionDto {
  @ApiProperty({ enum: CERTIFICATION_DECISIONS })
  @IsIn(CERTIFICATION_DECISIONS)
  action!: CertificationDecision;

  @ApiProperty({
    type: String,
    nullable: true,
    maxLength: 1000,
    description: 'Required to reject, suspend or revoke.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  reason!: string | null;
}

export class ReferralValueReportDto {
  @ApiProperty({ minimum: 0, description: 'What the job was worth, in minor units.' })
  @IsInt()
  @Min(0)
  @Max(MAX_VALUE)
  valueMinor!: number;

  @ApiProperty({ example: 'CAD' })
  @Matches(CURRENCY)
  currency!: string;
}

export class ReferralDisputeDto {
  @ApiProperty({ maxLength: 1000 })
  @IsString()
  @MinLength(1)
  @MaxLength(1000)
  reason!: string;
}

export class ReferralDisputeResolutionDto {
  @ApiProperty({ enum: ['upheld', 'rejected'] })
  @IsIn(['upheld', 'rejected'])
  outcome!: 'upheld' | 'rejected';

  @ApiProperty({
    type: Number,
    nullable: true,
    minimum: 0,
    description: 'The corrected value when upheld (0 waives the commission); null when rejected.',
  })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(MAX_VALUE)
  valueMinor!: number | null;

  @ApiProperty({ maxLength: 1000 })
  @IsString()
  @MinLength(1)
  @MaxLength(1000)
  note!: string;
}

/* ------------------------------------------------- partner billing (TASK-106b) */

export class StatementParamDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  statementId!: string;
}

export class BusinessStatementParamDto extends BusinessIdParamDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  statementId!: string;
}

export class PartnerStatementPayDto {
  @ApiPropertyOptional({ format: 'uuid', description: 'One of the caller’s own saved methods.' })
  @IsOptional()
  @IsUUID()
  paymentMethodId?: string;
}

export class PartnerStatementListQueryDto {
  @ApiPropertyOptional({ enum: PARTNER_STATEMENT_STATUSES })
  @IsOptional()
  @IsIn(PARTNER_STATEMENT_STATUSES)
  status?: PartnerStatementStatus;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  businessId?: string;

  @ApiPropertyOptional({ format: 'uuid', description: 'The last id of the previous page.' })
  @IsOptional()
  @IsUUID()
  after?: string;

  @ApiPropertyOptional({ minimum: 1, maximum: PARTNERS_MAX_PAGE })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(PARTNERS_MAX_PAGE)
  limit?: number;
}
