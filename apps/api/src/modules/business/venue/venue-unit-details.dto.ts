/**
 * TASK-285 (`BIZ-11`; PRD §12 q1498 (6)): the body and path of
 * `PUT /businesses/:businessId/venue-units/:unitId/details`.
 */

import { ApiProperty } from '@nestjs/swagger';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
} from 'class-validator';
import { VENUE_UNIT_TIERS } from '@jeiger/contracts';

export class VenueUnitParamDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  businessId!: string;

  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  unitId!: string;
}

export class VenueUnitDetailsDto {
  @ApiProperty({ type: [String], maxItems: 10, example: ['pickleball'] })
  @IsArray()
  @ArrayMaxSize(10)
  @IsString({ each: true })
  @MaxLength(40, { each: true })
  sports!: string[];

  @ApiProperty({ nullable: true, type: Boolean })
  @IsOptional()
  @IsBoolean()
  indoor!: boolean | null;

  @ApiProperty({ enum: VENUE_UNIT_TIERS })
  @IsIn([...VENUE_UNIT_TIERS])
  tier!: string;

  @ApiProperty({ nullable: true, type: String, maxLength: 40 })
  @IsOptional()
  @IsString()
  @MaxLength(40)
  surface!: string | null;
}
