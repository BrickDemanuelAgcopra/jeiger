/**
 * Request and response shapes for `modules/taxonomy` (`TAX-1`..`TAX-4`).
 *
 * The division of labour `geo.dto.ts` states: `class-validator` checks the
 * envelope at the Nest boundary — types, ranges, enums — and the shared zod
 * schema checks the parts that are a *rule*, the cross-field invariants no
 * decorator expresses ("a category states a kind or a parent, never both", "a
 * filter kind has to suit the attribute type"). The zod half is shared with the
 * admin console, so the console refuses the same payload before offering to
 * save it.
 */

import {
  ATTRIBUTE_FILTER_CONTROLS,
  ATTRIBUTE_FILTER_KINDS,
  ATTRIBUTE_TYPES,
  CATEGORY_ELIGIBILITY_KEYS,
  CATEGORY_KINDS,
  TAXONOMY_STATUSES,
  TOPIC_ENTITY_TYPES,
  type AttributeFilterControl,
  type AttributeFilterKind,
  type AttributeType,
  type CategoryEligibilityKey,
  type CategoryKind,
  type TaxonomyStatus,
  type TopicEntityType,
} from '@jeiger/contracts';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type, type TransformFnParams } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUrl,
  IsUUID,
  Length,
  Min,
  ValidateNested,
} from 'class-validator';

/* ------------------------------------------------------------------- shared */

export class TaxonomyIdParamDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID('4')
  id!: string;
}

/** `?include_disabled=true` on a query string arrives as the text `'true'`. */
function queryBoolean({ value }: TransformFnParams): unknown {
  if (typeof value !== 'string') return value;
  if (value === 'true') return true;
  if (value === 'false') return false;
  return value;
}

/* --------------------------------------------------------------- categories */

export class ListCategoriesQueryDto {
  @ApiPropertyOptional({ enum: CATEGORY_KINDS })
  @IsOptional()
  @IsIn(CATEGORY_KINDS)
  kind?: CategoryKind;

  @ApiPropertyOptional({ enum: TAXONOMY_STATUSES })
  @IsOptional()
  @IsIn(TAXONOMY_STATUSES)
  status?: TaxonomyStatus;

  @ApiPropertyOptional({ format: 'uuid', description: 'Direct children of this category.' })
  @IsOptional()
  @IsUUID('4')
  parentId?: string;

  @ApiPropertyOptional({ description: 'Nest the result instead of returning it flat.' })
  @IsOptional()
  @Transform(queryBoolean)
  @IsBoolean()
  tree?: boolean;
}

export class CategorySeoDto {
  @ApiPropertyOptional() @IsOptional() @IsString() @Length(1, 160) title?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @Length(1, 320) description?: string;

  @ApiPropertyOptional({ type: [String] })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(25)
  @IsString({ each: true })
  keywords?: string[];

  @ApiPropertyOptional() @IsOptional() @IsString() @Length(1, 300) canonicalPath?: string;
}

export class CategoryCreateDto {
  @ApiPropertyOptional({ enum: CATEGORY_KINDS, description: 'A root states its kind.' })
  @IsOptional()
  @IsIn(CATEGORY_KINDS)
  kind?: CategoryKind;

  @ApiPropertyOptional({
    format: 'uuid',
    description: 'A child states its parent and takes its kind.',
  })
  @IsOptional()
  @IsUUID('4')
  parentId?: string;

  @ApiProperty() @IsString() @Length(1, 120) name!: string;
  @ApiProperty({ example: 'coffee-shops' }) @IsString() @Length(1, 120) slug!: string;

  @ApiPropertyOptional({ description: 'An icon name from the design system, not a URL.' })
  @IsOptional()
  @IsString()
  @Length(1, 80)
  icon?: string;

  @ApiPropertyOptional() @IsOptional() @IsUrl() @Length(1, 2000) imageUrl?: string;

  @ApiPropertyOptional({ type: [String], description: 'What P21 expands a query against.' })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(50)
  @IsString({ each: true })
  synonyms?: string[];

  @ApiPropertyOptional({ type: CategorySeoDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => CategorySeoDto)
  seo?: CategorySeoDto;

  @ApiPropertyOptional({ enum: TAXONOMY_STATUSES })
  @IsOptional()
  @IsIn(TAXONOMY_STATUSES)
  status?: TaxonomyStatus;

  @ApiPropertyOptional() @IsOptional() @Type(() => Number) @IsInt() @Min(0) position?: number;
}

/**
 * Neither `kind` nor `parentId` — re-parenting silently re-files everything
 * underneath, so moving a category is a delete and a create.
 */
export class CategoryUpdateDto {
  @ApiPropertyOptional() @IsOptional() @IsString() @Length(1, 120) name?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @Length(1, 120) slug?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @Length(1, 80) icon?: string;
  @ApiPropertyOptional() @IsOptional() @IsUrl() @Length(1, 2000) imageUrl?: string;

  @ApiPropertyOptional({ type: [String] })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(50)
  @IsString({ each: true })
  synonyms?: string[];

  @ApiPropertyOptional({ type: CategorySeoDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => CategorySeoDto)
  seo?: CategorySeoDto;

  @ApiPropertyOptional({ enum: TAXONOMY_STATUSES })
  @IsOptional()
  @IsIn(TAXONOMY_STATUSES)
  status?: TaxonomyStatus;

  @ApiPropertyOptional() @IsOptional() @Type(() => Number) @IsInt() @Min(0) position?: number;
}

export class CategoryAttributeGroupsDto {
  @ApiProperty({ type: [String], format: 'uuid', description: 'Replaces the whole set.' })
  @IsArray()
  @ArrayMaxSize(50)
  @IsUUID('4', { each: true })
  groupIds!: string[];
}

export class CategoryResponse {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ enum: CATEGORY_KINDS }) kind!: CategoryKind;
  @ApiProperty({ format: 'uuid', nullable: true }) parentId!: string | null;
  @ApiProperty() name!: string;
  @ApiProperty() slug!: string;
  @ApiProperty({ nullable: true }) icon!: string | null;
  @ApiProperty({ nullable: true }) imageUrl!: string | null;
  @ApiProperty({ type: [String] }) synonyms!: string[];
  @ApiProperty({ type: Object }) seo!: Record<string, unknown>;
  @ApiProperty({ enum: TAXONOMY_STATUSES }) status!: TaxonomyStatus;
  @ApiProperty() position!: number;
  @ApiProperty() createdAt!: string;
  @ApiProperty() updatedAt!: string;
}

/* ------------------------------------------------------------------- topics */

export class ListTopicsQueryDto {
  @ApiPropertyOptional({ description: 'Include topics that have been merged away.' })
  @IsOptional()
  @Transform(queryBoolean)
  @IsBoolean()
  includeMerged?: boolean;
}

export class TopicCreateDto {
  @ApiProperty() @IsString() @Length(1, 120) name!: string;
  @ApiProperty({ example: 'live-music' }) @IsString() @Length(1, 120) slug!: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @Length(1, 500) description?: string;

  @ApiPropertyOptional({ enum: ['active', 'disabled'] })
  @IsOptional()
  @IsIn(['active', 'disabled'])
  status?: 'active' | 'disabled';
}

export class TopicUpdateDto extends TopicCreateDto {
  @ApiPropertyOptional() @IsOptional() @IsString() @Length(1, 120) declare name: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @Length(1, 120) declare slug: string;
}

export class TopicMergeDto {
  @ApiProperty({ format: 'uuid', description: 'The topic that absorbs this one.' })
  @IsUUID('4')
  targetId!: string;

  @ApiPropertyOptional({ description: 'Recorded in `admin_audit`; a merge has no undo button.' })
  @IsOptional()
  @IsString()
  @Length(1, 500)
  reason?: string;
}

export class TopicAssignDto {
  @ApiProperty({ enum: TOPIC_ENTITY_TYPES })
  @IsIn(TOPIC_ENTITY_TYPES)
  entityType!: TopicEntityType;

  @ApiProperty({ format: 'uuid' })
  @IsUUID('4')
  entityId!: string;

  @ApiProperty({ type: [String], format: 'uuid', description: 'Replaces the whole set.' })
  @IsArray()
  // The configured limit is checked on the *resolved* set, after merges are
  // followed and duplicates dropped; this is the bound on how much work that
  // resolution can be asked to do.
  @ArrayMaxSize(50)
  @IsUUID('4', { each: true })
  topicIds!: string[];
}

export class TopicResponse {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() name!: string;
  @ApiProperty() slug!: string;
  @ApiProperty({ nullable: true }) description!: string | null;
  @ApiProperty() status!: string;
  @ApiProperty({ format: 'uuid', nullable: true }) mergedIntoId!: string | null;
  @ApiProperty() createdAt!: string;
  @ApiProperty() updatedAt!: string;
}

export class TopicMergeResultResponse {
  @ApiProperty({ type: TopicResponse }) source!: TopicResponse;
  @ApiProperty({ type: TopicResponse }) target!: TopicResponse;
  @ApiProperty({ description: 'References moved from source to target.' }) reassigned!: number;
  @ApiProperty({ description: 'References dropped because the entity already carried the target.' })
  deduplicated!: number;
}

export class TrendingTopicResponse {
  @ApiProperty({ type: TopicResponse }) topic!: TopicResponse;
  @ApiProperty() assignments!: number;
}

/* --------------------------------------------------------------- attributes */

export class AttributeFilterMappingDto {
  @ApiProperty({ example: 'attributes.wifi', description: 'The indexed field P21 queries.' })
  @IsString()
  @Length(1, 160)
  field!: string;

  @ApiProperty({ enum: ATTRIBUTE_FILTER_KINDS })
  @IsIn(ATTRIBUTE_FILTER_KINDS)
  kind!: AttributeFilterKind;

  @ApiProperty({ enum: ATTRIBUTE_FILTER_CONTROLS })
  @IsIn(ATTRIBUTE_FILTER_CONTROLS)
  control!: AttributeFilterControl;

  @ApiPropertyOptional() @IsOptional() @Type(() => Number) @IsInt() @Min(0) position?: number;
}

export class AttributeGroupWriteDto {
  @ApiProperty({ example: 'amenities' }) @IsString() @Length(1, 80) key!: string;
  @ApiProperty() @IsString() @Length(1, 120) label!: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @Length(1, 500) description?: string;
  @ApiPropertyOptional() @IsOptional() @Type(() => Number) @IsInt() @Min(0) position?: number;

  @ApiPropertyOptional({ enum: TAXONOMY_STATUSES })
  @IsOptional()
  @IsIn(TAXONOMY_STATUSES)
  status?: TaxonomyStatus;
}

export class AttributeGroupUpdateDto extends AttributeGroupWriteDto {
  @ApiPropertyOptional() @IsOptional() @IsString() @Length(1, 80) declare key: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @Length(1, 120) declare label: string;
}

/**
 * Creating an attribute. No `groupId`: the path names the group, and a body
 * that could name a different one would be a payload able to contradict its own
 * URL.
 */
export class AttributeWriteDto {
  @ApiProperty({ example: 'wifi' }) @IsString() @Length(1, 80) key!: string;
  @ApiProperty() @IsString() @Length(1, 120) label!: string;

  @ApiProperty({ enum: ATTRIBUTE_TYPES })
  @IsIn(ATTRIBUTE_TYPES)
  type!: AttributeType;

  @ApiPropertyOptional({ type: AttributeFilterMappingDto, nullable: true })
  @IsOptional()
  @ValidateNested()
  @Type(() => AttributeFilterMappingDto)
  filterMapping?: AttributeFilterMappingDto | null;

  @ApiPropertyOptional() @IsOptional() @Type(() => Number) @IsInt() @Min(0) position?: number;

  @ApiPropertyOptional({ enum: TAXONOMY_STATUSES })
  @IsOptional()
  @IsIn(TAXONOMY_STATUSES)
  status?: TaxonomyStatus;
}

export class AttributeUpdateDto extends AttributeWriteDto {
  /** Present only here: moving an attribute between families is an edit. */
  @ApiPropertyOptional({ format: 'uuid' }) @IsOptional() @IsUUID('4') groupId?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @Length(1, 80) declare key: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @Length(1, 120) declare label: string;

  @ApiPropertyOptional({ enum: ATTRIBUTE_TYPES })
  @IsOptional()
  @IsIn(ATTRIBUTE_TYPES)
  declare type: AttributeType;
}

export class AttributeOptionWriteDto {
  @ApiProperty({ example: 'free' }) @IsString() @Length(1, 80) key!: string;
  @ApiProperty() @IsString() @Length(1, 120) label!: string;
  @ApiPropertyOptional() @IsOptional() @Type(() => Number) @IsInt() @Min(0) position?: number;

  @ApiPropertyOptional({ enum: TAXONOMY_STATUSES })
  @IsOptional()
  @IsIn(TAXONOMY_STATUSES)
  status?: TaxonomyStatus;
}

export class AttributeOptionUpdateDto extends AttributeOptionWriteDto {
  @ApiPropertyOptional() @IsOptional() @IsString() @Length(1, 80) declare key: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @Length(1, 120) declare label: string;
}

export class ListAttributesQueryDto {
  @ApiPropertyOptional({ enum: TAXONOMY_STATUSES })
  @IsOptional()
  @IsIn(TAXONOMY_STATUSES)
  status?: TaxonomyStatus;

  @ApiPropertyOptional({ format: 'uuid', description: 'Only the families this category claims.' })
  @IsOptional()
  @IsUUID('4')
  categoryId?: string;
}

export class AttributeOptionResponse {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ format: 'uuid' }) attributeId!: string;
  @ApiProperty() key!: string;
  @ApiProperty() label!: string;
  @ApiProperty() position!: number;
  @ApiProperty({ enum: TAXONOMY_STATUSES }) status!: TaxonomyStatus;
  @ApiProperty() createdAt!: string;
  @ApiProperty() updatedAt!: string;
}

export class AttributeResponse {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ format: 'uuid' }) groupId!: string;
  @ApiProperty() key!: string;
  @ApiProperty() label!: string;
  @ApiProperty({ enum: ATTRIBUTE_TYPES }) type!: AttributeType;
  @ApiProperty({ type: AttributeFilterMappingDto, nullable: true })
  filterMapping!: AttributeFilterMappingDto | null;
  @ApiProperty() position!: number;
  @ApiProperty({ enum: TAXONOMY_STATUSES }) status!: TaxonomyStatus;
  @ApiProperty() createdAt!: string;
  @ApiProperty() updatedAt!: string;
}

export class AttributeGroupResponse {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() key!: string;
  @ApiProperty() label!: string;
  @ApiProperty({ nullable: true }) description!: string | null;
  @ApiProperty() position!: number;
  @ApiProperty({ enum: TAXONOMY_STATUSES }) status!: TaxonomyStatus;
  @ApiProperty() createdAt!: string;
  @ApiProperty() updatedAt!: string;
}

/* ---------------------------------------------- category feature eligibility */

export class CategoryEligibilityBodyDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID('4')
  categoryId!: string;

  @ApiProperty({
    enum: CATEGORY_ELIGIBILITY_KEYS,
    description: 'The five capabilities TAX-4 names. A category has no opinion on any other.',
  })
  @IsIn(CATEGORY_ELIGIBILITY_KEYS)
  featureKey!: CategoryEligibilityKey;

  @ApiProperty()
  @IsBoolean()
  enabled!: boolean;

  @ApiPropertyOptional({ description: 'Why this row exists; copied into the audit entry.' })
  @IsOptional()
  @IsString()
  @Length(1, 500)
  note?: string;
}

export class ListCategoryEligibilityQueryDto {
  @ApiPropertyOptional({ enum: CATEGORY_ELIGIBILITY_KEYS })
  @IsOptional()
  @IsIn(CATEGORY_ELIGIBILITY_KEYS)
  featureKey?: CategoryEligibilityKey;
}

export class CategoryEligibilityResponse {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ format: 'uuid' }) categoryId!: string;
  @ApiProperty({ enum: CATEGORY_ELIGIBILITY_KEYS }) featureKey!: string;
  @ApiProperty() enabled!: boolean;
  @ApiProperty({ nullable: true }) note!: string | null;
  @ApiProperty({ format: 'uuid', nullable: true }) updatedBy!: string | null;
  @ApiProperty() updatedAt!: string;
}
