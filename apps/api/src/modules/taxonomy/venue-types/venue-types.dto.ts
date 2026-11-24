/**
 * Boundary DTOs for venue types (TASK-240). The field lists are nested JSON the
 * `@jeiger/contracts` schemas validate after the pipe (`asSubmitted`), so the
 * DTOs only admit the top-level keys and their outer shapes.
 */

import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsArray,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Max,
  Min,
  ValidateIf,
} from 'class-validator';
import {
  TAXONOMY_STATUSES,
  VENUE_BOOKING_MODELS,
  VENUE_TYPE_KINDS,
  type TaxonomyStatus,
  type VenueBookingModel,
  type VenueTypeKind,
} from '@jeiger/contracts';

export class VenueTypeCreateDto {
  @ApiProperty({ example: 'pickleball-court' })
  @IsString()
  @Length(1, 60)
  key!: string;

  @ApiProperty({ enum: VENUE_TYPE_KINDS })
  @IsIn(VENUE_TYPE_KINDS)
  kind!: VenueTypeKind;

  @ApiProperty()
  @IsString()
  @Length(1, 80)
  name!: string;

  @ApiPropertyOptional({ nullable: true, type: String })
  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @IsString()
  @Length(0, 500)
  description?: string | null;

  @ApiProperty({ example: 'court' })
  @IsString()
  @Length(1, 30)
  unitNoun!: string;

  @ApiPropertyOptional({ enum: VENUE_BOOKING_MODELS })
  @IsOptional()
  @IsIn(VENUE_BOOKING_MODELS)
  bookingModel?: VenueBookingModel;

  @ApiPropertyOptional({ enum: TAXONOMY_STATUSES })
  @IsOptional()
  @IsIn(TAXONOMY_STATUSES)
  status?: TaxonomyStatus;

  @ApiPropertyOptional()
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(10_000)
  position?: number;

  @ApiPropertyOptional({ type: [String], format: 'uuid' })
  @IsOptional()
  @IsArray()
  @IsUUID('all', { each: true })
  categoryIds?: string[];

  @ApiPropertyOptional({ type: 'array', items: { type: 'object' }, description: 'VenueFieldDef[]' })
  @IsOptional()
  @IsArray()
  facilityFields?: unknown[];

  @ApiPropertyOptional({ type: 'array', items: { type: 'object' }, description: 'VenueFieldDef[]' })
  @IsOptional()
  @IsArray()
  eventFields?: unknown[];
}

export class VenueTypePatchDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @Length(1, 60)
  key?: string;

  @ApiPropertyOptional({ enum: VENUE_TYPE_KINDS })
  @IsOptional()
  @IsIn(VENUE_TYPE_KINDS)
  kind?: VenueTypeKind;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @Length(1, 80)
  name?: string;

  @ApiPropertyOptional({ nullable: true, type: String })
  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @IsString()
  @Length(0, 500)
  description?: string | null;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @Length(1, 30)
  unitNoun?: string;

  @ApiPropertyOptional({ enum: VENUE_BOOKING_MODELS })
  @IsOptional()
  @IsIn(VENUE_BOOKING_MODELS)
  bookingModel?: VenueBookingModel;

  @ApiPropertyOptional({ enum: TAXONOMY_STATUSES })
  @IsOptional()
  @IsIn(TAXONOMY_STATUSES)
  status?: TaxonomyStatus;

  @ApiPropertyOptional()
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(10_000)
  position?: number;

  @ApiPropertyOptional({ type: [String], format: 'uuid' })
  @IsOptional()
  @IsArray()
  @IsUUID('all', { each: true })
  categoryIds?: string[];

  @ApiPropertyOptional({ type: 'array', items: { type: 'object' } })
  @IsOptional()
  @IsArray()
  facilityFields?: unknown[];

  @ApiPropertyOptional({ type: 'array', items: { type: 'object' } })
  @IsOptional()
  @IsArray()
  eventFields?: unknown[];
}

export class VenueTypeIdParamDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID('all')
  id!: string;
}

export class VenueTypeResponse {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() key!: string;
  @ApiProperty({ enum: VENUE_TYPE_KINDS }) kind!: VenueTypeKind;
  @ApiProperty() name!: string;
  @ApiProperty({ nullable: true, type: String }) description!: string | null;
  @ApiProperty() unitNoun!: string;
  @ApiProperty({ enum: VENUE_BOOKING_MODELS }) bookingModel!: VenueBookingModel;
  @ApiProperty({ enum: TAXONOMY_STATUSES }) status!: TaxonomyStatus;
  @ApiProperty() position!: number;
  @ApiProperty({ type: [String] }) categoryIds!: string[];
  @ApiProperty({ type: 'array', items: { type: 'object' } }) facilityFields!: unknown[];
  @ApiProperty({ type: 'array', items: { type: 'object' } }) eventFields!: unknown[];
  @ApiProperty({ format: 'date-time' }) updatedAt!: string;
}

export class VenueTypeListResponse {
  @ApiProperty({ type: [VenueTypeResponse] }) items!: VenueTypeResponse[];
}
