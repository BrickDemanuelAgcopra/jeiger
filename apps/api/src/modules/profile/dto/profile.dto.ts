/**
 * Request and response shapes for the profile itself (`PROF-1`, `PROF-2`,
 * `PROF-5`).
 *
 * The split between `class-validator` here and zod in `@jeiger/contracts` is
 * the one the rest of `apps/api` draws: decorators state what a field *is* so
 * the global `ValidationPipe` can reject an unknown key with
 * `forbidNonWhitelisted`, and the zod schema states the rules a decorator
 * cannot — that `privacy` is a partial of a closed object, that a value is
 * shaped by its field's type. Both run; the pipe first.
 *
 * `value` is `unknown` on purpose. Nine field types have nine shapes and only
 * `validateProfileFieldValue` knows which one applies, so a decorator that
 * guessed here would either refuse a legal answer or admit an illegal one.
 */

import {
  DM_CONTROLS,
  PROFILE_FIELD_VISIBILITIES,
  VIEWER_RELATIONS,
  type DmControl,
  type ProfileFieldVisibility,
  type ViewerRelation,
} from '@jeiger/contracts';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsBoolean,
  IsDefined,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  ValidateNested,
} from 'class-validator';

/* --------------------------------------------------------------- requests */

export class ProfilePrivacyDto {
  @ApiPropertyOptional({ description: 'Hide the groups this account belongs to.' })
  @IsOptional()
  @IsBoolean()
  hideGroups?: boolean;

  @ApiPropertyOptional({ description: 'Hide every answer in the interests section.' })
  @IsOptional()
  @IsBoolean()
  hideInterests?: boolean;

  @ApiPropertyOptional({ enum: DM_CONTROLS, description: 'Who may open a conversation.' })
  @IsOptional()
  @IsIn(DM_CONTROLS)
  dmControl?: DmControl;

  @ApiPropertyOptional({ description: 'Hide member-since, RSVP count and review count.' })
  @IsOptional()
  @IsBoolean()
  hideStats?: boolean;

  @ApiPropertyOptional({ description: 'Never list this account on an RPS leaderboard (RPS-7).' })
  @IsOptional()
  @IsBoolean()
  hideFromLeaderboard?: boolean;

  @ApiPropertyOptional({
    description:
      'May anybody hand out a link to this profile (PROF-6)? Yours, not the sharer’s. Ships on.',
  })
  @IsOptional()
  @IsBoolean()
  allowProfileSharing?: boolean;
}

export class ProfileUpdateDto {
  @ApiPropertyOptional({
    nullable: true,
    description: 'Length and characters are `profile.display_name_*`. `null` clears it.',
  })
  @IsOptional()
  @IsString()
  @Length(0, 500)
  displayName?: string | null;

  @ApiPropertyOptional({ nullable: true, description: '`profile.bio_max_length`.' })
  @IsOptional()
  @IsString()
  @Length(0, 10_000)
  bio?: string | null;

  @ApiPropertyOptional({ format: 'uuid', nullable: true, description: 'A `locations` row.' })
  @IsOptional()
  @IsUUID('4')
  homeLocationId?: string | null;

  @ApiPropertyOptional({ nullable: true, description: 'A BCP-47 language tag.' })
  @IsOptional()
  @IsString()
  @Length(2, 35)
  language?: string | null;

  @ApiPropertyOptional({ type: ProfilePrivacyDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => ProfilePrivacyDto)
  privacy?: ProfilePrivacyDto;
}

export class ProfileFieldKeyParamDto {
  @ApiProperty({ description: 'A `profile_fields` key — `interests`, `birthdate`.' })
  @IsString()
  @Length(1, 100)
  fieldKey!: string;
}

export class ProfileUserIdParamDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID('4')
  userId!: string;
}

export class ProfileFieldValueWriteDto {
  @ApiProperty({
    type: Object,
    description:
      'Shaped by the field’s type: a date, a string, an integer, an option key, a list of ' +
      'option keys, or a list of prompt/answer pairs.',
  })
  @IsDefined()
  value!: unknown;

  @ApiPropertyOptional({
    enum: PROFILE_FIELD_VISIBILITIES,
    description:
      'Omitted keeps what is stored, or the field’s catalogued default on a first write.',
  })
  @IsOptional()
  @IsIn(PROFILE_FIELD_VISIBILITIES)
  visibility?: ProfileFieldVisibility;
}

export class ProfileFieldVisibilityDto {
  @ApiProperty({ enum: PROFILE_FIELD_VISIBILITIES })
  @IsIn(PROFILE_FIELD_VISIBILITIES)
  visibility!: ProfileFieldVisibility;
}

/* -------------------------------------------------------------- responses */

export class ProfileBadgeResponse {
  @ApiProperty() badgeKey!: string;
  @ApiProperty() label!: string;
  @ApiProperty() status!: string;
  @ApiProperty() grantedAt!: string;
  @ApiProperty({ nullable: true }) revokedAt!: string | null;
}

export class ProfileStatResponse {
  @ApiProperty({ description: '`member_since`, `rsvp_count`, `review_count`.' }) key!: string;
  @ApiProperty() value!: string;
}

export class ProfileCompletionElementResponse {
  @ApiProperty() key!: string;
  @ApiProperty() weight!: number;
  @ApiProperty() complete!: boolean;
}

export class ProfileCompletionResponse {
  @ApiProperty() @IsInt() pct!: number;
  @ApiProperty({ type: [ProfileCompletionElementResponse] })
  elements!: ProfileCompletionElementResponse[];

  @ApiProperty({
    type: [String],
    description: 'Required and unanswered. Enforced when Date Mode is on; reported always.',
  })
  missingRequired!: string[];
}

export class ProfileFieldValueResponse {
  @ApiProperty() fieldKey!: string;
  @ApiProperty({ type: Object }) value!: unknown;
  @ApiProperty({ enum: PROFILE_FIELD_VISIBILITIES }) visibility!: ProfileFieldVisibility;
  @ApiProperty({ description: 'Ethnicity, orientation, religion, political views.' })
  sensitive!: boolean;
  @ApiProperty() updatedAt!: string;
}

export class ProfileResponse {
  @ApiProperty({ format: 'uuid' }) userId!: string;
  @ApiProperty({ nullable: true }) displayName!: string | null;
  @ApiProperty({ nullable: true }) bio!: string | null;
  @ApiProperty({ format: 'uuid', nullable: true }) homeLocationId!: string | null;
  @ApiProperty({ nullable: true }) language!: string | null;
  @ApiProperty({ type: [ProfileBadgeResponse] }) badges!: ProfileBadgeResponse[];
  @ApiProperty({ type: [ProfileStatResponse] }) stats!: ProfileStatResponse[];
  @ApiProperty() datingEnabled!: boolean;
  @ApiProperty({ type: Object }) privacy!: Record<string, unknown>;
  @ApiProperty({ type: [ProfileFieldValueResponse] }) fields!: ProfileFieldValueResponse[];
  @ApiProperty({ type: ProfileCompletionResponse }) completion!: ProfileCompletionResponse;
  @ApiProperty({ nullable: true }) spotifyConnectedAt!: string | null;
  @ApiProperty() updatedAt!: string;
}

/** One answer as a viewer sees it: no visibility, because they may see it. */
export class ProfilePreviewFieldResponse {
  @ApiProperty() fieldKey!: string;
  @ApiProperty({ type: Object }) value!: unknown;
}

export class ProfilePreviewResponse {
  @ApiProperty({ format: 'uuid' }) userId!: string;
  @ApiProperty({ nullable: true }) displayName!: string | null;
  @ApiProperty({ nullable: true }) bio!: string | null;
  @ApiProperty({ format: 'uuid', nullable: true }) homeLocationId!: string | null;
  @ApiProperty({ nullable: true }) language!: string | null;
  @ApiProperty({ type: [ProfileBadgeResponse] }) badges!: ProfileBadgeResponse[];
  @ApiProperty({ type: [ProfileStatResponse] }) stats!: ProfileStatResponse[];
  @ApiProperty({ enum: VIEWER_RELATIONS }) viewerRelation!: ViewerRelation;
  @ApiProperty({ type: [ProfilePreviewFieldResponse] }) fields!: ProfilePreviewFieldResponse[];
  @ApiProperty() completionPct!: number;
}

/** The query on `GET /me/profile/preview`. */
export class ProfilePreviewQueryDto {
  @ApiPropertyOptional({
    enum: VIEWER_RELATIONS,
    description:
      'Which audience to preview as. Defaults to `stranger`, the one a profile is most often ' +
      'seen by. It can never grant a viewer more than they have — it is honoured only for your ' +
      'own profile.',
  })
  @IsOptional()
  @IsIn(VIEWER_RELATIONS)
  as?: ViewerRelation;
}

/*
 * ---------------------------------------------------------------------------
 * `PROF-4`'s AI half (P84c · ADR-098)
 * ---------------------------------------------------------------------------
 *
 * `available` rather than a 503, because `photo.insights` is a **boolean**
 * capability: `RequiresGuard` spends nothing, so there is no receipt a throw
 * would have to hand back. The `gift.send` shape, stated on both responses so
 * a reader of either one finds the argument.
 */

/** One piece of advice about one part of a profile. */
export class ProfileGuidanceTipResponse {
  @ApiProperty({ description: 'A completion element key: `bio`, `photo`, `field.interests`.' })
  area!: string;

  @ApiProperty({ description: "The platform's name for that area, never the model's wording." })
  label!: string;

  @ApiProperty() text!: string;
}

export class ProfileGuidanceResponse {
  @ApiProperty({
    description:
      'False for every refusal alike — AI switched off, no registered prompt, the capability ' +
      'refused, too slow, or an answer naming nothing this profile has. None of them is a ' +
      'thing the reader could do differently.',
  })
  available!: boolean;

  @ApiProperty({ type: [ProfileGuidanceTipResponse] }) tips!: ProfileGuidanceTipResponse[];
}

/** `PROF-4`'s "Best Photo": which one, and why. */
export class BestPhotoResponse {
  @ApiProperty({ format: 'uuid' }) mediaId!: string;
  @ApiProperty() why!: string;
}

export class PhotoNoteResponse {
  @ApiProperty({ format: 'uuid' }) mediaId!: string;
  @ApiProperty() text!: string;
}

export class PhotoInsightsResponse {
  @ApiProperty({ description: 'False for every refusal alike. See `ProfileGuidanceResponse`.' })
  available!: boolean;

  @ApiProperty({
    type: BestPhotoResponse,
    nullable: true,
    description:
      'Null where the model picked nothing this account owns, or picked one without saying ' +
      'why. The notes can still be worth reading, so the two halves fail independently. ' +
      'Nothing is written: reordering the gallery stays the owner’s own act.',
  })
  best!: BestPhotoResponse | null;

  @ApiProperty({ type: [PhotoNoteResponse] }) notes!: PhotoNoteResponse[];
}
