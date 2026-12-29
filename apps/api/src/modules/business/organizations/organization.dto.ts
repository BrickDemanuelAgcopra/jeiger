/**
 * Request DTOs for enterprise organizations (P101a · `ADS-3`). The bounds are
 * the contracts schemas' (`organizations.ts`), restated as decorators so the
 * global `ValidationPipe` refuses an oversize or unknown field before a
 * service runs.
 */

import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  ArrayMaxSize,
  IsArray,
  IsIn,
  IsInt,
  IsLatitude,
  IsLongitude,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateIf,
} from 'class-validator';
import { Type } from 'class-transformer';
import {
  BUSINESS_MODULES,
  LOCATION_GROUP_NAME_MAX,
  ORGANIZATION_DECISIONS,
  ORGANIZATION_DESCRIPTION_MAX,
  ORGANIZATION_IMPORT_MAX_CHARS,
  ORGANIZATION_NAME_MAX,
  ORGANIZATION_STATUSES,
  type BusinessModule,
  type OrganizationDecision,
  type OrganizationStatus,
} from '@jeiger/contracts';

/** `StoreCodeSchema`'s pattern, restated for the pipe. */
const STORE_CODE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/u;

export class OrganizationParamDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID('4')
  organizationId!: string;
}

export class OrganizationLocationParamDto extends OrganizationParamDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID('4')
  locationId!: string;
}

export class OrganizationGroupParamDto extends OrganizationParamDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID('4')
  groupId!: string;
}

export class OrganizationAssignmentParamDto extends OrganizationParamDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID('4')
  assignmentId!: string;
}

export class OrganizationImportParamDto extends OrganizationParamDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID('4')
  importId!: string;
}

export class OrganizationBusinessParamDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID('4')
  businessId!: string;
}

export class CreateOrganizationDto {
  @ApiProperty({ maxLength: ORGANIZATION_NAME_MAX })
  @IsString()
  @Length(1, ORGANIZATION_NAME_MAX)
  name!: string;

  @ApiPropertyOptional({ maxLength: ORGANIZATION_DESCRIPTION_MAX })
  @IsOptional()
  @IsString()
  @MaxLength(ORGANIZATION_DESCRIPTION_MAX)
  description?: string;
}

export class UpdateOrganizationDto {
  @ApiPropertyOptional({ maxLength: ORGANIZATION_NAME_MAX })
  @IsOptional()
  @IsString()
  @Length(1, ORGANIZATION_NAME_MAX)
  name?: string;

  @ApiPropertyOptional({ maxLength: ORGANIZATION_DESCRIPTION_MAX, nullable: true })
  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @IsString()
  @MaxLength(ORGANIZATION_DESCRIPTION_MAX)
  description?: string | null;
}

export class AddOrganizationLocationDto {
  @ApiProperty({ format: 'uuid', description: 'A listing whose team you manage.' })
  @IsUUID('4')
  businessId!: string;

  @ApiPropertyOptional({ description: 'The location’s store code, unique in the organization.' })
  @IsOptional()
  @IsString()
  @Matches(STORE_CODE)
  storeCode?: string;
}

export class UpdateOrganizationLocationDto {
  @ApiProperty({ nullable: true, description: '`null` clears it.' })
  @ValidateIf((_, value) => value !== null)
  @IsString()
  @Matches(STORE_CODE)
  storeCode!: string | null;
}

export class LocationGroupDto {
  @ApiProperty({ maxLength: LOCATION_GROUP_NAME_MAX })
  @IsString()
  @Length(1, LOCATION_GROUP_NAME_MAX)
  name!: string;
}

export class LocationGroupMembersDto {
  @ApiProperty({ type: [String], description: 'Replaces the members; each an active location.' })
  @IsArray()
  @ArrayMaxSize(5_000)
  @IsUUID('4', { each: true })
  businessIds!: string[];
}

export class OrganizationTeamGrantDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID('4')
  userId!: string;

  @ApiProperty({
    description: 'One of §38’s business roles (`business.owner` … `business.billing_only`).',
  })
  @IsString()
  @Length(1, 100)
  role!: string;

  @ApiPropertyOptional({
    format: 'uuid',
    description: 'Grant at one location group instead of the whole organization.',
  })
  @IsOptional()
  @IsUUID('4')
  locationGroupId?: string;

  @ApiPropertyOptional({ enum: BUSINESS_MODULES, isArray: true })
  @IsOptional()
  @IsArray()
  @IsIn(BUSINESS_MODULES, { each: true })
  modules?: BusinessModule[];
}

export class CreateOrganizationImportDto {
  @ApiProperty({
    maxLength: ORGANIZATION_IMPORT_MAX_CHARS,
    description:
      'The CSV text. Columns: `location` (store code or business id) and any of ' +
      '`description`, `phone`, `website`, `email`, `hours`, `special_hours_date`, ' +
      '`special_hours`, `highlights`, `cta_action`, `cta_label`. An empty cell leaves the field as it is.',
  })
  @IsString()
  @Length(1, ORGANIZATION_IMPORT_MAX_CHARS)
  csv!: string;
}

export class OrganizationDecisionDto {
  @ApiProperty({ enum: ORGANIZATION_DECISIONS })
  @IsIn(ORGANIZATION_DECISIONS)
  decision!: OrganizationDecision;

  @ApiPropertyOptional({ maxLength: 2_000 })
  @IsOptional()
  @IsString()
  @MaxLength(2_000)
  note?: string;
}

export class AdminOrganizationListQueryDto {
  @ApiPropertyOptional({ enum: ORGANIZATION_STATUSES })
  @IsOptional()
  @IsIn(ORGANIZATION_STATUSES)
  status?: OrganizationStatus;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(200)
  cursor?: string;

  @ApiPropertyOptional({ minimum: 1, maximum: 100, default: 25 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;
}

/** TASK-336 · the public page's parameters. */
export class OrganizationPageParamDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID('4')
  organizationId!: string;
}

export class OrganizationPageListingParamDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID('4')
  businessId!: string;
}

export class OrganizationPageQueryDto {
  @ApiPropertyOptional({ minimum: -90, maximum: 90 })
  @IsOptional()
  @IsLatitude()
  lat?: string;

  @ApiPropertyOptional({ minimum: -180, maximum: 180 })
  @IsOptional()
  @IsLongitude()
  lng?: string;
}
