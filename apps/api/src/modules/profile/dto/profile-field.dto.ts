/**
 * Request and response shapes for the profile field catalogue (`PROF-3`).
 *
 * Only an update DTO: `key` and `type` fix what a stored answer *means*, so the
 * catalogue is seeded from `PROFILE_FIELDS` and edited afterwards. There is no
 * `POST /admin/profile-fields`, and that is the point — adding a field is a
 * catalogue entry and a review, like a config key or a notification template.
 *
 * `options` and `regionRules` are checked by their zod schemas rather than by
 * decorators: both are discriminated or cross-field shapes ("inline or
 * catalogue, never both", "a country cannot be hidden and the only place shown")
 * that `class-validator` cannot express, and the admin console validates the
 * same payload with the same schema before offering to save it.
 */

import {
  PROFILE_FIELD_TYPES,
  PROFILE_FIELD_VISIBILITIES,
  TAXONOMY_STATUSES,
  type ProfileFieldType,
  type ProfileFieldVisibility,
  type TaxonomyStatus,
} from '@jeiger/contracts';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsBoolean,
  IsIn,
  IsInt,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Min,
} from 'class-validator';

export class ProfileFieldIdParamDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID('4')
  id!: string;
}

export class ProfileFieldUpdateDto {
  @ApiPropertyOptional() @IsOptional() @IsString() @Length(1, 200) label?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @Length(1, 60) section?: string;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() required?: boolean;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() filterable?: boolean;

  @ApiPropertyOptional({ description: 'Whether filtering on it needs a plan.' })
  @IsOptional()
  @IsBoolean()
  premium?: boolean;

  @ApiPropertyOptional({ description: 'Whether the answer feeds recommendations.' })
  @IsOptional()
  @IsBoolean()
  recSignal?: boolean;

  @ApiPropertyOptional({ enum: PROFILE_FIELD_VISIBILITIES })
  @IsOptional()
  @IsIn(PROFILE_FIELD_VISIBILITIES)
  visibilityDefault?: ProfileFieldVisibility;

  @ApiPropertyOptional({ description: '`1` for a single answer; omit for no cap.' })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  maxSelections?: number | null;

  @ApiPropertyOptional() @IsOptional() @IsString() @Length(1, 20) unit?: string | null;

  @ApiPropertyOptional({
    type: Object,
    description:
      '`{source:"none"}`, `{source:"inline",options:[…]}` or `{source:"catalog",catalog}`.',
  })
  @IsOptional()
  @IsObject()
  options?: Record<string, unknown>;

  @ApiPropertyOptional({
    type: Object,
    description: '`{hiddenIn, visibleOnlyIn, requiredIn}` — ISO-3166-1 alpha-2 lists.',
  })
  @IsOptional()
  @IsObject()
  regionRules?: Record<string, unknown>;

  @ApiPropertyOptional() @IsOptional() @Type(() => Number) @IsInt() @Min(0) position?: number;

  @ApiPropertyOptional({ enum: TAXONOMY_STATUSES })
  @IsOptional()
  @IsIn(TAXONOMY_STATUSES)
  status?: TaxonomyStatus;
}

export class ProfileFieldResponse {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() key!: string;
  @ApiProperty({ enum: PROFILE_FIELD_TYPES }) type!: ProfileFieldType;
  @ApiProperty() label!: string;
  @ApiProperty() section!: string;
  @ApiProperty() required!: boolean;
  @ApiProperty() filterable!: boolean;
  @ApiProperty() premium!: boolean;
  @ApiProperty() recSignal!: boolean;

  @ApiProperty({
    description:
      'Derived from the key — ethnicity, orientation, religion and political views. A sensitive ' +
      'field defaults to `hidden` and never feeds recommendations.',
  })
  sensitive!: boolean;

  @ApiProperty({ enum: PROFILE_FIELD_VISIBILITIES }) visibilityDefault!: ProfileFieldVisibility;
  @ApiProperty({ nullable: true }) maxSelections!: number | null;
  @ApiProperty({ nullable: true }) unit!: string | null;
  @ApiProperty({ type: Object }) options!: Record<string, unknown>;
  @ApiProperty({ type: Object }) regionRules!: Record<string, unknown>;
  @ApiProperty() position!: number;
  @ApiProperty({ enum: TAXONOMY_STATUSES }) status!: TaxonomyStatus;
  @ApiProperty() createdAt!: string;
  @ApiProperty() updatedAt!: string;
}

/**
 * What a client renders a form from: the fields this caller is offered, with
 * the region rules already applied.
 *
 * Hidden fields are absent rather than flagged — see `ProfileFieldService`.
 */
export class ProfileFieldForCountryResponse extends ProfileFieldResponse {
  @ApiProperty({ description: 'Always true; a hidden field is omitted.' }) visible!: boolean;

  @ApiProperty({ description: 'The catalogue flag, or a `requiredIn` rule for this country.' })
  declare required: boolean;
}
