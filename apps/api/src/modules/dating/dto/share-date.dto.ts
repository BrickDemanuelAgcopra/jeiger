/**
 * Share Date (P69 · `DATE-6`) at the Nest boundary. The DTOs mirror
 * `DateShareWriteSchema` and friends in `@jeiger/contracts`; the controller
 * parses the body with the contracts schema as well, because "an address or
 * a number, never both" is a rule `class-validator` states badly.
 */

import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Matches,
  Max,
  Min,
  ValidateNested,
} from 'class-validator';
import { DATE_SHARE_CHANNELS } from '@jeiger/contracts';

/** The token's shape: 256 bits as base64url. */
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/u;

export class DateShareContactDto {
  @ApiProperty({ maxLength: 80 })
  @IsString()
  @Length(1, 80)
  name!: string;

  @ApiPropertyOptional({ description: 'An address or a number, not both. Encrypted at rest.' })
  @IsOptional()
  @IsString()
  @Length(3, 254)
  email?: string;

  @ApiPropertyOptional({ description: 'E.164. Encrypted at rest; never logged.' })
  @IsOptional()
  @IsString()
  @Length(4, 32)
  phone?: string;
}

export class CreateDateShareDto {
  @ApiPropertyOptional({
    type: [DateShareContactDto],
    description:
      'Trusted contacts JEIGER sends the link to, by email or SMS — at most ' +
      '`share_date.max_contacts`. Leave it out to only receive the link yourself.',
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @ValidateNested({ each: true })
  @Type(() => DateShareContactDto)
  contacts?: DateShareContactDto[];
}

export class DateShareEventParamDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID('4')
  eventId!: string;
}

export class DateShareTokenQueryDto {
  @ApiProperty({ description: 'The token from the Share Date link.' })
  @IsString()
  @Matches(TOKEN_PATTERN)
  t!: string;
}

export class DateShareContactResponse {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() name!: string;
  @ApiProperty({ enum: DATE_SHARE_CHANNELS }) channel!: 'email' | 'sms';
}

export class DateShareResponse {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ format: 'uuid' }) eventId!: string;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;

  @ApiProperty({
    type: String,
    format: 'date-time',
    nullable: true,
    description:
      '`share_date.expiry_hours_after_end` past the date’s end, from the event as it is now.',
  })
  expiresAt!: string | null;

  @ApiProperty({ type: [DateShareContactResponse] }) contacts!: DateShareContactResponse[];
  @ApiProperty() viewCount!: number;

  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  lastViewedAt!: string | null;
}

export class DateShareCreatedResponse {
  @ApiProperty({ type: DateShareResponse }) share!: DateShareResponse;

  @ApiProperty({
    description: 'The link. Returned this once and never again — only its hash is stored.',
  })
  url!: string;
}

export class DateShareVenueResponse {
  @ApiProperty() name!: string;
  @ApiProperty({ type: String, nullable: true }) address!: string | null;
}

export class DateShareViewResponse {
  @ApiProperty({ enum: ['confirmed', 'cancelled'] }) status!: 'confirmed' | 'cancelled';
  @ApiProperty({ type: String, nullable: true }) title!: string | null;
  @ApiProperty({ type: String, nullable: true }) sharerName!: string | null;
  @ApiProperty({ type: String, nullable: true }) matchName!: string | null;
  @ApiProperty({ format: 'date-time' }) startsAt!: string;
  @ApiProperty({ type: Number, nullable: true }) durationMin!: number | null;
  @ApiProperty({ type: String, nullable: true }) timezone!: string | null;

  @ApiProperty({ description: 'The date is online. The link to it is never shared.' })
  online!: boolean;

  @ApiProperty({ type: DateShareVenueResponse, nullable: true })
  venue!: DateShareVenueResponse | null;

  @ApiProperty({ type: String, nullable: true }) address!: string | null;
  @ApiProperty({ format: 'date-time' }) updatedAt!: string;
  @ApiProperty({ format: 'date-time' }) expiresAt!: string;
}

/* ------------------------------------------------------------------ admin */

export class AdminDateShareListQueryDto {
  @ApiPropertyOptional({ description: 'The `nextCursor` of the previous page.' })
  @IsOptional()
  @IsString()
  @Length(1, 200)
  cursor?: string;

  @ApiPropertyOptional({ minimum: 1, maximum: 100, default: 25 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;
}

export class AdminDateShareParamDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID('4')
  shareId!: string;
}

export class AdminDateShareRevokeDto {
  @ApiProperty({ maxLength: 500, description: 'Why. Written to the audit trail.' })
  @IsString()
  @Length(1, 500)
  reason!: string;
}

export class AdminDateShareRowResponse {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ format: 'uuid' }) eventId!: string;
  @ApiProperty({ format: 'uuid' }) createdBy!: string;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) revokedAt!: string | null;
  @ApiProperty() revokedByAdmin!: boolean;
  @ApiProperty() contactCount!: number;
  @ApiProperty() viewCount!: number;
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) lastViewedAt!: string | null;
}

export class AdminDateSharePageResponse {
  @ApiProperty({ type: [AdminDateShareRowResponse] }) items!: AdminDateShareRowResponse[];
  @ApiProperty({ type: String, nullable: true }) nextCursor!: string | null;
}

class AdminFlagRef {
  @ApiProperty() key!: string;
  @ApiProperty() editor!: string;
}

class AdminShareDateCounts {
  @ApiProperty() active!: number;
  @ApiProperty() revoked!: number;
}

export class AdminShareDateRulesResponse {
  @ApiProperty({ type: AdminFlagRef }) flag!: AdminFlagRef;
  @ApiProperty({ type: AdminFlagRef }) suggestFlag!: AdminFlagRef;
  @ApiProperty() expiryHoursAfterEnd!: number;
  @ApiProperty() maxContacts!: number;
  @ApiProperty() requireMatch!: boolean;
  @ApiProperty({ type: AdminShareDateCounts }) counts!: AdminShareDateCounts;
  @ApiProperty() editor!: string;
}
