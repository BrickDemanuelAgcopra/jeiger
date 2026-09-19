/**
 * Person verification (P70 · `VER-1`) at the Nest boundary. Each class mirrors
 * a schema in `@jeiger/contracts/verification.ts`; the controllers parse the
 * decision body with the contracts schema as well, because "a rejection needs a
 * code" is a discriminated union `class-validator` states badly.
 */

import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
import {
  ADMIN_REASON_MIN_LENGTH,
  ID_DOCUMENT_TYPES,
  PERSON_VERIFICATION_KINDS,
  PERSON_VERIFICATION_STATUSES,
  VERIFICATION_BLOCKED_REASONS,
  VERIFICATION_REJECTION_CODES,
  type IdDocumentType,
  type PersonVerificationKind,
  type PersonVerificationStatus,
  type VerificationRejectionCode,
} from '@jeiger/contracts';

/* ------------------------------------------------------------------ owner */

export class StartPhotoVerificationDto {
  @ApiProperty({
    format: 'uuid',
    description:
      'A selfie uploaded through `POST /media` with `ownerType: "verification"` and your own account id.',
  })
  @IsUUID()
  selfieMediaId!: string;
}

export class StartIdVerificationDto {
  @ApiProperty({
    enum: ID_DOCUMENT_TYPES,
    description: 'Must be in `verification.id_accepted_documents` at your region.',
  })
  @IsIn(ID_DOCUMENT_TYPES)
  documentType!: IdDocumentType;
}

export class PersonVerificationAttemptResponse {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ enum: PERSON_VERIFICATION_KINDS }) kind!: PersonVerificationKind;
  @ApiProperty({ enum: PERSON_VERIFICATION_STATUSES }) status!: PersonVerificationStatus;
  @ApiProperty({ enum: VERIFICATION_REJECTION_CODES, nullable: true, type: String })
  rejectionCode!: VerificationRejectionCode | null;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
  @ApiProperty({ format: 'date-time', nullable: true, type: String }) decidedAt!: string | null;
}

export class IdVerificationSessionResponse {
  @ApiProperty({ format: 'uuid' }) attemptId!: string;
  @ApiProperty({ description: 'Where to finish at the provider. Shown once.' }) url!: string;
}

class KindSummaryResponse {
  @ApiProperty({ description: 'The kind’s flag is on where you are.' }) available!: boolean;
  @ApiProperty({ description: 'You hold the kind’s badge.' }) verified!: boolean;
  @ApiProperty({ type: PersonVerificationAttemptResponse, nullable: true })
  latest!: PersonVerificationAttemptResponse | null;
  @ApiProperty() canStart!: boolean;
  @ApiProperty({ enum: VERIFICATION_BLOCKED_REASONS, nullable: true, type: String })
  blockedReason!: (typeof VERIFICATION_BLOCKED_REASONS)[number] | null;
  @ApiProperty({ format: 'date-time', nullable: true, type: String }) retryAt!: string | null;
}

export class PhotoSummaryResponse extends KindSummaryResponse {
  @ApiProperty({ description: 'Date Mode needs a photo verification where you are.' })
  requiredForDateMode!: boolean;
}

export class IdSummaryResponse extends KindSummaryResponse {
  @ApiProperty({ enum: ID_DOCUMENT_TYPES, isArray: true }) acceptedDocuments!: IdDocumentType[];
}

export class MyVerificationResponse {
  @ApiProperty({ type: PhotoSummaryResponse }) photo!: PhotoSummaryResponse;
  @ApiProperty({ type: IdSummaryResponse }) id!: IdSummaryResponse;
}

/* ------------------------------------------------------------------ admin */

export class AdminVerificationQueueQueryDto {
  @ApiPropertyOptional({
    enum: PERSON_VERIFICATION_STATUSES,
    description:
      'Default `review` — the attempts waiting for a person — unless `underage=true`, which ' +
      'defaults to every status.',
  })
  @IsOptional()
  @IsIn(PERSON_VERIFICATION_STATUSES)
  status?: PersonVerificationStatus;

  @ApiPropertyOptional({ enum: PERSON_VERIFICATION_KINDS })
  @IsOptional()
  @IsIn(PERSON_VERIFICATION_KINDS)
  kind?: PersonVerificationKind;

  @ApiPropertyOptional({
    type: Boolean,
    description:
      'P74. `true` lists the under-age escalations — attempts whose age signal fired, each with ' +
      'its Trust & Safety case — in **every** status unless `status` narrows it.',
  })
  @IsOptional()
  // A query value is a string: `'true'`/`'false'` only, anything else stays a
  // string and fails `@IsBoolean()` rather than silently meaning "no filter".
  @Transform(({ value }: { value: unknown }) =>
    value === 'true' ? true : value === 'false' ? false : value,
  )
  @IsBoolean()
  underage?: boolean;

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

export class AdminVerificationAttemptParamDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  attemptId!: string;
}

export class AdminVerificationUserParamDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  userId!: string;
}

export class AdminVerificationDecisionDto {
  @ApiProperty({ enum: ['approve', 'reject'] })
  @IsIn(['approve', 'reject'])
  decision!: 'approve' | 'reject';

  @ApiPropertyOptional({ enum: VERIFICATION_REJECTION_CODES, description: 'Required to reject.' })
  @IsOptional()
  @IsIn(VERIFICATION_REJECTION_CODES)
  rejectionCode?: VerificationRejectionCode;

  @ApiProperty({
    description: 'Why — written to admin_audit.',
    minLength: ADMIN_REASON_MIN_LENGTH,
    maxLength: 500,
  })
  @IsString()
  @MinLength(ADMIN_REASON_MIN_LENGTH)
  @MaxLength(500)
  reason!: string;
}

export class AdminReverifyDto {
  @ApiProperty({ enum: PERSON_VERIFICATION_KINDS })
  @IsIn(PERSON_VERIFICATION_KINDS)
  kind!: PersonVerificationKind;

  @ApiProperty({
    description: 'Why — written to admin_audit.',
    minLength: ADMIN_REASON_MIN_LENGTH,
    maxLength: 500,
  })
  @IsString()
  @MinLength(ADMIN_REASON_MIN_LENGTH)
  @MaxLength(500)
  reason!: string;
}

export class AdminPersonVerificationResponse {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ format: 'uuid' }) userId!: string;
  @ApiProperty({ enum: PERSON_VERIFICATION_KINDS }) kind!: PersonVerificationKind;
  @ApiProperty({ enum: PERSON_VERIFICATION_STATUSES }) status!: PersonVerificationStatus;
  @ApiProperty() provider!: string;
  @ApiProperty({ nullable: true, type: Number, minimum: 0, maximum: 1 })
  compareScore!: number | null;
  @ApiProperty() underageSuspected!: boolean;
  @ApiProperty({ type: [String] }) signals!: string[];
  @ApiProperty({ enum: ID_DOCUMENT_TYPES, nullable: true, type: String })
  documentType!: IdDocumentType | null;
  @ApiProperty({ nullable: true, type: String }) documentCountry!: string | null;
  @ApiProperty({ enum: VERIFICATION_REJECTION_CODES, nullable: true, type: String })
  rejectionCode!: VerificationRejectionCode | null;
  @ApiProperty({ nullable: true, type: String }) note!: string | null;
  @ApiProperty({ format: 'uuid', nullable: true, type: String }) decidedBy!: string | null;
  @ApiProperty({ format: 'date-time', nullable: true, type: String }) decidedAt!: string | null;
  @ApiProperty({ format: 'uuid', nullable: true, type: String }) caseId!: string | null;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
  @ApiProperty({ format: 'date-time' }) updatedAt!: string;
}

export class AdminVerificationPageResponse {
  @ApiProperty({ type: [AdminPersonVerificationResponse] })
  items!: AdminPersonVerificationResponse[];
  @ApiProperty() total!: number;
  @ApiProperty({ description: 'Open attempts per status, for the console header.' })
  open!: Record<string, number>;
}

export class VerificationEvidenceImageResponse {
  @ApiProperty({ format: 'uuid' }) mediaId!: string;
  @ApiProperty({ description: 'Short-lived signed URL.' }) url!: string;
}

export class AdminPersonVerificationDetailResponse {
  @ApiProperty({ type: AdminPersonVerificationResponse }) attempt!: AdminPersonVerificationResponse;
  @ApiProperty({ type: VerificationEvidenceImageResponse, nullable: true })
  selfie!: VerificationEvidenceImageResponse | null;
  @ApiProperty({ type: [VerificationEvidenceImageResponse] })
  profilePhotos!: VerificationEvidenceImageResponse[];
}

export class AdminUserVerificationsResponse {
  @ApiProperty({ type: [AdminPersonVerificationResponse] })
  items!: AdminPersonVerificationResponse[];
}
