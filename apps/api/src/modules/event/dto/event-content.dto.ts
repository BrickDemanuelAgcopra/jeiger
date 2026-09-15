/**
 * The wire shapes of P50's event routes — comments, the report queue and the
 * chat (`EVT-9`, `SOC-4`). The contracts are `EventCommentWriteSchema`,
 * `EventCommentSchema`, `CommunityReportWriteSchema`,
 * `CommunityModerationWriteSchema`, `CommunityReportDecisionSchema` and
 * `EventChatJoinSchema` in `@jeiger/contracts`; these are their class-validator
 * and Swagger mirrors, with the same bounds.
 */

import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsBoolean,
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
  COMMUNITY_REPORT_DECISIONS,
  COMMUNITY_REPORT_STATUSES,
  EVENT_COMMENT_SORTS,
  type CommunityPostStatus,
  type CommunityReportStatus,
  type EventCommentSort,
} from '@jeiger/contracts';

import { COMMENT_PAGE_MAX } from '../event.constants.js';

/* -------------------------------------------------------------- parameters */

export class CommentParamDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID('4')
  commentId!: string;
}

export class CommentReportParamDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID('4')
  reportId!: string;
}

export class CommentPageQueryDto {
  @ApiPropertyOptional({ enum: EVENT_COMMENT_SORTS, default: 'newest' })
  @IsOptional()
  @IsIn(EVENT_COMMENT_SORTS)
  sort?: EventCommentSort;

  @ApiPropertyOptional({ minimum: 1, maximum: COMMENT_PAGE_MAX, default: 20 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(COMMENT_PAGE_MAX)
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

export class WriteCommentDto {
  @ApiProperty({
    maxLength: COMMUNITY_BODY_CEILING,
    description: 'Bounded by `event.comment_max_length`.',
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

export class UpdateCommentDto {
  @ApiProperty({ maxLength: COMMUNITY_BODY_CEILING })
  @IsString()
  @MinLength(1)
  @MaxLength(COMMUNITY_BODY_CEILING)
  body!: string;
}

export class ReportPostDto {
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

export class ModeratePostDto {
  @ApiProperty({ minLength: 3, maxLength: 500 })
  @IsString()
  @MinLength(3)
  @MaxLength(500)
  reason!: string;
}

export class DecideReportDto extends ModeratePostDto {
  @ApiProperty({ enum: COMMUNITY_REPORT_DECISIONS })
  @IsIn(COMMUNITY_REPORT_DECISIONS)
  decision!: (typeof COMMUNITY_REPORT_DECISIONS)[number];

  @ApiPropertyOptional({ description: 'With `resolved`, also take the post down.' })
  @IsOptional()
  @IsBoolean()
  removePost?: boolean;
}

/* ---------------------------------------------------------------- responses */

export class CommunityAuthorResponse {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ nullable: true }) displayName!: string | null;
}

export class EventCommentResponse {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ format: 'uuid' }) eventId!: string;
  @ApiProperty({ format: 'uuid', nullable: true }) parentId!: string | null;
  @ApiProperty({ format: 'uuid', nullable: true }) rootId!: string | null;
  @ApiProperty() depth!: number;
  @ApiProperty({ type: CommunityAuthorResponse, nullable: true })
  author!: CommunityAuthorResponse | null;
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
  @ApiProperty({ nullable: true }) editedAt!: string | null;
  @ApiProperty() createdAt!: string;
}

export class EventCommentPageResponse {
  @ApiProperty({ type: [EventCommentResponse] }) items!: EventCommentResponse[];
  @ApiProperty() total!: number;
}

export class LikeCountResponse {
  @ApiProperty() likeCount!: number;
}

export class CommunityReportResponse {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ format: 'uuid', description: 'The comment, discussion or reply reported.' })
  postId!: string;
  @ApiProperty() reason!: string;
  @ApiProperty({ nullable: true }) note!: string | null;
  @ApiProperty({ enum: COMMUNITY_REPORT_STATUSES }) status!: CommunityReportStatus;
  @ApiProperty() createdAt!: string;
}

export class CommunityReportListResponse {
  @ApiProperty({ type: [CommunityReportResponse] }) items!: CommunityReportResponse[];
}

export class EventChatJoinResponse {
  @ApiProperty({ format: 'uuid', description: 'Open it through `/conversations/:id`.' })
  conversationId!: string;
  @ApiProperty() created!: boolean;
}
