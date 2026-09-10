/**
 * Request and response shapes for the friends, followers and blocks surfaces
 * (`SOC-1`).
 *
 * Two things are absent from every request DTO here and both are decisions:
 *
 * - **The acting account.** It is the authenticated principal, always. A
 *   payload that could name its own actor is a payload that could name somebody
 *   else's.
 * - **The configured limits.** `social.friends_max`, `social.follow_limits` and
 *   the rest are administrator rules checked in the service, where a config
 *   read is possible. The bounds here are the *schema* ceilings — what a
 *   malformed request meets first — exactly as the collections DTOs do it.
 */

import {
  FOLLOW_TARGET_TYPES,
  FRIENDSHIP_STATES,
  USER_REPORT_REASONS,
  type FollowTargetType,
  type FriendshipState,
  type UserReportReason,
} from '@jeiger/contracts';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsIn, IsInt, IsOptional, IsString, IsUUID, Length, Max, Min } from 'class-validator';

export class UserIdParamDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID('4')
  userId!: string;
}

/** Offset paging, the shape every list in this module uses. */
export class SocialPageQueryDto {
  @ApiPropertyOptional({ minimum: 1, maximum: 100, default: 25 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;

  @ApiPropertyOptional({ minimum: 0, default: 0 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  offset?: number;
}

export class FriendListQueryDto extends SocialPageQueryDto {
  @ApiPropertyOptional({ enum: FRIENDSHIP_STATES, default: 'accepted' })
  @IsOptional()
  @IsIn(FRIENDSHIP_STATES)
  state?: FriendshipState;
}

export class PendingQueryDto extends SocialPageQueryDto {
  @ApiPropertyOptional({
    enum: ['incoming', 'outgoing'],
    default: 'incoming',
    description:
      '`incoming` is what somebody asked you and you have to answer; `outgoing` is what you are waiting on.',
  })
  @IsOptional()
  @IsIn(['incoming', 'outgoing'])
  direction?: 'incoming' | 'outgoing';
}

export class FriendRequestDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID('4')
  userId!: string;
}

export class FollowDto {
  @ApiProperty({ enum: FOLLOW_TARGET_TYPES })
  @IsIn(FOLLOW_TARGET_TYPES)
  targetType!: FollowTargetType;

  @ApiProperty({ format: 'uuid' })
  @IsUUID('4')
  targetId!: string;
}

export class FollowTargetParamDto {
  @ApiProperty({ enum: FOLLOW_TARGET_TYPES })
  @IsIn(FOLLOW_TARGET_TYPES)
  targetType!: FollowTargetType;

  @ApiProperty({ format: 'uuid' })
  @IsUUID('4')
  targetId!: string;
}

export class FollowingQueryDto extends SocialPageQueryDto {
  @ApiProperty({ enum: FOLLOW_TARGET_TYPES })
  @IsIn(FOLLOW_TARGET_TYPES)
  targetType!: FollowTargetType;
}

export class BlockDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID('4')
  userId!: string;
}

export class ReportUserDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID('4')
  userId!: string;

  @ApiProperty({ enum: USER_REPORT_REASONS })
  @IsIn(USER_REPORT_REASONS)
  reason!: UserReportReason;

  /**
   * Required for the reasons `social.report_note_required_for` names — `other`
   * by default, because a reason that says nothing on its own is a queue item a
   * moderator cannot action. Checked in the service, where the config is
   * readable.
   */
  @ApiPropertyOptional({ maxLength: 1000 })
  @IsOptional()
  @IsString()
  @Length(1, 1000)
  note?: string;

  @ApiPropertyOptional({ format: 'uuid', description: 'The conversation being reported from.' })
  @IsOptional()
  @IsUUID('4')
  conversationId?: string;
}

export class NearbyQueryDto {
  @ApiPropertyOptional({
    minimum: 1,
    maximum: 500,
    description:
      'Kilometres. Clamped to `social.nearby_max_radius_km`; omitted means `social.nearby_default_radius_km`.',
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(500)
  radiusKm?: number;
}

export class ActivityQueryDto {
  @ApiPropertyOptional({ minimum: 1, maximum: 100, default: 25 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;
}

/*
 * ---------------------------------------------------------------------------
 * Responses
 * ---------------------------------------------------------------------------
 */

export class FriendResponse {
  @ApiProperty({ format: 'uuid' }) userId!: string;
  @ApiProperty({ enum: FRIENDSHIP_STATES }) state!: FriendshipState;
  @ApiProperty({ format: 'uuid' }) requestedBy!: string;
  @ApiProperty() requestedAt!: string;
  @ApiProperty({ nullable: true, type: String }) respondedAt!: string | null;
}

export class FriendListResponse {
  @ApiProperty({ type: [FriendResponse] }) items!: FriendResponse[];
  @ApiProperty() total!: number;
}

export class FriendStateResponse {
  @ApiProperty({ enum: FRIENDSHIP_STATES }) state!: FriendshipState;
}

export class FollowResponse {
  @ApiProperty({ enum: FOLLOW_TARGET_TYPES }) targetType!: FollowTargetType;
  @ApiProperty({ format: 'uuid' }) targetId!: string;
  @ApiProperty() followedAt!: string;
}

export class FollowListResponse {
  @ApiProperty({ type: [FollowResponse] }) items!: FollowResponse[];
  @ApiProperty() total!: number;
}

export class FollowerResponse {
  @ApiProperty({ format: 'uuid' }) userId!: string;
  @ApiProperty() followedAt!: string;
}

export class FollowerListResponse {
  @ApiProperty({ type: [FollowerResponse] }) items!: FollowerResponse[];
  @ApiProperty({ description: 'Every follower, including any this viewer cannot see.' })
  total!: number;
}

export class BlockResponse {
  @ApiProperty({ format: 'uuid' }) blockedUserId!: string;
  @ApiProperty() blockedAt!: string;
}

export class BlockListResponse {
  @ApiProperty({ type: [BlockResponse] }) items!: BlockResponse[];
}

export class UserReportResponse {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ enum: USER_REPORT_REASONS }) reason!: UserReportReason;
  @ApiProperty() state!: string;
  @ApiProperty() createdAt!: string;
}

export class NearbyPersonResponse {
  @ApiProperty({ format: 'uuid' }) userId!: string;
  @ApiProperty({ description: 'Kilometres between the two home locations.' })
  distanceKm!: number;
}

export class NearbyListResponse {
  @ApiProperty({ type: [NearbyPersonResponse] }) items!: NearbyPersonResponse[];
}

export class FriendActivityResponse {
  @ApiProperty({ format: 'uuid' }) userId!: string;
  @ApiProperty() kind!: string;
  @ApiProperty() subjectType!: string;
  @ApiProperty({ format: 'uuid' }) subjectId!: string;
  @ApiProperty() title!: string;
  @ApiProperty() occurredAt!: string;
}

export class FriendActivityListResponse {
  @ApiProperty({ type: [FriendActivityResponse] }) items!: FriendActivityResponse[];
  @ApiProperty({
    description:
      'Which modules can contribute activity. Empty means the feed is empty by construction rather than because these friends have been quiet.',
    type: [String],
  })
  sources!: string[];
}
