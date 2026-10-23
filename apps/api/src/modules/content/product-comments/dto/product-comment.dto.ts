/**
 * The wire shapes of the product comment routes (TASK-132 · `HOME-9`). The
 * contracts are `ProductCommentWriteSchema`, `ProductCommentSchema` and
 * `ProductCommentPageSchema`; these are their class-validator and Swagger
 * mirrors, with the same bounds as the event comment DTOs they follow.
 */

import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
import {
  COMMUNITY_BODY_CEILING,
  COMMUNITY_POST_STATUSES,
  EVENT_COMMENT_SORTS,
  type CommunityPostStatus,
  type ProductCommentSort,
} from '@jeiger/contracts';

import { PRODUCT_COMMENT_PAGE_MAX } from '../product-comments.constants.js';

/* -------------------------------------------------------------- parameters */

export class ProductCommentProductParamDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID('4')
  productId!: string;
}

export class ProductCommentParamDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID('4')
  commentId!: string;
}

export class ProductCommentPageQueryDto {
  @ApiPropertyOptional({ enum: EVENT_COMMENT_SORTS, default: 'newest' })
  @IsOptional()
  @IsIn(EVENT_COMMENT_SORTS)
  sort?: ProductCommentSort;

  @ApiPropertyOptional({ minimum: 1, maximum: PRODUCT_COMMENT_PAGE_MAX, default: 20 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(PRODUCT_COMMENT_PAGE_MAX)
  limit?: number;

  @ApiPropertyOptional({ minimum: 0, maximum: 10_000, default: 0 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(10_000)
  offset?: number;
}

/* ------------------------------------------------------------------- bodies */

export class WriteProductCommentDto {
  @ApiProperty({
    maxLength: COMMUNITY_BODY_CEILING,
    description: 'Bounded by `product.comment_max_length`.',
  })
  @IsString()
  @MinLength(1)
  @MaxLength(COMMUNITY_BODY_CEILING)
  body!: string;

  @ApiPropertyOptional({ format: 'uuid', description: 'The comment this replies to.' })
  @IsOptional()
  @IsUUID('4')
  parentId?: string;
}

export class UpdateProductCommentDto {
  @ApiProperty({ maxLength: COMMUNITY_BODY_CEILING })
  @IsString()
  @MinLength(1)
  @MaxLength(COMMUNITY_BODY_CEILING)
  body!: string;
}

export class ReportProductCommentDto {
  @ApiProperty({ maxLength: 120, description: 'A `report_reasons` catalogue key.' })
  @IsString()
  @MinLength(1)
  @MaxLength(120)
  reason!: string;

  @ApiPropertyOptional({ maxLength: 2000 })
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  note?: string;
}

export class RemoveProductCommentDto {
  @ApiProperty({ minLength: 3, maxLength: 500 })
  @IsString()
  @MinLength(3)
  @MaxLength(500)
  reason!: string;
}

/* ---------------------------------------------------------------- responses */

export class ProductCommentAuthorResponse {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ nullable: true }) displayName!: string | null;
}

export class ProductCommentResponse {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ format: 'uuid' }) productId!: string;
  @ApiProperty({ format: 'uuid', nullable: true }) parentId!: string | null;
  @ApiProperty({ format: 'uuid', nullable: true }) rootId!: string | null;
  @ApiProperty() depth!: number;
  @ApiProperty({ type: ProductCommentAuthorResponse, nullable: true })
  author!: ProductCommentAuthorResponse | null;
  @ApiProperty({ description: 'The author could act as the product’s business.' })
  byOwner!: boolean;
  @ApiProperty({ nullable: true, description: 'Null on a deleted or removed comment.' })
  body!: string | null;
  @ApiProperty({ enum: COMMUNITY_POST_STATUSES }) status!: CommunityPostStatus;
  @ApiProperty() likeCount!: number;
  @ApiProperty() replyCount!: number;
  @ApiProperty() likedByViewer!: boolean;
  @ApiProperty() canEdit!: boolean;
  @ApiProperty() canDelete!: boolean;
  @ApiProperty() canModerate!: boolean;
  @ApiProperty() canReply!: boolean;
  @ApiProperty() canReport!: boolean;
  @ApiProperty({ nullable: true }) editedAt!: string | null;
  @ApiProperty() createdAt!: string;
}

export class ProductCommentPageResponse {
  @ApiProperty({ type: [ProductCommentResponse] }) items!: ProductCommentResponse[];
  @ApiProperty() total!: number;
  @ApiProperty({ description: 'The `product_comments` flag is on for this request.' })
  open!: boolean;
  @ApiProperty({ description: '`open`, and the viewer is signed in.' }) canComment!: boolean;
  @ApiProperty({ description: '`product.comment_max_length`.' }) maxLength!: number;
}

export class ProductCommentRepliesResponse {
  @ApiProperty({ type: [ProductCommentResponse] }) items!: ProductCommentResponse[];
  @ApiProperty() total!: number;
}

export class ProductCommentLikeCountResponse {
  @ApiProperty() likeCount!: number;
}
