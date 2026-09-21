/**
 * Request and response shapes for the media surface (`MED-1`).
 *
 * One thing to notice about `MediaUploadDto`: it has no `kind`, no `width`, no
 * `mimeType` and no `size`. Every one of those is a fact about the file, and
 * every fact about the file is read from the file. A DTO field for any of them
 * would be a value a client could assert — which is precisely what CLAUDE.md's
 * "never extension/MIME header" rule forbids.
 *
 * Multipart fields arrive as strings, so the numeric and boolean-ish ones are
 * coerced with `@Type`; `whitelist: true` on the global pipe strips anything
 * else a client attaches to the form.
 */

import {
  BEFORE_AFTER_ROLES,
  MEDIA_UPLOAD_PURPOSES,
  type MediaUploadPurpose,
  GALLERY_ORDERS,
  MEDIA_CAPTION_MAX_LENGTH,
  MEDIA_KINDS,
  MEDIA_LABEL_MAX_LENGTH,
  MEDIA_OWNER_TYPES,
  MEDIA_STATUSES,
  type BeforeAfterRole,
  type GalleryOrder,
  type MediaKind,
  type MediaOwnerType,
  type MediaStatus,
} from '@jeiger/contracts';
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
  Length,
  Matches,
  Max,
  Min,
} from 'class-validator';

/** Lowercase key shape, matched here as well as in zod so a bad one is a 400. */
const KEY_PATTERN = /^[a-z0-9][a-z0-9_-]*$/u;
const REASON_PATTERN = /^[a-z0-9][a-z0-9_]*$/u;

export class MediaIdParamDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID('4')
  id!: string;
}

export class OwnerParamDto {
  @ApiProperty({ enum: MEDIA_OWNER_TYPES })
  @IsIn(MEDIA_OWNER_TYPES)
  ownerType!: MediaOwnerType;

  @ApiProperty({ format: 'uuid' })
  @IsUUID('4')
  ownerId!: string;
}

export class MediaUploadDto {
  @ApiProperty({ enum: MEDIA_OWNER_TYPES })
  @IsIn(MEDIA_OWNER_TYPES)
  ownerType!: MediaOwnerType;

  @ApiProperty({ format: 'uuid' })
  @IsUUID('4')
  ownerId!: string;

  @ApiPropertyOptional({ maxLength: MEDIA_CAPTION_MAX_LENGTH })
  @IsOptional()
  @IsString()
  @Length(0, MEDIA_CAPTION_MAX_LENGTH)
  caption?: string;

  @ApiPropertyOptional({
    maxLength: MEDIA_LABEL_MAX_LENGTH,
    description:
      'A label key. The vocabulary is a Super Admin decision (feature map §17) and is not fixed here.',
  })
  @IsOptional()
  @IsString()
  @Length(1, MEDIA_LABEL_MAX_LENGTH)
  @Matches(KEY_PATTERN)
  label?: string;

  @ApiPropertyOptional({ enum: BEFORE_AFTER_ROLES })
  @IsOptional()
  @IsIn(BEFORE_AFTER_ROLES)
  beforeAfter?: BeforeAfterRole;

  @ApiPropertyOptional({
    enum: MEDIA_UPLOAD_PURPOSES,
    description:
      'P71 · `voice`: a voice note. The bytes are checked against ' +
      '`upload.allowed_audio_mime_types` alone and only the audio stream is kept.',
  })
  @IsOptional()
  @IsIn(MEDIA_UPLOAD_PURPOSES)
  purpose?: MediaUploadPurpose;
}

export class MediaUpdateDto {
  @ApiPropertyOptional({ maxLength: MEDIA_CAPTION_MAX_LENGTH, nullable: true })
  @IsOptional()
  @IsString()
  @Length(0, MEDIA_CAPTION_MAX_LENGTH)
  caption?: string | null;

  @ApiPropertyOptional({ maxLength: MEDIA_LABEL_MAX_LENGTH, nullable: true })
  @IsOptional()
  @IsString()
  @Length(1, MEDIA_LABEL_MAX_LENGTH)
  @Matches(KEY_PATTERN)
  label?: string | null;

  @ApiPropertyOptional({ enum: BEFORE_AFTER_ROLES, nullable: true })
  @IsOptional()
  @IsIn(BEFORE_AFTER_ROLES)
  beforeAfter?: BeforeAfterRole | null;
}

export class MediaReorderDto {
  @ApiProperty({
    type: [String],
    description:
      'Every item in the gallery, in the new order. A partial list is rejected: applying one would silently push whatever it omitted to the end.',
  })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(500)
  @IsUUID('4', { each: true })
  mediaIds!: string[];
}

export class MediaReportDto {
  @ApiProperty({
    description: 'A `report_reasons` catalogue key. The vocabulary is P25’s.',
    maxLength: 60,
  })
  @IsString()
  @Length(1, 60)
  @Matches(REASON_PATTERN)
  reason!: string;

  @ApiPropertyOptional({ maxLength: 2_000 })
  @IsOptional()
  @IsString()
  @Length(0, 2_000)
  detail?: string;
}

export class GalleryQueryDto {
  @ApiPropertyOptional({ enum: GALLERY_ORDERS, default: 'position' })
  @IsOptional()
  @IsIn(GALLERY_ORDERS)
  order?: GalleryOrder;

  @ApiPropertyOptional({ minimum: 1, maximum: 100 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;
}

export class ModerationQueueQueryDto {
  @ApiPropertyOptional({ enum: MEDIA_STATUSES, default: 'pending' })
  @IsOptional()
  @IsIn(MEDIA_STATUSES)
  status?: MediaStatus;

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

export class MediaDecisionDto {
  @ApiProperty({ enum: ['approved', 'rejected'] })
  @IsIn(['approved', 'rejected'])
  status!: 'approved' | 'rejected';

  @ApiPropertyOptional({
    maxLength: 2_000,
    description: 'Required when rejecting: an accusation without a reason cannot be appealed.',
  })
  @IsOptional()
  @IsString()
  @Length(1, 2_000)
  note?: string;

  @ApiPropertyOptional({
    description:
      'Set or clear the blur (`MED-1`). Omitted keeps whatever the detectors concluded — ' +
      'approving an item and deciding everybody may see it without being asked are separate ' +
      'judgements, so an approval must not quietly clear a blur.',
  })
  @IsOptional()
  @IsBoolean()
  sensitive?: boolean;
}

/* ----------------------------------------------------------------- responses */

export class MediaVariantResponse {
  @ApiProperty({ example: 'thumb' })
  name!: string;

  @ApiProperty({ description: 'The object key. Never fetched directly by a client.' })
  key!: string;

  @ApiProperty({ example: 'image/webp' })
  contentType!: string;

  @ApiProperty()
  bytes!: number;

  @ApiProperty()
  width!: number;

  @ApiProperty()
  height!: number;

  @ApiPropertyOptional()
  durationSeconds?: number;

  @ApiPropertyOptional({
    description: 'A CDN URL. Present only for an approved item whose owner type is public.',
  })
  url?: string;

  @ApiPropertyOptional({
    description:
      'A short-TTL signed URL, bounded by `media.signed_url_ttl_seconds`. Present when `url` is not.',
  })
  signedUrl?: string;

  @ApiPropertyOptional({ format: 'date-time' })
  expiresAt?: string;
}

export class MediaResponse {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty({ enum: MEDIA_OWNER_TYPES })
  ownerType!: MediaOwnerType;

  @ApiProperty({ format: 'uuid' })
  ownerId!: string;

  @ApiProperty({ enum: MEDIA_KINDS })
  kind!: MediaKind;

  @ApiProperty({ enum: MEDIA_STATUSES })
  status!: MediaStatus;

  @ApiProperty({
    description:
      'Whether a viewer should be shown this blurred until they ask to see it — the Private ' +
      'Detector’s outcome (`MED-1`). Decided when the item was moderated and stored, so moving a ' +
      'threshold never silently blurs or unblurs what is already uploaded. A sensitive item is ' +
      'never promoted to the CDN, so its variants always arrive as short-TTL signed URLs.',
  })
  sensitive!: boolean;

  @ApiProperty({
    type: 'object',
    additionalProperties: { $ref: '#/components/schemas/MediaVariantResponse' },
    description: 'Keyed by variant name. A pending video has none until the transcode finishes.',
  })
  variants!: Record<string, MediaVariantResponse>;

  @ApiProperty({ nullable: true })
  caption!: string | null;

  @ApiProperty({ nullable: true })
  label!: string | null;

  @ApiProperty({ enum: BEFORE_AFTER_ROLES, nullable: true })
  beforeAfter!: BeforeAfterRole | null;

  @ApiProperty()
  position!: number;

  @ApiProperty()
  viewCount!: number;

  @ApiProperty({ format: 'date-time' })
  createdAt!: string;

  @ApiProperty({ format: 'date-time' })
  updatedAt!: string;
}

export class ModerationQueueResponse {
  @ApiProperty({ type: [MediaResponse] })
  items!: MediaResponse[];

  @ApiProperty()
  total!: number;
}
