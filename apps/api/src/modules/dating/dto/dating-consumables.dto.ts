/**
 * `/me/dating/superswipes`, `/notes`, `/spotlight`, `/liked-you`, `/discover`
 * and `/admin/dating/consumable-rules` shapes (P68 · `DATE-5`, `DATE-3`). The
 * wire truth is `@jeiger/contracts` (`DatingSignalResultSchema`,
 * `DatingLikedYouPageSchema`, …); these classes are what `ValidationPipe`
 * and Swagger read.
 */

import { ApiExtraModels, ApiProperty, ApiPropertyOptional, getSchemaPath } from '@nestjs/swagger';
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
  ValidateNested,
} from 'class-validator';
import {
  DATING_LIKE_SIGNALS,
  DATING_NOTE_ANCHOR_KINDS,
  DATING_NOTE_HARD_MAX,
  DENY_REASONS,
  type DatingLikeSignal,
} from '@jeiger/contracts';

/* ------------------------------------------------------------ requests */

export class DatingSuperSwipeDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  targetId!: string;
}

export class DatingNoteAnchorDto {
  @ApiProperty({ enum: DATING_NOTE_ANCHOR_KINDS })
  @IsIn([...DATING_NOTE_ANCHOR_KINDS])
  kind!: 'photo' | 'prompt';

  @ApiProperty({
    description: 'The photo’s media id or the prompt’s key, as the profile showed it.',
  })
  @IsString()
  @MinLength(1)
  @MaxLength(100)
  id!: string;
}

export class DatingNoteDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  targetId!: string;

  @ApiProperty({
    description:
      'The Note. At most `messaging.note_max_length` characters (150 by default); leading and trailing space is trimmed.',
    maxLength: DATING_NOTE_HARD_MAX,
  })
  @IsString()
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @MinLength(1)
  @MaxLength(DATING_NOTE_HARD_MAX)
  text!: string;

  @ApiPropertyOptional({ type: () => DatingNoteAnchorDto, nullable: true })
  @IsOptional()
  @ValidateNested()
  @Type(() => DatingNoteAnchorDto)
  anchor?: DatingNoteAnchorDto | null;
}

export class DatingLikedYouQueryDto {
  @ApiPropertyOptional({ minimum: 18, maximum: 120 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(18)
  @Max(120)
  minAge?: number;

  @ApiPropertyOptional({ minimum: 18, maximum: 120 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(18)
  @Max(120)
  maxAge?: number;

  @ApiPropertyOptional({ minimum: 1, maximum: 20_000 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(20_000)
  maxDistanceKm?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @Transform(({ value }) => (value === 'true' ? true : value === 'false' ? false : value))
  @IsBoolean()
  verifiedOnly?: boolean;

  @ApiPropertyOptional({ enum: DATING_LIKE_SIGNALS })
  @IsOptional()
  @IsIn([...DATING_LIKE_SIGNALS])
  signal?: DatingLikeSignal;

  @ApiPropertyOptional({ description: 'From the previous page (full view only).' })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  cursor?: string;

  @ApiPropertyOptional({ minimum: 1, maximum: 100, default: 20 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;
}

/* ------------------------------------------------------------ responses */

export class DatingSpentResponse {
  @ApiProperty({ enum: ['superswipe', 'spotlight', 'note'] }) kind!:
    'superswipe' | 'spotlight' | 'note';
  @ApiProperty({ enum: ['unlimited', 'grant', 'purchase', 'adjustment'] })
  from!: 'unlimited' | 'grant' | 'purchase' | 'adjustment';
  @ApiProperty({ type: Number, nullable: true, description: '`null` under an unlimited grant.' })
  available!: number | null;
}

export class DatingSignalResponse {
  @ApiProperty({ format: 'uuid' }) targetId!: string;
  @ApiProperty({ enum: DATING_LIKE_SIGNALS }) signal!: DatingLikeSignal;
  @ApiProperty({ format: 'date-time' }) sentAt!: string;
  @ApiProperty({ description: 'The other person holds a live like on you — a match opens.' })
  mutual!: boolean;
  @ApiProperty({ description: '`false` when the same signal was already sent; nothing was spent.' })
  recorded!: boolean;
  @ApiProperty({ type: () => DatingSpentResponse, nullable: true })
  spent!: DatingSpentResponse | null;
}

export class DatingSpotlightResponse {
  @ApiProperty({ format: 'date-time' }) startsAt!: string;
  @ApiProperty({ format: 'date-time' }) endsAt!: string;
  @ApiProperty() multiplier!: number;
  @ApiProperty({ type: () => DatingSpentResponse }) spent!: DatingSpentResponse;
}

export class DatingSpotlightStatusResponse {
  @ApiProperty({ description: 'A window is running now.' }) active!: boolean;
  @ApiProperty({ type: String, nullable: true, format: 'date-time' }) startsAt!: string | null;
  @ApiProperty({ type: String, nullable: true, format: 'date-time' }) endsAt!: string | null;
  @ApiProperty({
    description: 'Both Spotlight numbers have a row; until then Spotlights are refused.',
  })
  configured!: boolean;
}

export class DatingLikedYouNoteResponse {
  @ApiProperty() text!: string;
  @ApiProperty({ type: () => DatingNoteAnchorDto, nullable: true })
  anchor!: DatingNoteAnchorDto | null;
}

export class DatingLikedYouFullItemResponse {
  @ApiProperty({ format: 'uuid' }) userId!: string;
  @ApiProperty({ type: String, nullable: true }) displayName!: string | null;
  @ApiProperty({ type: Number, nullable: true }) age!: number | null;
  @ApiProperty({ type: Number, nullable: true }) distanceKm!: number | null;
  @ApiProperty() verified!: boolean;
  @ApiProperty({ enum: DATING_LIKE_SIGNALS, nullable: true }) signal!: DatingLikeSignal | null;
  @ApiProperty({ type: () => DatingLikedYouNoteResponse, nullable: true })
  note!: DatingLikedYouNoteResponse | null;
  @ApiProperty({ format: 'date-time' }) likedAt!: string;
}

export class DatingLikedYouBlurredItemResponse {
  @ApiProperty({ enum: DATING_LIKE_SIGNALS, nullable: true }) signal!: DatingLikeSignal | null;
  @ApiProperty({ format: 'date-time' }) likedAt!: string;
}

@ApiExtraModels(DatingLikedYouFullItemResponse, DatingLikedYouBlurredItemResponse)
export class DatingLikedYouPageResponse {
  @ApiProperty({
    enum: ['full', 'blurred'],
    description:
      '`full` with `dating.liked_you.full`; otherwise `blurred` — the count and, per like, only what it carried and when.',
  })
  mode!: 'full' | 'blurred';

  @ApiProperty() total!: number;

  @ApiProperty({
    type: 'array',
    items: {
      oneOf: [
        { $ref: getSchemaPath(DatingLikedYouFullItemResponse) },
        { $ref: getSchemaPath(DatingLikedYouBlurredItemResponse) },
      ],
    },
  })
  items!: (DatingLikedYouFullItemResponse | DatingLikedYouBlurredItemResponse)[];

  @ApiProperty({ type: String, nullable: true, description: 'Always `null` when blurred.' })
  nextCursor!: string | null;

  @ApiPropertyOptional({
    enum: DENY_REASONS,
    description: 'Blurred only: why — `can("dating.liked_you.full")`’s reason.',
  })
  reason?: string;
}

export class DatingDiscoverItemResponse {
  @ApiProperty({ format: 'uuid' }) userId!: string;
  @ApiProperty({ type: Number, nullable: true }) distanceKm!: number | null;
  @ApiProperty({ description: 'Nothing sent to them since the set was drawn.' }) open!: boolean;
}

export class DatingDiscoverPageResponse {
  @ApiProperty({ example: '2026-09-18', description: 'The Discover day in the refresh zone.' })
  day!: string;
  @ApiProperty({ format: 'date-time' }) refreshesAt!: string;
  @ApiProperty({ type: [DatingDiscoverItemResponse] }) items!: DatingDiscoverItemResponse[];
  @ApiProperty({ type: String, enum: ['no_location'], nullable: true }) reason!:
    'no_location' | null;
}

export class AdminDatingNotesRulesResponse {
  @ApiProperty() maxLength!: number;
  @ApiProperty() grant!: 'dating.note';
  @ApiProperty() editor!: '/admin/config';
}

export class AdminDatingSuperSwipeRulesResponse {
  @ApiProperty() grant!: 'dating.superswipe';
}

export class AdminDatingSpotlightRulesResponse {
  @ApiProperty() grant!: 'dating.spotlight';
  @ApiProperty({ type: Number, nullable: true }) minutes!: number | null;
  @ApiProperty({ type: Number, nullable: true }) multiplier!: number | null;
  @ApiProperty() configured!: boolean;
  @ApiProperty() editor!: '/admin/config';
}

export class AdminDatingLikedYouRulesResponse {
  @ApiProperty() flag!: 'liked_you';
  @ApiProperty() full!: 'dating.liked_you.full';
}

export class AdminDatingDiscoverRulesResponse {
  @ApiProperty() flag!: 'discover';
  @ApiProperty() recommendedCount!: number;
  @ApiProperty() refreshTime!: string;
  @ApiProperty() refreshCron!: string;
  @ApiProperty({ type: Object }) weights!: Record<string, number>;
  @ApiProperty() editor!: '/admin/config';
}

export class AdminDatingConsumableRulesResponse {
  @ApiProperty({ type: () => AdminDatingNotesRulesResponse }) notes!: AdminDatingNotesRulesResponse;
  @ApiProperty({ type: () => AdminDatingSuperSwipeRulesResponse })
  superswipe!: AdminDatingSuperSwipeRulesResponse;
  @ApiProperty({ type: () => AdminDatingSpotlightRulesResponse })
  spotlight!: AdminDatingSpotlightRulesResponse;
  @ApiProperty({ type: () => AdminDatingLikedYouRulesResponse })
  likedYou!: AdminDatingLikedYouRulesResponse;
  @ApiProperty({ type: () => AdminDatingDiscoverRulesResponse })
  discover!: AdminDatingDiscoverRulesResponse;
  @ApiProperty() grantsEditor!: '/admin/plans';
  @ApiProperty() catalogueEditor!: '/admin/consumables';
  @ApiProperty() flagsEditor!: '/admin/flags';
}
