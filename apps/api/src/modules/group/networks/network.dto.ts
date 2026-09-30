/**
 * Request DTOs for Pro Networks (P100a · `NET-1`). Outer bounds only: the
 * product limits are the group's config rows, resolved in `NetworkService`
 * (the `CreateGroupDto` arrangement).
 */

import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUrl,
  IsUUID,
  Length,
  Max,
  Min,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import {
  NETWORK_DECISIONS,
  NETWORK_STATUSES,
  type NetworkDecision,
  type NetworkStatus,
} from '@jeiger/contracts';

import { GroupSocialLinkDto } from '../dto/group.dto.js';

const NAME_MAX = 500;
const DESCRIPTION_MAX = 100_000;
const URL_MAX = 2_048;

export class NetworkParamDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID('4')
  networkId!: string;
}

export class NetworkSlugParamDto {
  @ApiProperty({ description: 'A network id or its URL.' })
  @IsString()
  @Length(1, 200)
  idOrSlug!: string;
}

export class NetworkGroupParamDto extends NetworkParamDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID('4')
  groupId!: string;
}

export class NetworkAdminParamDto extends NetworkParamDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID('4')
  assignmentId!: string;
}

export class NetworkInvitationParamDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID('4')
  groupId!: string;

  @ApiProperty({ format: 'uuid' })
  @IsUUID('4')
  invitationId!: string;
}

export class CreateNetworkDto {
  @ApiProperty()
  @IsString()
  @Length(1, NAME_MAX)
  name!: string;

  @ApiPropertyOptional({
    description:
      'The network’s URL, validated against `group.slug_rules`. A collision is refused; ' +
      'omitted derives one from the name.',
  })
  @IsOptional()
  @IsString()
  @Length(1, 200)
  slug?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @Length(0, DESCRIPTION_MAX)
  description?: string;

  @ApiPropertyOptional({ description: 'Checked against `sponsor.url_policy`.' })
  @IsOptional()
  @IsUrl({ require_protocol: true })
  @Length(1, URL_MAX)
  websiteUrl?: string;

  @ApiPropertyOptional({ type: [GroupSocialLinkDto] })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(50)
  @ValidateNested({ each: true })
  @Type(() => GroupSocialLinkDto)
  socialLinks?: GroupSocialLinkDto[];
}

/** Absent leaves a field alone; `null` clears it. */
export class UpdateNetworkDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @Length(1, NAME_MAX)
  name?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @Length(1, 200)
  slug?: string;

  @ApiPropertyOptional({ nullable: true, type: String })
  @ValidateIf((_, value) => value !== null && value !== undefined)
  @IsString()
  @Length(0, DESCRIPTION_MAX)
  description?: string | null;

  @ApiPropertyOptional({ nullable: true, type: String })
  @ValidateIf((_, value) => value !== null && value !== undefined)
  @IsUrl({ require_protocol: true })
  @Length(1, URL_MAX)
  websiteUrl?: string | null;

  @ApiPropertyOptional({ type: [GroupSocialLinkDto] })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(50)
  @ValidateNested({ each: true })
  @Type(() => GroupSocialLinkDto)
  socialLinks?: GroupSocialLinkDto[];

  @ApiPropertyOptional({
    nullable: true,
    type: String,
    format: 'uuid',
    description: 'One of this network’s own photos (`media` owner `network`).',
  })
  @ValidateIf((_, value) => value !== null && value !== undefined)
  @IsUUID('4')
  logoMediaId?: string | null;

  @ApiPropertyOptional({ nullable: true, type: String, format: 'uuid' })
  @ValidateIf((_, value) => value !== null && value !== undefined)
  @IsUUID('4')
  headerMediaId?: string | null;
}

export class InviteNetworkGroupDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID('4')
  groupId!: string;
}

export class AddNetworkAdminDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID('4')
  userId!: string;
}

export class NetworkDecisionDto {
  @ApiProperty({ enum: NETWORK_DECISIONS })
  @IsIn(NETWORK_DECISIONS)
  decision!: NetworkDecision;

  @ApiPropertyOptional({ description: 'Why — read by the network’s admins.' })
  @IsOptional()
  @IsString()
  @Length(0, 2_000)
  note?: string;
}

export class AdminNetworkListQueryDto {
  @ApiPropertyOptional({ enum: NETWORK_STATUSES })
  @IsOptional()
  @IsIn(NETWORK_STATUSES)
  status?: NetworkStatus;

  @ApiPropertyOptional({ description: 'The `nextCursor` of the previous page.' })
  @IsOptional()
  @IsString()
  @Length(1, 100)
  cursor?: string;

  @ApiPropertyOptional({ minimum: 1, maximum: 100, default: 25 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;
}
