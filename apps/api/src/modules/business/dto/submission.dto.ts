/**
 * Submissions, reports and verifications at the boundary (`BIZ-2`, `BIZ-7`,
 * `VER-2`, feature map §8, §30).
 *
 * The submission body is `@IsObject()` and parsed by
 * `BusinessSubmissionPayloadSchema` in the service, because it is a
 * **discriminated union of seven shapes** — a claim needs evidence, a
 * relocation needs an address, a name change needs a name — and
 * `class-validator` cannot express "these fields are required *if* `kind` is
 * `relocation`" without seven DTO classes and a manual dispatch that would
 * disagree with the zod schema `apps/web` validates against.
 *
 * What the DTO still does, and why it is not skipped: the global
 * `ValidationPipe` runs with `forbidNonWhitelisted`, so an undeclared top-level
 * field is a 400 before any code sees it, and `kind` is checked here so the
 * Swagger document lists the seven values.
 */

import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsISO8601,
  IsIn,
  IsInt,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Max,
  Min,
  ValidateNested,
} from 'class-validator';
import {
  BUSINESS_REPORT_KINDS,
  BUSINESS_STATUSES,
  BUSINESS_REPORT_STATUSES,
  BUSINESS_SUBMISSION_KINDS,
  REBRAND_OUTCOMES,
  SUBMISSION_STATUSES,
  VERIFICATION_KINDS,
  VERIFICATION_STATUSES,
  type BusinessReportKind,
  type BusinessReportStatus,
  type BusinessSubmissionKind,
  type RebrandOutcome,
  type SubmissionStatus,
  type VerificationKind,
  type VerificationStatus,
} from '@jeiger/contracts';

/* ------------------------------------------------------------- submissions */

export class SubmitBusinessDto {
  @ApiProperty({
    enum: BUSINESS_SUBMISSION_KINDS,
    description: 'Which of feature map §8’s flows this is. Decides the rest of the payload.',
  })
  @IsIn(BUSINESS_SUBMISSION_KINDS)
  kind!: BusinessSubmissionKind;

  @ApiProperty({
    description:
      'The rest of the submission, shaped by `kind` and validated against ' +
      '`BusinessSubmissionPayloadSchema`. An `add` carries name, categories, address, pin and ' +
      'contact email; a `claim` carries the business id, evidence and a statement.',
  })
  @IsObject()
  payload!: Record<string, unknown>;
}

export class SubmissionParamDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID('4')
  submissionId!: string;
}

export class VerifySubmissionEmailDto {
  @ApiProperty({ description: 'The single-use token from the verification email.' })
  @IsString()
  @Length(8, 200)
  token!: string;
}

export class DecideSubmissionDto {
  @ApiProperty({ enum: ['approved', 'rejected', 'needs_info'] })
  @IsIn(['approved', 'rejected', 'needs_info'])
  status!: 'approved' | 'rejected' | 'needs_info';

  @ApiPropertyOptional({ description: 'Shown to the submitter and written to `admin_audit`.' })
  @IsOptional()
  @IsString()
  @Length(1, 2_000)
  note?: string;

  @ApiPropertyOptional({
    enum: REBRAND_OUTCOMES,
    description:
      'Feature map §8’s “new-listing vs existing decision”, on a rebrand or relocation. The ' +
      'administrator’s call overrides the business’s stated preference.',
  })
  @IsOptional()
  @IsIn(REBRAND_OUTCOMES)
  outcome?: RebrandOutcome;

  @ApiPropertyOptional({ format: 'uuid', description: 'The listing this one duplicates.' })
  @IsOptional()
  @IsUUID('4')
  duplicateOfId?: string;
}

export class SubmissionQueryDto {
  @ApiPropertyOptional({ enum: SUBMISSION_STATUSES })
  @IsOptional()
  @IsIn(SUBMISSION_STATUSES)
  status?: SubmissionStatus;

  @ApiPropertyOptional({ enum: BUSINESS_SUBMISSION_KINDS })
  @IsOptional()
  @IsIn(BUSINESS_SUBMISSION_KINDS)
  kind?: BusinessSubmissionKind;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID('4')
  businessId?: string;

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

export class SubmissionResponse {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ enum: BUSINESS_SUBMISSION_KINDS }) kind!: string;
  @ApiProperty({ format: 'uuid', nullable: true }) businessId!: string | null;
  @ApiProperty({ enum: SUBMISSION_STATUSES }) status!: string;
  @ApiProperty() payload!: unknown;
  @ApiProperty({ format: 'uuid', nullable: true }) duplicateOfId!: string | null;
  @ApiProperty({ nullable: true }) duplicateScore!: number | null;
  @ApiProperty({ enum: REBRAND_OUTCOMES, nullable: true }) outcome!: string | null;
  @ApiProperty({ nullable: true }) decisionNote!: string | null;
  @ApiProperty({ format: 'uuid', nullable: true }) decidedBy!: string | null;
  @ApiProperty({ format: 'date-time', nullable: true }) decidedAt!: string | null;
  @ApiProperty({
    format: 'date-time',
    nullable: true,
    description: 'Feature map §8’s “email verify”. Null until the link is redeemed.',
  })
  emailVerifiedAt!: string | null;
  @ApiProperty({
    format: 'date-time',
    nullable: true,
    description:
      'An approval pressed before the address was proven (TASK-254). The listing is ' +
      'published the moment the link is opened; null when no approval is waiting.',
  })
  approvalHeldAt!: string | null;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
}

/**
 * One scored duplicate candidate, for the review queue (`BIZ-2`).
 *
 * Recomputed at the thresholds in force now rather than read back from the
 * submission row — see `DuplicateDetectionService.suggestionsFor` — which is
 * why `recordedAtIntake` exists: it is the one the row remembers, and an
 * operator comparing the two is comparing a decision made then with the rule
 * that applies today.
 */
export class DuplicateSuggestionResponse {
  @ApiProperty({ format: 'uuid' }) businessId!: string;
  @ApiProperty() name!: string;
  @ApiProperty() slug!: string;
  @ApiProperty({ enum: BUSINESS_STATUSES }) status!: string;
  @ApiProperty({ minimum: 0, maximum: 1 }) score!: number;
  @ApiProperty({ enum: ['distinct', 'review', 'duplicate'] }) verdict!: string;

  @ApiProperty({ minimum: 0, maximum: 1, description: 'Folded-name similarity, 0–1.' })
  nameSimilarity!: number;

  @ApiProperty({
    type: Number,
    nullable: true,
    description: 'Metres between the pins; null when either side has none.',
  })
  distanceM!: number | null;

  @ApiProperty({ description: 'A matching phone is decisive on its own — the score is 1.' })
  phoneMatches!: boolean;

  @ApiProperty({ description: 'True for the candidate recorded on the submission at intake.' })
  recordedAtIntake!: boolean;
}

export class DuplicateSuggestionsResponse {
  @ApiProperty({ type: [DuplicateSuggestionResponse] })
  items!: DuplicateSuggestionResponse[];

  @ApiProperty({
    type: String,
    format: 'uuid',
    nullable: true,
    description: 'What the row recorded at intake, or null if nothing reached review then.',
  })
  recordedDuplicateOfId!: string | null;

  @ApiProperty({
    type: Number,
    nullable: true,
    description: 'The score recorded at intake, which the thresholds may since have changed.',
  })
  recordedScore!: number | null;
}

export class SubmissionPageResponse {
  @ApiProperty({ type: [SubmissionResponse] }) items!: SubmissionResponse[];
  @ApiProperty() total!: number;
}

/* ----------------------------------------------------------------- reports */

export class CreateReportDto {
  @ApiProperty({ enum: BUSINESS_REPORT_KINDS })
  @IsIn(BUSINESS_REPORT_KINDS)
  kind!: BusinessReportKind;

  @ApiProperty({
    description:
      'A `duplicate` names `duplicateOfId`; a `fraud` names a `reason`; a `suggested_edit` ' +
      'carries `changes` in the shape of a listing PATCH.',
  })
  @IsObject()
  payload!: Record<string, unknown>;
}

export class ReportParamDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID('4')
  reportId!: string;
}

export class ResolveReportDto {
  @ApiProperty({ enum: ['investigating', 'actioned', 'dismissed'] })
  @IsIn(['investigating', 'actioned', 'dismissed'])
  status!: 'investigating' | 'actioned' | 'dismissed';

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @Length(1, 2_000)
  resolution?: string | null;
}

export class ReportQueryDto {
  @ApiPropertyOptional({ enum: BUSINESS_REPORT_STATUSES })
  @IsOptional()
  @IsIn(BUSINESS_REPORT_STATUSES)
  status?: BusinessReportStatus;

  @ApiPropertyOptional({
    enum: BUSINESS_REPORT_KINDS,
    description:
      '`suggested_edit` is §8’s edit-review queue; `duplicate` and `fraud` are its ' +
      'investigation queue.',
  })
  @IsOptional()
  @IsIn(BUSINESS_REPORT_KINDS)
  kind?: BusinessReportKind;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID('4')
  businessId?: string;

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

export class ReportResponse {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ format: 'uuid' }) businessId!: string;
  @ApiProperty({ enum: BUSINESS_REPORT_KINDS }) kind!: string;
  @ApiProperty({ enum: ['edit_review', 'investigation'] }) queue!: string;
  @ApiProperty({ format: 'uuid', nullable: true }) reporterUserId!: string | null;
  @ApiProperty({ enum: BUSINESS_REPORT_STATUSES }) status!: string;
  @ApiProperty() payload!: unknown;
  @ApiProperty({ nullable: true }) resolution!: string | null;
  @ApiProperty({ format: 'uuid', nullable: true, description: 'The P25 case, once one is opened.' })
  caseId!: string | null;
  @ApiProperty({ format: 'date-time', nullable: true }) decidedAt!: string | null;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
}

export class ReportPageResponse {
  @ApiProperty({ type: [ReportResponse] }) items!: ReportResponse[];
  @ApiProperty() total!: number;
}

/* ----------------------------------------------------------- verifications */

/** TASK-327 · what a licence request is a licence for. */
export class LicenceDetailsDto {
  @ApiProperty({ description: 'What the licence permits: "Electrician", "General contractor".' })
  @IsString()
  @Length(1, 120)
  trade!: string;

  @ApiProperty({ description: 'The body that issued it.' })
  @IsString()
  @Length(1, 160)
  issuingAuthority!: string;

  @ApiProperty({ description: 'Where it is valid, as the document says.' })
  @IsString()
  @Length(1, 120)
  region!: string;
}

export class SubmitVerificationDto {
  @ApiProperty({ enum: VERIFICATION_KINDS })
  @IsIn(VERIFICATION_KINDS)
  kind!: VerificationKind;

  @ApiProperty({
    type: [String],
    format: 'uuid',
    description: '`media` ids (P17) — private bucket, magic-byte checked, signed URLs.',
  })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(10)
  @IsUUID('4', { each: true })
  documentMediaIds!: string[];

  @ApiPropertyOptional({ description: 'A licence number, a registration number.' })
  @IsOptional()
  @IsString()
  @Length(1, 120)
  reference?: string | null;

  @ApiPropertyOptional({
    format: 'date-time',
    description: 'When the document expires. The badge expires with it.',
  })
  @IsOptional()
  @IsISO8601({ strict: true })
  expiresAt?: string | null;

  @ApiPropertyOptional({
    type: LicenceDetailsDto,
    nullable: true,
    description:
      'TASK-327. What a `license` request is a licence for; refused on any other kind. The number is `reference` and the expiry `expiresAt`.',
  })
  @IsOptional()
  @ValidateNested()
  @Type(() => LicenceDetailsDto)
  licence?: LicenceDetailsDto | null;
}

export class VerificationParamDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID('4')
  verificationId!: string;
}

export class DecideVerificationDto {
  @ApiProperty({ enum: ['approved', 'rejected'] })
  @IsIn(['approved', 'rejected'])
  status!: 'approved' | 'rejected';

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @Length(1, 2_000)
  note?: string;

  @ApiPropertyOptional({ format: 'date-time' })
  @IsOptional()
  @IsISO8601({ strict: true })
  expiresAt?: string | null;
}

export class VerificationQueryDto {
  @ApiPropertyOptional({ enum: VERIFICATION_STATUSES })
  @IsOptional()
  @IsIn(VERIFICATION_STATUSES)
  status?: VerificationStatus;

  @ApiPropertyOptional({ enum: VERIFICATION_KINDS })
  @IsOptional()
  @IsIn(VERIFICATION_KINDS)
  kind?: VerificationKind;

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

export class VerificationResponse {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ enum: ['business', 'user'] }) subjectType!: string;
  @ApiProperty({ format: 'uuid' }) subjectId!: string;
  @ApiProperty({ enum: VERIFICATION_KINDS }) kind!: string;
  @ApiProperty({ enum: VERIFICATION_STATUSES }) status!: string;
  @ApiProperty({ type: [String], format: 'uuid' }) documentMediaIds!: string[];
  @ApiProperty({ nullable: true }) reference!: string | null;
  @ApiProperty({ nullable: true }) note!: string | null;
  @ApiProperty({ format: 'date-time', nullable: true }) decidedAt!: string | null;
  @ApiProperty({ format: 'date-time', nullable: true }) expiresAt!: string | null;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
}

export class VerificationPageResponse {
  @ApiProperty({ type: [VerificationResponse] }) items!: VerificationResponse[];
  @ApiProperty() total!: number;
}
