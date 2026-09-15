/**
 * The wire shapes of P50's group routes — discussions, their moderation, group
 * statistics and organizer reputation (`GRP-4`, `SOC-4`). The contracts are in
 * `@jeiger/contracts` (`group-discussions.ts`, `organizer-reputation.ts`,
 * `event-comments.ts` for the shared report and moderation bodies); these are
 * their class-validator and Swagger mirrors, with the same bounds.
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
  ADMIN_REASON_MAX_LENGTH,
  ADMIN_REASON_MIN_LENGTH,
  COMMUNITY_BODY_CEILING,
  COMMUNITY_POST_STATUSES,
  COMMUNITY_REPORT_DECISIONS,
  COMMUNITY_REPORT_STATUSES,
  COMMUNITY_TITLE_CEILING,
  DISCUSSION_SORTS,
  type CommunityPostStatus,
  type CommunityReportStatus,
  type DiscussionSort,
} from '@jeiger/contracts';

/* -------------------------------------------------------------- parameters */

export class DiscussionParamDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID('4')
  groupId!: string;

  @ApiProperty({ format: 'uuid' })
  @IsUUID('4')
  discussionId!: string;
}

export class DiscussionReplyParamDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID('4')
  groupId!: string;

  @ApiProperty({ format: 'uuid' })
  @IsUUID('4')
  replyId!: string;
}

export class DiscussionReportParamDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID('4')
  groupId!: string;

  @ApiProperty({ format: 'uuid' })
  @IsUUID('4')
  reportId!: string;
}

export class OrganizerParamDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID('4')
  userId!: string;
}

export class DiscussionBoardQueryDto {
  @ApiPropertyOptional({
    enum: DISCUSSION_SORTS,
    description: 'Defaults to `group.discussion_default_sort`.',
  })
  @IsOptional()
  @IsIn(DISCUSSION_SORTS)
  sort?: DiscussionSort;

  @ApiPropertyOptional({ minimum: 1, maximum: 100 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;

  @ApiPropertyOptional({ minimum: 0, maximum: 10_000 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(10_000)
  offset?: number;
}

export class ReputationPageQueryDto {
  @ApiPropertyOptional({ minimum: 1, maximum: 100 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;

  @ApiPropertyOptional({ minimum: 0, maximum: 100_000 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(100_000)
  offset?: number;
}

/* ------------------------------------------------------------------- bodies */

export class WriteDiscussionDto {
  @ApiProperty({
    maxLength: COMMUNITY_TITLE_CEILING,
    description: 'Bounded by `group.discussion_title_max_length`.',
  })
  @IsString()
  @MinLength(1)
  @MaxLength(COMMUNITY_TITLE_CEILING)
  title!: string;

  @ApiProperty({
    maxLength: COMMUNITY_BODY_CEILING,
    description: 'Bounded by `group.discussion_body_max_length`.',
  })
  @IsString()
  @MinLength(1)
  @MaxLength(COMMUNITY_BODY_CEILING)
  body!: string;
}

export class UpdateDiscussionDto {
  @ApiPropertyOptional({ maxLength: COMMUNITY_TITLE_CEILING })
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(COMMUNITY_TITLE_CEILING)
  title?: string;

  @ApiPropertyOptional({ maxLength: COMMUNITY_BODY_CEILING })
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(COMMUNITY_BODY_CEILING)
  body?: string;
}

export class WriteDiscussionReplyDto {
  @ApiProperty({
    maxLength: COMMUNITY_BODY_CEILING,
    description: 'Bounded by `group.discussion_reply_max_length`.',
  })
  @IsString()
  @MinLength(1)
  @MaxLength(COMMUNITY_BODY_CEILING)
  body!: string;

  @ApiPropertyOptional({ format: 'uuid', description: 'A top-level reply this answers.' })
  @IsOptional()
  @IsUUID('4')
  parentReplyId?: string;
}

export class UpdateDiscussionReplyDto {
  @ApiProperty({ maxLength: COMMUNITY_BODY_CEILING })
  @IsString()
  @MinLength(1)
  @MaxLength(COMMUNITY_BODY_CEILING)
  body!: string;
}

/* ---------------------------------------------------------------- responses */

export class DiscussionAuthorResponse {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ nullable: true }) displayName!: string | null;
}

export class DiscussionResponse {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ format: 'uuid' }) groupId!: string;
  @ApiProperty({ type: DiscussionAuthorResponse, nullable: true })
  author!: DiscussionAuthorResponse | null;
  @ApiProperty({ nullable: true }) title!: string | null;
  @ApiProperty({ nullable: true }) body!: string | null;
  @ApiProperty({ enum: COMMUNITY_POST_STATUSES }) status!: CommunityPostStatus;
  @ApiProperty() locked!: boolean;
  @ApiProperty() likeCount!: number;
  @ApiProperty() replyCount!: number;
  @ApiProperty() likedByViewer!: boolean;
  @ApiProperty() followedByViewer!: boolean;
  @ApiProperty() canEdit!: boolean;
  @ApiProperty() canDelete!: boolean;
  @ApiProperty() canModerate!: boolean;
  @ApiProperty() canReply!: boolean;
  @ApiProperty() lastActivityAt!: string;
  @ApiProperty({ nullable: true }) editedAt!: string | null;
  @ApiProperty() createdAt!: string;
}

export class DiscussionBoardResponse {
  @ApiProperty({ type: [DiscussionResponse] }) items!: DiscussionResponse[];
  @ApiProperty() total!: number;
  @ApiProperty({ enum: DISCUSSION_SORTS }) sort!: DiscussionSort;
}

export class DiscussionReplyResponse {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ format: 'uuid' }) discussionId!: string;
  @ApiProperty({ format: 'uuid', nullable: true }) parentReplyId!: string | null;
  @ApiProperty({ type: DiscussionAuthorResponse, nullable: true })
  author!: DiscussionAuthorResponse | null;
  @ApiProperty({ nullable: true }) body!: string | null;
  @ApiProperty({ enum: COMMUNITY_POST_STATUSES }) status!: CommunityPostStatus;
  @ApiProperty() likeCount!: number;
  @ApiProperty() likedByViewer!: boolean;
  @ApiProperty() canEdit!: boolean;
  @ApiProperty() canDelete!: boolean;
  @ApiProperty() canModerate!: boolean;
  @ApiProperty({ nullable: true }) editedAt!: string | null;
  @ApiProperty() createdAt!: string;
}

export class DiscussionReplyPageResponse {
  @ApiProperty({ type: [DiscussionReplyResponse] }) items!: DiscussionReplyResponse[];
  @ApiProperty() total!: number;
}

export class GroupStatisticsResponse {
  @ApiProperty({ format: 'uuid' }) groupId!: string;
  @ApiProperty() membersActive!: number;
  @ApiProperty() membersJoinedLast30Days!: number;
  @ApiProperty() membersLeftLast30Days!: number;
  @ApiProperty() discussions!: number;
  @ApiProperty() discussionReplies!: number;
  @ApiProperty() eventsUpcoming!: number;
  @ApiProperty() eventsPast!: number;
  @ApiProperty() eventsCancelled!: number;
  @ApiProperty({ description: 'Standing Yes RSVPs across the group’s events.' })
  attendance!: number;
  @ApiProperty({ nullable: true, description: 'Null below `review.min_reviews_for_display`.' })
  rating!: number | null;
  @ApiProperty() reviewCount!: number;
  @ApiProperty() computedAt!: string;
}

export class OrganizerRecognitionResponse {
  @ApiProperty({ format: 'uuid' }) userId!: string;
  @ApiProperty() superOrganizer!: boolean;
  @ApiProperty() featured!: boolean;
}

export class ReputationComponentsResponse {
  @ApiProperty({ nullable: true }) rating!: number | null;
  @ApiProperty({ nullable: true }) activity!: number | null;
  @ApiProperty({ nullable: true }) reliability!: number | null;
  @ApiProperty({ nullable: true }) community!: number | null;
}

export class AdminOrganizerReputationResponse {
  @ApiProperty({ format: 'uuid' }) userId!: string;
  @ApiProperty() score!: number;
  @ApiProperty({ type: ReputationComponentsResponse }) components!: ReputationComponentsResponse;
  @ApiProperty() eventsHeld!: number;
  @ApiProperty() eventsCancelled!: number;
  @ApiProperty() ratingCount!: number;
  @ApiProperty() groupsRun!: number;
  @ApiProperty() activeMembers!: number;
  @ApiProperty() superOrganizer!: boolean;
  @ApiProperty() featured!: boolean;
  @ApiProperty() suppressed!: boolean;
  @ApiProperty({ nullable: true }) suppressedReason!: string | null;
  @ApiProperty() computedAt!: string;
}

export class AdminOrganizerReputationPageResponse {
  @ApiProperty({ type: [AdminOrganizerReputationResponse] })
  items!: AdminOrganizerReputationResponse[];
  @ApiProperty() total!: number;
}

export class FeaturedOrganizersResponse {
  @ApiProperty({ type: [OrganizerRecognitionResponse] }) items!: OrganizerRecognitionResponse[];
}

/* ------------------------------------------------- reports and moderation */

export class ReportDiscussionPostDto {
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

export class ModerateDiscussionPostDto {
  @ApiProperty({ minLength: 3, maxLength: 500 })
  @IsString()
  @MinLength(3)
  @MaxLength(500)
  reason!: string;
}

export class DecideDiscussionReportDto extends ModerateDiscussionPostDto {
  @ApiProperty({ enum: COMMUNITY_REPORT_DECISIONS })
  @IsIn(COMMUNITY_REPORT_DECISIONS)
  decision!: (typeof COMMUNITY_REPORT_DECISIONS)[number];

  @ApiPropertyOptional({ description: 'With `resolved`, also take the post down.' })
  @IsOptional()
  @IsBoolean()
  removePost?: boolean;
}

export class DiscussionReportResponse {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ format: 'uuid' }) discussionId!: string;
  @ApiProperty({ format: 'uuid', nullable: true }) replyId!: string | null;
  @ApiProperty() reason!: string;
  @ApiProperty({ nullable: true }) note!: string | null;
  @ApiProperty({ enum: COMMUNITY_REPORT_STATUSES }) status!: CommunityReportStatus;
  @ApiProperty() createdAt!: string;
}

export class DiscussionReportListResponse {
  @ApiProperty({ type: [DiscussionReportResponse] }) items!: DiscussionReportResponse[];
}

export class DiscussionLikeCountResponse {
  @ApiProperty() likeCount!: number;
}

export class SuppressOrganizerDto {
  @ApiProperty({
    minLength: ADMIN_REASON_MIN_LENGTH,
    maxLength: ADMIN_REASON_MAX_LENGTH,
    description: 'Why; written to `admin_audit`.',
  })
  @IsString()
  @MinLength(ADMIN_REASON_MIN_LENGTH)
  @MaxLength(ADMIN_REASON_MAX_LENGTH)
  reason!: string;
}
