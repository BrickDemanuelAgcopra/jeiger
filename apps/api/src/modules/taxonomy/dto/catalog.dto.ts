/**
 * Request and response shapes for the content catalogs (feature map §35).
 *
 * `catalog`, `key` and `locale` appear on the create DTO and on neither update
 * DTO, which is the row's identity stated in a type: a profile that stored
 * `interests: ['hiking']` would start meaning something else if any of the three
 * could move, so relocating an item is a delete and a create.
 */

import {
  CONTENT_CATALOGS,
  TAXONOMY_STATUSES,
  type ContentCatalog,
  type TaxonomyStatus,
} from '@jeiger/contracts';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsIn,
  IsInt,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Matches,
  Min,
} from 'class-validator';

/** A BCP-47 tag, matched here as well as in zod so a bad one is a 400. */
const BCP_47 = /^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$/u;

export class CatalogParamDto {
  @ApiProperty({ enum: CONTENT_CATALOGS })
  @IsIn(CONTENT_CATALOGS)
  catalog!: ContentCatalog;
}

export class CatalogItemIdParamDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID('4')
  id!: string;
}

export class CatalogItemsQueryDto {
  @ApiPropertyOptional({
    example: 'en-GB',
    description: 'Falls back once to `notification.default_locale`.',
  })
  @IsOptional()
  @IsString()
  @Length(2, 35)
  @Matches(BCP_47)
  locale?: string;
}

export class ListCatalogItemsQueryDto extends CatalogItemsQueryDto {
  @ApiPropertyOptional({ enum: CONTENT_CATALOGS })
  @IsOptional()
  @IsIn(CONTENT_CATALOGS)
  catalog?: ContentCatalog;

  @ApiPropertyOptional({ enum: TAXONOMY_STATUSES })
  @IsOptional()
  @IsIn(TAXONOMY_STATUSES)
  status?: TaxonomyStatus;
}

export class CatalogItemCreateDto {
  @ApiProperty({ enum: CONTENT_CATALOGS })
  @IsIn(CONTENT_CATALOGS)
  catalog!: ContentCatalog;

  @ApiProperty({ example: 'rock_climbing' })
  @IsString()
  @Length(1, 80)
  key!: string;

  @ApiProperty({ example: 'en' })
  @IsString()
  @Length(2, 35)
  @Matches(BCP_47)
  locale!: string;

  @ApiProperty() @IsString() @Length(1, 500) label!: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @Length(1, 2000) description?: string;
  @ApiPropertyOptional() @IsOptional() @Type(() => Number) @IsInt() @Min(0) position?: number;

  @ApiPropertyOptional({ enum: TAXONOMY_STATUSES })
  @IsOptional()
  @IsIn(TAXONOMY_STATUSES)
  status?: TaxonomyStatus;

  @ApiPropertyOptional({
    type: Object,
    description: 'Whatever this catalogue needs and the others do not — a duration, a severity.',
  })
  @IsOptional()
  @IsObject()
  metadata?: Record<string, unknown>;
}

export class CatalogItemUpdateDto {
  @ApiPropertyOptional() @IsOptional() @IsString() @Length(1, 500) label?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @Length(1, 2000) description?: string;
  @ApiPropertyOptional() @IsOptional() @Type(() => Number) @IsInt() @Min(0) position?: number;

  @ApiPropertyOptional({ enum: TAXONOMY_STATUSES })
  @IsOptional()
  @IsIn(TAXONOMY_STATUSES)
  status?: TaxonomyStatus;

  @ApiPropertyOptional({ type: Object })
  @IsOptional()
  @IsObject()
  metadata?: Record<string, unknown>;
}

export class CatalogItemResponse {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ enum: CONTENT_CATALOGS }) catalog!: ContentCatalog;
  @ApiProperty() key!: string;
  @ApiProperty() locale!: string;
  @ApiProperty() label!: string;
  @ApiProperty({ nullable: true }) description!: string | null;
  @ApiProperty() position!: number;
  @ApiProperty({ enum: TAXONOMY_STATUSES }) status!: TaxonomyStatus;
  @ApiProperty({ type: Object }) metadata!: Record<string, unknown>;
  @ApiProperty({ format: 'uuid', nullable: true }) updatedBy!: string | null;
  @ApiProperty() createdAt!: string;
  @ApiProperty() updatedAt!: string;
}
