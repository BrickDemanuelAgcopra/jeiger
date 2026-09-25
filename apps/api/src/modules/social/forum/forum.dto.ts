/**
 * The Talk forum's request and response shapes (P88b · `SOC-4`).
 *
 * Bodies are bounded by the **ceilings** (`COMMUNITY_TITLE_CEILING`,
 * `COMMUNITY_BODY_CEILING`) rather than by `forum.limits`: a DTO is a static
 * contract and an operator's limit is a config row read per request, so the
 * service enforces the second as a field error and this refuses only what no
 * configuration could ever permit — `qa.dto.ts`'s arrangement.
 */

import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  IsArray,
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
  COMMUNITY_TITLE_CEILING,
  FORUM_SORTS,
  MAX_PAGE_SIZE,
  type AdminForumReply,
  type AdminForumTaxonomy,
  type AdminForumThread,
  type CommunityPostStatus,
  type ForumLimits,
  type ForumReply,
  type ForumReplyPage,
  type ForumRules,
  type ForumSort,
  type ForumThread,
  type ForumThreadPage,
} from '@jeiger/contracts';

/* ------------------------------------------------------------------ params */

export class ForumThreadIdParamDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID('4')
  threadId!: string;
}

export class ForumReplyIdParamDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID('4')
  replyId!: string;
}

/* ----------------------------------------------------------------- queries */

class PageQueryDto {
  @ApiPropertyOptional({ minimum: 1, maximum: MAX_PAGE_SIZE })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(MAX_PAGE_SIZE)
  limit?: number;

  @ApiPropertyOptional({ minimum: 0, maximum: 10_000 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(10_000)
  offset?: number;
}

export class ForumBoardQueryDto extends PageQueryDto {
  @ApiPropertyOptional({ format: 'uuid', description: 'One city’s board.' })
  @IsOptional()
  @IsUUID('4')
  cityId?: string;

  @ApiPropertyOptional({
    format: 'uuid',
    description: 'A category **and its descendants**, so Restaurants includes Italian.',
  })
  @IsOptional()
  @IsUUID('4')
  categoryId?: string;

  @ApiPropertyOptional({ enum: FORUM_SORTS, description: 'Defaults to `forum.default_sort`.' })
  @IsOptional()
  @IsIn(FORUM_SORTS)
  sort?: ForumSort;
}

export class ForumRepliesQueryDto extends PageQueryDto {}

export class ForumRulesQueryDto {
  @ApiPropertyOptional({
    format: 'uuid',
    description: 'The board the composer is on; the flag and the limits are that city’s.',
  })
  @IsOptional()
  @IsUUID('4')
  cityId?: string;
}

/* ------------------------------------------------------------------ bodies */

export class CreateForumThreadDto {
  @ApiProperty({ format: 'uuid', description: 'A supported `locations` row of kind `city`.' })
  @IsUUID('4')
  cityId!: string;

  @ApiProperty({ format: 'uuid', description: 'An active `categories` row, of any kind.' })
  @IsUUID('4')
  categoryId!: string;

  @ApiProperty({ maxLength: COMMUNITY_TITLE_CEILING })
  @IsString()
  @MaxLength(COMMUNITY_TITLE_CEILING)
  title!: string;

  @ApiProperty({ maxLength: COMMUNITY_BODY_CEILING })
  @IsString()
  @MaxLength(COMMUNITY_BODY_CEILING)
  body!: string;
}

export class UpdateForumThreadDto {
  @ApiPropertyOptional({ maxLength: COMMUNITY_TITLE_CEILING })
  @IsOptional()
  @IsString()
  @MaxLength(COMMUNITY_TITLE_CEILING)
  title?: string;

  @ApiPropertyOptional({ maxLength: COMMUNITY_BODY_CEILING })
  @IsOptional()
  @IsString()
  @MaxLength(COMMUNITY_BODY_CEILING)
  body?: string;
}

export class WriteForumReplyDto {
  @ApiProperty({ maxLength: COMMUNITY_BODY_CEILING })
  @IsString()
  @MaxLength(COMMUNITY_BODY_CEILING)
  body!: string;
}

export class ReportForumPostDto {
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

/* --------------------------------------------------------------- responses */

/** Swagger-only: the wire shapes are `@jeiger/contracts`'. */
export class ForumThreadResponse implements ForumThread {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ nullable: true, type: Object }) city!: ForumThread['city'];
  @ApiProperty({ nullable: true, type: Object }) category!: ForumThread['category'];
  @ApiProperty({ nullable: true, type: Object }) author!: ForumThread['author'];
  @ApiProperty({ nullable: true, type: String }) title!: string | null;
  @ApiProperty({ nullable: true, type: String }) body!: string | null;
  @ApiProperty({ enum: COMMUNITY_POST_STATUSES }) status!: CommunityPostStatus;
  @ApiProperty() locked!: boolean;
  @ApiProperty() replyCount!: number;
  @ApiProperty() canEdit!: boolean;
  @ApiProperty() canDelete!: boolean;
  @ApiProperty() canReply!: boolean;
  @ApiProperty() canReport!: boolean;
  @ApiProperty() lastActivityAt!: string;
  @ApiProperty({ nullable: true, type: String }) editedAt!: string | null;
  @ApiProperty() createdAt!: string;
}

export class ForumThreadPageResponse implements ForumThreadPage {
  @ApiProperty({ type: [ForumThreadResponse] }) items!: ForumThread[];
  @ApiProperty() total!: number;
  @ApiProperty({ enum: FORUM_SORTS }) sort!: ForumSort;
}

export class ForumReplyResponse implements ForumReply {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ format: 'uuid' }) threadId!: string;
  @ApiProperty({ nullable: true, type: Object }) author!: ForumReply['author'];
  @ApiProperty({ nullable: true, type: String }) body!: string | null;
  @ApiProperty({ enum: COMMUNITY_POST_STATUSES }) status!: CommunityPostStatus;
  @ApiProperty() canEdit!: boolean;
  @ApiProperty() canDelete!: boolean;
  @ApiProperty() canReport!: boolean;
  @ApiProperty({ nullable: true, type: String }) editedAt!: string | null;
  @ApiProperty() createdAt!: string;
}

export class ForumReplyPageResponse implements ForumReplyPage {
  @ApiProperty({ type: [ForumReplyResponse] }) items!: ForumReply[];
  @ApiProperty() total!: number;
}

export class ForumRulesResponse implements ForumRules {
  @ApiProperty({ description: '`talk_forum` for this caller and city.' }) open!: boolean;
  @ApiProperty({ description: '`open`, and signed in.' }) canPost!: boolean;
  @ApiProperty() titleMax!: number;
  @ApiProperty() bodyMax!: number;
  @ApiProperty() replyMax!: number;
}

export class ForumReportResponse {
  @ApiProperty({ format: 'uuid', description: 'The Trust & Safety case the report joined.' })
  caseId!: string;
}

/* ----------------------------------------------------------- the console */

export class AdminForumQueryDto extends PageQueryDto {
  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID('4')
  cityId?: string;

  @ApiPropertyOptional({ format: 'uuid', description: 'Exactly this category — no descendants.' })
  @IsOptional()
  @IsUUID('4')
  categoryId?: string;

  /**
   * `?status=published&status=removed`. The `@Transform` that wraps a scalar is
   * P55's: a repeated query parameter arrives as a string when there is one.
   */
  @ApiPropertyOptional({ enum: COMMUNITY_POST_STATUSES, isArray: true })
  @IsOptional()
  @Transform(({ value }) => (Array.isArray(value) ? value : [value]))
  @IsArray()
  @IsIn(COMMUNITY_POST_STATUSES, { each: true })
  status?: CommunityPostStatus[];
}

export class AdminForumRepliesQueryDto extends PageQueryDto {}

/** A removal always carries its reason: it is what the author's appeal reads. */
export class ModerateForumPostDto {
  @ApiProperty({ minLength: 3, maxLength: 500 })
  @IsString()
  @MinLength(3)
  @MaxLength(500)
  reason!: string;
}

export class LockForumThreadDto {
  @ApiProperty({ description: 'True to lock the thread against new replies, false to reopen it.' })
  @IsBoolean()
  locked!: boolean;
}

export class AdminForumThreadResponse implements AdminForumThread {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ format: 'uuid' }) cityId!: string;
  @ApiProperty({ format: 'uuid' }) categoryId!: string;
  @ApiProperty({ format: 'uuid', nullable: true, type: String }) authorId!: string | null;
  @ApiProperty({ nullable: true, type: String }) title!: string | null;
  @ApiProperty({ nullable: true, type: String }) body!: string | null;
  @ApiProperty({ enum: COMMUNITY_POST_STATUSES }) status!: CommunityPostStatus;
  @ApiProperty() locked!: boolean;
  @ApiProperty() replyCount!: number;
  @ApiProperty({ nullable: true, type: String }) removalReason!: string | null;
  @ApiProperty() lastActivityAt!: string;
  @ApiProperty() createdAt!: string;
}

export class AdminForumThreadListResponse {
  @ApiProperty({ type: [AdminForumThreadResponse] }) items!: AdminForumThread[];
  @ApiProperty() total!: number;
}

export class AdminForumReplyResponse implements AdminForumReply {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ format: 'uuid' }) threadId!: string;
  @ApiProperty({ format: 'uuid', nullable: true, type: String }) authorId!: string | null;
  @ApiProperty({ nullable: true, type: String }) body!: string | null;
  @ApiProperty({ enum: COMMUNITY_POST_STATUSES }) status!: CommunityPostStatus;
  @ApiProperty({ nullable: true, type: String }) removalReason!: string | null;
  @ApiProperty() createdAt!: string;
}

export class AdminForumReplyListResponse {
  @ApiProperty({ type: [AdminForumReplyResponse] }) items!: AdminForumReply[];
  @ApiProperty() total!: number;
}

export class AdminForumTaxonomyResponse implements AdminForumTaxonomy {
  @ApiProperty({ type: [Object] }) categories!: AdminForumTaxonomy['categories'];
  @ApiProperty({ type: [Object] }) cities!: AdminForumTaxonomy['cities'];
}

export class AdminForumDecisionResponse {
  @ApiProperty({ description: 'False when the post was already in that state: nothing written.' })
  applied!: boolean;
}

export class AdminForumSettingsResponse {
  @ApiProperty({ type: Object }) limits!: ForumLimits;
  @ApiProperty({ enum: FORUM_SORTS }) defaultSort!: ForumSort;
  @ApiProperty({ type: [String] }) flagKeys!: string[];
  @ApiProperty({
    type: Object,
    description: 'Where each value is edited — this console explains and does not edit.',
  })
  editors!: Record<string, string>;
}
