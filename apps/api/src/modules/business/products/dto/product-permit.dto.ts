/**
 * Permit request and response shapes — TASK-295 (`BIZ-12` D, PDD §8.15 D).
 *
 * `class-validator` for what a route accepts (the global pipe's `whitelist` and
 * `forbidNonWhitelisted`), and the contracts' `.strict()` `PermitFileSchema` /
 * `PermitDecisionSchema` applied in the controller to a plain object built from
 * the fields sent (never the DTO instance, whose unsent optional fields are own
 * `undefined` properties — TASK-196).
 */

import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Matches,
  Max,
  Min,
} from 'class-validator';
import {
  PERMIT_KINDS,
  PERMIT_LEVELS,
  PERMIT_MAX_PROOFS,
  PERMIT_NOTE_MAX_LENGTH,
  PERMIT_NUMBER_MAX_LENGTH,
  PERMIT_STATUSES,
  type PermitKind,
  type PermitLevel,
  type PermitStatus,
} from '@jeiger/contracts';

/* ------------------------------------------------------------------ params */

export class BusinessPermitParamDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID('4')
  businessId!: string;

  @ApiProperty({ format: 'uuid' })
  @IsUUID('4')
  permitId!: string;
}

export class BusinessProductPermitParamDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID('4')
  businessId!: string;

  @ApiProperty({ format: 'uuid' })
  @IsUUID('4')
  productId!: string;

  @ApiProperty({ format: 'uuid' })
  @IsUUID('4')
  permitId!: string;
}

export class AdminPermitParamDto {
  @ApiProperty({ enum: PERMIT_LEVELS })
  @IsIn(PERMIT_LEVELS)
  level!: PermitLevel;

  @ApiProperty({ format: 'uuid' })
  @IsUUID('4')
  permitId!: string;
}

/* ------------------------------------------------------------------ writes */

/** File a permit: its kind, number, expiry date and one to five proof files. */
export class FilePermitDto {
  @ApiProperty({ enum: PERMIT_KINDS })
  @IsIn(PERMIT_KINDS)
  permitKind!: PermitKind;

  @ApiProperty({ maxLength: PERMIT_NUMBER_MAX_LENGTH, description: 'As printed: "FR-123456".' })
  @IsString()
  @Length(1, PERMIT_NUMBER_MAX_LENGTH)
  number!: string;

  @ApiProperty({ format: 'date', description: '`yyyy-mm-dd`; the permit is valid through it.' })
  @IsString()
  @Matches(/^\d{4}-\d{2}-\d{2}$/u)
  expiresOn!: string;

  @ApiProperty({
    type: [String],
    format: 'uuid',
    description: '`permit` media owned by the business — photos or scans of the permit.',
  })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(PERMIT_MAX_PROOFS)
  @IsUUID('4', { each: true })
  proofMediaIds!: string[];
}

/** An administrator's decision. A rejection says why. */
export class DecidePermitDto {
  @ApiProperty({ enum: ['approved', 'rejected'] })
  @IsIn(['approved', 'rejected'])
  status!: 'approved' | 'rejected';

  @ApiPropertyOptional({
    maxLength: PERMIT_NOTE_MAX_LENGTH,
    description: 'Shown to the business. Required for a rejection.',
  })
  @IsOptional()
  @IsString()
  @Length(1, PERMIT_NOTE_MAX_LENGTH)
  note?: string;
}

/** `GET /admin/permits` — the review queue. */
export class AdminPermitQueryDto {
  @ApiPropertyOptional({ enum: PERMIT_STATUSES, description: 'Absent: every status.' })
  @IsOptional()
  @IsIn(PERMIT_STATUSES)
  status?: PermitStatus;

  @ApiPropertyOptional({ enum: PERMIT_KINDS })
  @IsOptional()
  @IsIn(PERMIT_KINDS)
  kind?: PermitKind;

  @ApiPropertyOptional({ enum: PERMIT_LEVELS })
  @IsOptional()
  @IsIn(PERMIT_LEVELS)
  level?: PermitLevel;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID('4')
  businessId?: string;

  @ApiPropertyOptional({ minimum: 1, maximum: 100, default: 20 })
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

/* --------------------------------------------------------------- responses */

export class PermitResponse {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ enum: PERMIT_LEVELS }) level!: PermitLevel;
  @ApiProperty({ format: 'uuid' }) businessId!: string;
  @ApiProperty({ type: String, format: 'uuid', nullable: true }) productId!: string | null;
  @ApiProperty({ enum: PERMIT_KINDS }) permitKind!: PermitKind;
  @ApiProperty() number!: string;
  @ApiProperty({ format: 'date' }) expiresOn!: string;
  @ApiProperty({ type: [String], format: 'uuid' }) proofMediaIds!: string[];
  @ApiPropertyOptional({
    type: [String],
    description:
      'Short-lived signed URLs of the proofs that are images moderation has not rejected.',
  })
  proofUrls?: string[];
  @ApiProperty({ enum: PERMIT_STATUSES }) status!: PermitStatus;
  @ApiProperty({ type: String, nullable: true }) note!: string | null;
  @ApiProperty({ type: String, nullable: true }) reviewedAt!: string | null;
  @ApiProperty() createdAt!: string;
  @ApiProperty() updatedAt!: string;
}

export class PermitListResponse {
  @ApiProperty({ type: [PermitResponse] }) items!: PermitResponse[];
}

export class PermitCancelResponse {
  @ApiProperty({ type: PermitResponse }) permit!: PermitResponse;
  @ApiProperty({ description: 'Live products that went back to draft because of the withdrawal.' })
  unpublished!: number;
}

export class AdminPermitResponse extends PermitResponse {
  @ApiProperty({ type: String, nullable: true }) businessName!: string | null;
  @ApiProperty({ type: String, nullable: true }) productName!: string | null;
}

export class AdminPermitPageResponse {
  @ApiProperty({ type: [AdminPermitResponse] }) items!: AdminPermitResponse[];
  @ApiProperty() total!: number;
}

export class ProductPermitRequirementResponse {
  @ApiProperty({ enum: PERMIT_KINDS }) permitKind!: PermitKind;
  @ApiProperty({ enum: PERMIT_LEVELS }) level!: PermitLevel;
  @ApiProperty() required!: boolean;
  @ApiProperty({ type: PermitResponse, nullable: true }) permit!: PermitResponse | null;
  @ApiProperty({ description: 'Approved and not expired today.' }) live!: boolean;
}

export class ProductPermitStateResponse {
  @ApiProperty({ type: [ProductPermitRequirementResponse] })
  requirements!: ProductPermitRequirementResponse[];
  @ApiProperty({
    enum: PERMIT_KINDS,
    isArray: true,
    description: 'Required kinds that stop publishing today.',
  })
  blocks!: PermitKind[];
}

/** What a shopper sees: kind, label, number, issuer — never a proof. */
export class PublicPermitResponse {
  @ApiProperty({ enum: PERMIT_KINDS }) kind!: PermitKind;
  @ApiProperty() label!: string;
  @ApiProperty() number!: string;
  @ApiProperty() issuer!: string;
}
