/**
 * Request shapes for the services routes (P80). class-validator for the global
 * `ValidationPipe` (whitelist, forbid unknown) and the OpenAPI document; every
 * body is then parsed again with its `@jeiger/contracts` schema in the
 * controller, which is where the cross-field rules live (a date exactly when the
 * timing is `on_date`, a range quote's maximum, a choice question's options).
 *
 * Two fields are free-form objects here and structured only by the schema:
 * `answers` (keyed by the category's question keys, which no DTO can know) and
 * an appointment calendar's `windows` (the hours engine's `WeeklyHours`).
 */

import {
  APPOINTMENT_DECISIONS,
  APPOINTMENT_MODES,
  APPOINTMENT_STATUSES,
  LEAD_CREDIT_REASONS,
  LEAD_CREDIT_STATUSES,
  SERVICE_LEAD_STATUSES,
  SERVICE_PROJECT_STATUSES,
  SERVICE_PROJECT_TIMINGS,
  SERVICE_QUESTION_TYPES,
  SERVICE_QUOTE_PRICE_TYPES,
  type AppointmentDecision,
  type AppointmentMode,
  type AppointmentStatus,
  type LeadCreditReason,
  type LeadCreditStatus,
  type ServiceLeadStatus,
  type ServiceProjectStatus,
  type ServiceProjectTiming,
  type ServiceQuestionType,
  type ServiceQuotePriceType,
} from '@jeiger/contracts';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsISO8601,
  IsNumber,
  IsObject,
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

const MAX_MINOR = 1_000_000_000_000;

/* ------------------------------------------------------------------ paging */

export class PageQueryDto {
  @ApiPropertyOptional({ default: 20, minimum: 1, maximum: 100 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;

  @ApiPropertyOptional({ default: 0, minimum: 0 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  offset?: number;
}

export class ProjectListQueryDto extends PageQueryDto {
  @ApiPropertyOptional({ enum: SERVICE_PROJECT_STATUSES })
  @IsOptional()
  @IsIn(SERVICE_PROJECT_STATUSES)
  status?: ServiceProjectStatus;
}

export class AdminProjectListQueryDto extends ProjectListQueryDto {
  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  categoryId?: string;
}

export class LeadListQueryDto extends PageQueryDto {
  @ApiPropertyOptional({ enum: SERVICE_LEAD_STATUSES })
  @IsOptional()
  @IsIn(SERVICE_LEAD_STATUSES)
  status?: ServiceLeadStatus;
}

export class AdminLeadListQueryDto extends LeadListQueryDto {
  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  businessId?: string;
}

export class AppointmentListQueryDto extends PageQueryDto {
  @ApiPropertyOptional({ enum: APPOINTMENT_STATUSES })
  @IsOptional()
  @IsIn(APPOINTMENT_STATUSES)
  status?: AppointmentStatus;
}

export class AdminAppointmentListQueryDto extends AppointmentListQueryDto {
  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  businessId?: string;
}

/* ------------------------------------------------------------------ params */

export class ProjectParamsDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  projectId!: string;
}

export class RegionQueryDto {
  @ApiPropertyOptional({
    example: 'GB',
    description: 'Resolve region-scoped rules as this country sees them.',
  })
  @IsOptional()
  @Matches(/^[A-Z]{2}$/u)
  region?: string;
}

export class QuestionnaireQueryDto {
  @ApiProperty({ format: 'uuid', description: 'The category the project is filed under.' })
  @IsUUID()
  categoryId!: string;
}

/* ----------------------------------------------------------- questionnaire */

export class ServiceQuestionOptionDto {
  @ApiProperty({ maxLength: 40 })
  @IsString()
  @MaxLength(40)
  key!: string;

  @ApiProperty({ maxLength: 120 })
  @IsString()
  @MaxLength(120)
  label!: string;
}

export class ServiceQuestionDto {
  @ApiProperty({ maxLength: 40 })
  @IsString()
  @MaxLength(40)
  key!: string;

  @ApiProperty({ enum: SERVICE_QUESTION_TYPES })
  @IsIn(SERVICE_QUESTION_TYPES)
  type!: ServiceQuestionType;

  @ApiProperty({ maxLength: 200 })
  @IsString()
  @MaxLength(200)
  label!: string;

  @ApiPropertyOptional({ maxLength: 500, nullable: true })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  help?: string | null;

  @ApiProperty()
  @IsBoolean()
  required!: boolean;

  @ApiPropertyOptional({ type: [ServiceQuestionOptionDto], nullable: true })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(30)
  @ValidateNested({ each: true })
  @Type(() => ServiceQuestionOptionDto)
  options?: ServiceQuestionOptionDto[] | null;

  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @IsNumber()
  min?: number | null;

  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @IsNumber()
  max?: number | null;

  @ApiPropertyOptional({ nullable: true, minimum: 1, maximum: 2000 })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(2000)
  maxLength?: number | null;
}

export class ServiceQuestionnaireWriteDto {
  @ApiProperty({ type: [ServiceQuestionDto] })
  @IsArray()
  @ArrayMaxSize(30)
  @ValidateNested({ each: true })
  @Type(() => ServiceQuestionDto)
  questions!: ServiceQuestionDto[];

  @ApiProperty()
  @IsBoolean()
  active!: boolean;
}

/* ----------------------------------------------------------------- project */

export class CoordinatesDto {
  @ApiProperty({ minimum: -90, maximum: 90 })
  @IsNumber()
  @Min(-90)
  @Max(90)
  latitude!: number;

  @ApiProperty({ minimum: -180, maximum: 180 })
  @IsNumber()
  @Min(-180)
  @Max(180)
  longitude!: number;
}

export class ServiceLocationDto {
  @ApiProperty({
    type: CoordinatesDto,
    description: 'Rounded to about 110 m and never shown to a business.',
  })
  @ValidateNested()
  @Type(() => CoordinatesDto)
  coordinates!: CoordinatesDto;

  @ApiProperty({
    maxLength: 200,
    description: 'What a business is told: a town, a postcode district.',
  })
  @IsString()
  @MaxLength(200)
  label!: string;
}

export class ServiceBudgetDto {
  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(MAX_MINOR)
  minMinor?: number | null;

  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(MAX_MINOR)
  maxMinor?: number | null;

  @ApiProperty({ example: 'GBP' })
  @IsString()
  @MinLength(3)
  @MaxLength(3)
  currency!: string;
}

export class ServiceProjectWriteDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  categoryId!: string;

  @ApiProperty({ maxLength: 120 })
  @IsString()
  @MaxLength(120)
  title!: string;

  @ApiProperty({ maxLength: 5000 })
  @IsString()
  @MaxLength(5000)
  description!: string;

  @ApiPropertyOptional({ description: 'Answers keyed by the questionnaire’s question keys.' })
  @IsOptional()
  @IsObject()
  answers?: Record<string, unknown>;

  @ApiProperty({ enum: SERVICE_PROJECT_TIMINGS })
  @IsIn(SERVICE_PROJECT_TIMINGS)
  timing!: ServiceProjectTiming;

  @ApiPropertyOptional({ nullable: true, example: '2026-10-01' })
  @IsOptional()
  @IsString()
  desiredDate?: string | null;

  @ApiPropertyOptional({ type: ServiceBudgetDto, nullable: true })
  @IsOptional()
  @ValidateNested()
  @Type(() => ServiceBudgetDto)
  budget?: ServiceBudgetDto | null;

  @ApiProperty({ type: ServiceLocationDto })
  @ValidateNested()
  @Type(() => ServiceLocationDto)
  location!: ServiceLocationDto;

  @ApiPropertyOptional({
    type: [String],
    format: 'uuid',
    description: 'This project’s own uploads.',
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @IsUUID('all', { each: true })
  photoMediaIds?: string[];

  @ApiPropertyOptional({
    description: 'Let matching businesses nearby find the project (Nearby Jobs).',
  })
  @IsOptional()
  @IsBoolean()
  nearbyOptIn?: boolean;
}

export class ServiceProjectSendDto {
  @ApiProperty({ type: [String], format: 'uuid' })
  @IsArray()
  @ArrayMaxSize(50)
  @IsUUID('all', { each: true })
  businessIds!: string[];

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  nearbyOptIn?: boolean;
}

export class ServiceProjectHireDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  leadId!: string;
}

export class ServiceProjectBroadcastDto {
  @ApiProperty({ maxLength: 2000 })
  @IsString()
  @MaxLength(2000)
  message!: string;
}

export class ServiceProjectCloseDto {
  @ApiPropertyOptional({ maxLength: 500 })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;
}

export class ServiceSuggestDto {
  @ApiProperty({ maxLength: 5000 })
  @IsString()
  @MaxLength(5000)
  description!: string;
}

/* -------------------------------------------------------------------- leads */

export class LeadParamsDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  businessId!: string;

  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  leadId!: string;
}

export class NearbyClaimParamsDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  businessId!: string;

  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  projectId!: string;
}

export class ServiceQuoteWriteDto {
  @ApiProperty({ enum: SERVICE_QUOTE_PRICE_TYPES })
  @IsIn(SERVICE_QUOTE_PRICE_TYPES)
  priceType!: ServiceQuotePriceType;

  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(MAX_MINOR)
  amountMinor?: number | null;

  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(MAX_MINOR)
  maxAmountMinor?: number | null;

  @ApiPropertyOptional({ nullable: true, example: 'GBP' })
  @IsOptional()
  @IsString()
  @MinLength(3)
  @MaxLength(3)
  currency?: string | null;

  @ApiPropertyOptional({ nullable: true, example: '2026-10-01' })
  @IsOptional()
  @IsString()
  earliestStart?: string | null;

  @ApiPropertyOptional({ nullable: true, maxLength: 500 })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  availabilityNote?: string | null;

  @ApiProperty({ maxLength: 2000 })
  @IsString()
  @MaxLength(2000)
  message!: string;
}

export class ServiceLeadDeclineDto {
  @ApiPropertyOptional({ maxLength: 500 })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string;
}

/* ------------------------------------------------- lead credits (TASK-323) */

export class LeadCreditRequestDto {
  @ApiProperty({ enum: LEAD_CREDIT_REASONS })
  @IsIn(LEAD_CREDIT_REASONS)
  reason!: LeadCreditReason;

  @ApiPropertyOptional({ maxLength: 500, description: 'What happened, for the reviewer.' })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;
}

export class LeadCreditListQueryDto extends PageQueryDto {
  @ApiPropertyOptional({ enum: LEAD_CREDIT_STATUSES })
  @IsOptional()
  @IsIn(LEAD_CREDIT_STATUSES)
  status?: LeadCreditStatus;
}

export class LeadCreditDecisionDto {
  @ApiProperty()
  @IsBoolean()
  approve!: boolean;

  @ApiPropertyOptional({
    maxLength: 500,
    description: 'Kept on the request; the business reads it.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;
}

/* ------------------------------------------------------------------ settings */

export class AppointmentSettingsDto {
  @ApiProperty({ enum: APPOINTMENT_MODES })
  @IsIn(APPOINTMENT_MODES)
  mode!: AppointmentMode;

  @ApiPropertyOptional({ nullable: true, maxLength: 500 })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  bookingUrl?: string | null;

  @ApiPropertyOptional({ nullable: true, minimum: 15, maximum: 480 })
  @IsOptional()
  @IsInt()
  @Min(15)
  @Max(480)
  slotMinutes?: number | null;

  @ApiPropertyOptional({
    description:
      'Weekly windows, the hours engine’s shape: `{ "1": [{ "opens": "09:00", "closes": "17:00" }] }`.',
  })
  @IsOptional()
  @IsObject()
  windows?: Record<string, unknown>;
}

export class ServiceSettingsWriteDto {
  @ApiProperty()
  @IsBoolean()
  acceptingLeads!: boolean;

  @ApiProperty()
  @IsBoolean()
  nearbyJobs!: boolean;

  @ApiProperty({ type: AppointmentSettingsDto })
  @ValidateNested()
  @Type(() => AppointmentSettingsDto)
  appointments!: AppointmentSettingsDto;
}

/* -------------------------------------------------------------- appointments */

export class BusinessParamsDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  businessId!: string;
}

export class AppointmentParamsDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  businessId!: string;

  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  appointmentId!: string;
}

export class AppointmentRequestDto {
  @ApiProperty({ format: 'date-time' })
  @IsISO8601({ strict: true })
  startsAt!: string;

  @ApiPropertyOptional({ format: 'uuid', nullable: true })
  @IsOptional()
  @IsUUID()
  leadId?: string | null;

  @ApiPropertyOptional({ maxLength: 500, nullable: true })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string | null;
}

export class AppointmentDecisionDto {
  @ApiProperty({ enum: APPOINTMENT_DECISIONS })
  @IsIn(APPOINTMENT_DECISIONS)
  decision!: AppointmentDecision;
}
