/**
 * The syndication routes' DTOs (P106e · ADR-166). Validated twice, the
 * module's convention: `class-validator` here for the global pipe, then the
 * contracts' `.strict()` schema in the controller.
 */

import { AD_NETWORK_NAME_MAX } from '@jeiger/contracts';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsISO8601,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  MaxLength,
  MinLength,
} from 'class-validator';

const KEY = /^[a-z][a-z0-9_]{1,39}$/u;

export class NetworkParamDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  networkId!: string;
}

export class AdNetworkWriteDto {
  @ApiProperty({
    example: 'acme_ads',
    description: 'Lower-case letters, digits and _, a letter first.',
  })
  @IsString()
  @Matches(KEY)
  key!: string;

  @ApiProperty({ maxLength: AD_NETWORK_NAME_MAX })
  @IsString()
  @MinLength(1)
  @MaxLength(AD_NETWORK_NAME_MAX)
  name!: string;

  @ApiProperty({
    example: 'acme',
    description: 'The key of the adapter that talks to the network.',
  })
  @IsString()
  @Matches(KEY)
  adapter!: string;
}

export class AdNetworkPatchDto {
  @ApiPropertyOptional({ maxLength: AD_NETWORK_NAME_MAX })
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(AD_NETWORK_NAME_MAX)
  name?: string;

  @ApiPropertyOptional({ description: 'Only while the network is a draft.' })
  @IsOptional()
  @IsString()
  @Matches(KEY)
  adapter?: string;
}

export class SyndicationReportQueryDto {
  @ApiProperty({ example: '2026-10-01' })
  @IsISO8601({ strict: true })
  @Matches(/^\d{4}-\d{2}-\d{2}$/u)
  from!: string;

  @ApiProperty({ example: '2026-10-31' })
  @IsISO8601({ strict: true })
  @Matches(/^\d{4}-\d{2}-\d{2}$/u)
  to!: string;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  networkId?: string;
}
