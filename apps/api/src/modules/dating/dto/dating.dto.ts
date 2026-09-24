/**
 * Request and response shapes for `/me/dating/*` (`DATE-2`).
 *
 * `class-validator` at the boundary for what the pipe can check, the contracts
 * schema inside the service for what it cannot (a record keyed by field key);
 * response classes so `@nestjs/swagger` has something to generate from.
 */

import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  MinLength,
  ValidateNested,
  Max,
  MaxLength,
  Min,
  ValidateIf,
} from 'class-validator';
import {
  DATING_BACKTRACK_REFUSALS,
  DATING_CANDIDATE_PAGE_REASONS,
  DATING_FILTER_TIERS,
  DENY_REASONS,
  LIKE_QUOTA_COUNTER_KEY,
  MATCH_CHAT_LOCK_REASONS,
  MATCH_FIRST_MOVERS,
  MATCH_ORIGINS,
  MATCH_RULE_INPUT_FIELD_KEYS,
  MATCH_STATUSES,
  MAX_PAGE_SIZE,
  SWIPE_ACTIONS,
  type DatingAdvancedFilters,
  type DatingFilterTier,
  type DatingWeights,
  type DenyReason,
  type MatchChatLockReason,
  type MatchFirstMover,
  type InstantMatchRules,
  type MatchFirstMoveRules,
  type MatchOrigin,
  type MatchStatus,
  type SwipeAction,
} from '@jeiger/contracts';

export class DatingBasicFiltersDto {
  @ApiProperty({ type: Number, nullable: true, minimum: 0, maximum: 120 })
  @ValidateIf((_, value) => value !== null)
  @IsInt()
  @Min(0)
  @Max(120)
  ageMin!: number | null;

  @ApiProperty({ type: Number, nullable: true, minimum: 0, maximum: 120 })
  @ValidateIf((_, value) => value !== null)
  @IsInt()
  @Min(0)
  @Max(120)
  ageMax!: number | null;

  @ApiProperty({
    type: Number,
    nullable: true,
    minimum: 1,
    description: 'Kilometres. `null` means the region’s default radius.',
  })
  @ValidateIf((_, value) => value !== null)
  @IsInt()
  @Min(1)
  @Max(20_000)
  distanceKm!: number | null;

  @ApiProperty()
  @IsBoolean()
  verifiedOnly!: boolean;

  @ApiProperty({ type: [String], description: 'Option keys of the `languages` field.' })
  @IsArray()
  @ArrayMaxSize(50)
  @IsString({ each: true })
  @MaxLength(80, { each: true })
  languages!: string[];

  @ApiProperty({ description: 'At least one interest in common with you.' })
  @IsBoolean()
  similarInterests!: boolean;

  @ApiProperty({ description: 'Show people outside your filters when you run out.' })
  @IsBoolean()
  showOthersWhenExhausted!: boolean;
}

export class DatingAdvancedFiltersDto {
  @ApiProperty({
    type: 'object',
    additionalProperties: true,
    description:
      'Keyed by profile-field key: option keys for a select field, `{min?, max?}` for a number field. ' +
      'Only fields the catalogue marks premium, plus `ethnicity` where it is available.',
  })
  @IsObject()
  filters!: DatingAdvancedFilters;
}

export class DatingCandidatesQueryDto {
  @ApiPropertyOptional({ description: 'From the previous page.' })
  @IsOptional()
  @IsString()
  @MaxLength(1_000)
  cursor?: string;

  @ApiPropertyOptional({ minimum: 1, maximum: MAX_PAGE_SIZE, default: 20 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(MAX_PAGE_SIZE)
  limit?: number;
}

/* -------------------------------------------------------------- responses */

export class DatingBasicFiltersResponse {
  @ApiProperty({ type: Number, nullable: true }) ageMin!: number | null;
  @ApiProperty({ type: Number, nullable: true }) ageMax!: number | null;
  @ApiProperty({ type: Number, nullable: true }) distanceKm!: number | null;
  @ApiProperty() verifiedOnly!: boolean;
  @ApiProperty({ type: [String] }) languages!: string[];
  @ApiProperty() similarInterests!: boolean;
  @ApiProperty() showOthersWhenExhausted!: boolean;
}

export class DatingFilterOptionResponse {
  @ApiProperty() key!: string;
  @ApiProperty() label!: string;
}

export class DatingFilterFieldResponse {
  @ApiProperty() key!: string;
  @ApiProperty() label!: string;
  @ApiProperty({ enum: ['single_select', 'multi_select', 'number'] })
  type!: 'single_select' | 'multi_select' | 'number';
  @ApiProperty({ enum: DATING_FILTER_TIERS }) tier!: DatingFilterTier;
  @ApiProperty({ type: String, nullable: true }) unit!: string | null;
  @ApiProperty({ type: () => [DatingFilterOptionResponse], nullable: true })
  options!: DatingFilterOptionResponse[] | null;
}

export class DatingFilterAccessResponse {
  @ApiProperty() allowed!: boolean;
  @ApiPropertyOptional({ enum: ['flag', 'geo', 'mode', 'plan', 'role', 'quota'] })
  reason?: string;
  @ApiPropertyOptional() upgradePath?: string;
}

export class DatingFiltersAccessResponse {
  @ApiProperty({ type: () => DatingFilterAccessResponse }) advanced!: DatingFilterAccessResponse;
  @ApiProperty({ type: () => DatingFilterAccessResponse }) ethnicity!: DatingFilterAccessResponse;
}

export class DatingFiltersViewResponse {
  @ApiProperty({ type: () => DatingBasicFiltersResponse }) basic!: DatingBasicFiltersResponse;
  @ApiProperty({ type: 'object', additionalProperties: true }) advanced!: DatingAdvancedFilters;
  @ApiProperty({
    type: [String],
    description: 'Your `who_i_want_to_date` answer — edited on your profile, applied here.',
  })
  seeking!: string[];
  @ApiProperty({ type: () => [DatingFilterFieldResponse] }) fields!: DatingFilterFieldResponse[];
  @ApiProperty({ type: () => DatingFiltersAccessResponse }) access!: DatingFiltersAccessResponse;
}

export class DatingCandidateResponse {
  @ApiProperty({ format: 'uuid' }) userId!: string;
  @ApiProperty({ type: Number, nullable: true }) distanceKm!: number | null;
  @ApiProperty({ description: 'Outside your filters; shown because you ran out.' })
  relaxed!: boolean;
}

export class DatingCandidatePageResponse {
  @ApiProperty({ type: () => [DatingCandidateResponse] }) items!: DatingCandidateResponse[];
  @ApiProperty({ type: String, nullable: true }) nextCursor!: string | null;
  @ApiProperty({ enum: DATING_CANDIDATE_PAGE_REASONS, nullable: true })
  reason!: (typeof DATING_CANDIDATE_PAGE_REASONS)[number] | null;
}

/* ------------------------------------------------------------ swipes (P66) */

export class DatingSwipeDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  targetId!: string;

  @ApiProperty({ enum: SWIPE_ACTIONS })
  @IsIn([...SWIPE_ACTIONS])
  action!: SwipeAction;
}

export class DatingLikeQuotaResponse {
  @ApiProperty({ description: 'You hold `dating.likes.unlimited`; nothing is counted.' })
  unlimited!: boolean;
  @ApiProperty({ type: Number, nullable: true }) limit!: number | null;
  @ApiProperty({ type: Number, nullable: true }) remaining!: number | null;
  @ApiProperty({ type: String, nullable: true, format: 'date-time' }) resetsAt!: string | null;
}

export class DatingSwipeResponse {
  @ApiProperty({ format: 'uuid' }) targetId!: string;
  @ApiProperty({ enum: SWIPE_ACTIONS }) action!: SwipeAction;
  @ApiProperty({ format: 'date-time' }) swipedAt!: string;
  @ApiProperty({ description: 'The other person holds a live like on you.' }) mutual!: boolean;
  @ApiProperty({ description: '`false` when the same swipe was already there; nothing was spent.' })
  recorded!: boolean;
  @ApiProperty({ type: () => DatingLikeQuotaResponse }) likes!: DatingLikeQuotaResponse;
}

export class DatingBacktrackResponse {
  @ApiProperty({ format: 'uuid' }) targetId!: string;
  @ApiProperty({ format: 'date-time' }) undoneAt!: string;
}

export class DatingUndoablePassResponse {
  @ApiProperty({ format: 'uuid' }) targetId!: string;
  @ApiProperty({ format: 'date-time' }) swipedAt!: string;
}

export class DatingBacktrackStatusResponse {
  @ApiProperty({ description: '`can("dating.backtrack")`, without spending anything.' })
  allowed!: boolean;
  @ApiPropertyOptional({ enum: DENY_REASONS }) reason?: DenyReason;
  @ApiProperty({ type: () => DatingUndoablePassResponse, nullable: true })
  undoable!: DatingUndoablePassResponse | null;
}

export class DatingSwipeStatusResponse {
  @ApiProperty({ type: () => DatingLikeQuotaResponse }) likes!: DatingLikeQuotaResponse;
  @ApiProperty({ type: () => DatingBacktrackStatusResponse })
  backtrack!: DatingBacktrackStatusResponse;
}

/** Named so the OpenAPI digest carries the closed list. */
export const DATING_BACKTRACK_REFUSAL_REASONS = DATING_BACKTRACK_REFUSALS;

/* ------------------------------------------------- admin feed rules (P66) */

export class AdminDatingConfigRowResponse {
  @ApiProperty({ example: 'global' }) scope!: string;
  @ApiProperty({ description: 'The stored value.' }) value!: unknown;
  @ApiProperty({ format: 'date-time' }) updatedAt!: string;
}

export class AdminDatingLikeQuotaRulesResponse {
  @ApiProperty({ enum: ['dating.daily_like_quota'] }) key!: 'dating.daily_like_quota';
  @ApiProperty({
    description: 'False until a row exists at any scope; likes are refused until then.',
  })
  configured!: boolean;
  @ApiProperty({ type: () => [AdminDatingConfigRowResponse] })
  rows!: AdminDatingConfigRowResponse[];
  @ApiProperty({ enum: [LIKE_QUOTA_COUNTER_KEY] }) counterKey!: typeof LIKE_QUOTA_COUNTER_KEY;
  @ApiProperty({ enum: ['/admin/config'] }) editor!: '/admin/config';
}

export class AdminDatingResetRulesResponse {
  @ApiProperty() timeZone!: string;
  @ApiProperty() resetCron!: string;
  @ApiProperty() reconcileCron!: string;
  @ApiProperty({ enum: ['/admin/config'] }) editor!: '/admin/config';
}

export class AdminDatingGrantsResponse {
  @ApiProperty({ enum: ['dating.likes.unlimited'] }) unlimitedLikes!: 'dating.likes.unlimited';
  @ApiProperty({ enum: ['dating.backtrack'] }) backtrack!: 'dating.backtrack';
  @ApiProperty({ enum: ['/admin/plans'] }) editor!: '/admin/plans';
}

export class AdminDatingEngineRulesResponse {
  @ApiProperty({ type: 'object', additionalProperties: { type: 'number' } })
  weights!: DatingWeights;
  @ApiProperty() poolSize!: number;
  @ApiProperty() cacheSeconds!: number;
  @ApiProperty() hiddenWhenModeOff!: boolean;
  @ApiProperty({ enum: ['/admin/config'] }) editor!: '/admin/config';
}

export class AdminDatingFeedRulesResponse {
  @ApiProperty({ type: () => AdminDatingLikeQuotaRulesResponse })
  likeQuota!: AdminDatingLikeQuotaRulesResponse;
  @ApiProperty({ type: () => AdminDatingResetRulesResponse }) reset!: AdminDatingResetRulesResponse;
  @ApiProperty({ type: () => AdminDatingGrantsResponse }) grants!: AdminDatingGrantsResponse;
  @ApiProperty({ type: () => AdminDatingEngineRulesResponse })
  engine!: AdminDatingEngineRulesResponse;
}

/* ---------------------------------------------------------- matches (P67) */

export class DatingMatchesQueryDto {
  @ApiPropertyOptional({ enum: MATCH_STATUSES })
  @IsOptional()
  @IsIn([...MATCH_STATUSES])
  status?: MatchStatus;

  @ApiPropertyOptional({ description: '`nextCursor` from the previous page.' })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  cursor?: string;

  @ApiPropertyOptional({ minimum: 1, maximum: MAX_PAGE_SIZE, default: 20 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(MAX_PAGE_SIZE)
  limit?: number;
}

export class DatingMatchIdParams {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  matchId!: string;
}

export class DatingUnmatchReportDto {
  @ApiProperty({ description: 'A `report_reasons` catalogue key.', maxLength: 120 })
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

export class DatingUnmatchDto {
  @ApiPropertyOptional({ type: () => DatingUnmatchReportDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => DatingUnmatchReportDto)
  report?: DatingUnmatchReportDto;
}

export class DatingMatchFirstMoveResponse {
  @ApiProperty({ enum: MATCH_FIRST_MOVERS }) mover!: MatchFirstMover;
  @ApiProperty({
    description: 'The Opening-Move bypass: either may write although `mover` names somebody.',
  })
  bypass!: boolean;
  @ApiProperty({ type: String, nullable: true, format: 'date-time' }) madeAt!: string | null;
}

export class DatingMatchExtendResponse {
  @ApiProperty() count!: number;
  @ApiProperty({
    type: Number,
    nullable: true,
    description: '`match.extend_limit`; `null` while unset.',
  })
  limit!: number | null;
  @ApiProperty({ description: '`match.extend_hours`.' }) hours!: number;
  @ApiProperty() allowed!: boolean;
  @ApiPropertyOptional() reason?: string;
}

export class DatingMatchRematchResponse {
  @ApiProperty() count!: number;
  @ApiProperty() allowed!: boolean;
  @ApiPropertyOptional() reason?: string;
}

export class DatingMatchChatResponse {
  @ApiProperty({ description: 'Whether you may write into the chat right now.' })
  writable!: boolean;
  @ApiProperty({ enum: MATCH_CHAT_LOCK_REASONS, nullable: true }) lock!: MatchChatLockReason | null;
}

export class DatingMatchResponse {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ format: 'uuid' }) otherUserId!: string;
  @ApiProperty({ enum: MATCH_STATUSES }) status!: MatchStatus;
  @ApiProperty({ type: String, nullable: true, format: 'uuid' }) conversationId!: string | null;
  @ApiProperty({ type: () => DatingMatchFirstMoveResponse })
  firstMove!: DatingMatchFirstMoveResponse;
  @ApiProperty({ format: 'date-time' }) expiresAt!: string;
  @ApiProperty({ type: String, nullable: true, format: 'date-time' }) pausedAt!: string | null;
  @ApiProperty({ type: () => DatingMatchExtendResponse }) extend!: DatingMatchExtendResponse;
  @ApiProperty({ type: () => DatingMatchRematchResponse }) rematch!: DatingMatchRematchResponse;
  @ApiProperty({ type: () => DatingMatchChatResponse }) chat!: DatingMatchChatResponse;
  @ApiProperty({ enum: MATCH_ORIGINS, description: 'P87c: how this match was made.' })
  origin!: MatchOrigin;
  @ApiProperty({
    type: String,
    nullable: true,
    format: 'uuid',
    description: 'The event two people scanned at, for an `event_qr` match.',
  })
  originEventId!: string | null;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
}

export class DatingMatchPageResponse {
  @ApiProperty({ type: () => [DatingMatchResponse] }) items!: DatingMatchResponse[];
  @ApiProperty({ type: String, nullable: true }) nextCursor!: string | null;
}

/** P70 · `VER-1`: "ask match to verify". */
export class DatingVerificationRequestResponse {
  @ApiProperty({
    enum: ['sent', 'already_sent'],
    description: '`already_sent`: you asked on this match before; nothing is sent twice.',
  })
  status!: 'sent' | 'already_sent';
}

export class DatingUnmatchResponse {
  @ApiProperty({ format: 'uuid' }) matchId!: string;
  @ApiProperty({ format: 'date-time' }) unmatchedAt!: string;
  @ApiProperty({ description: 'Whether the report was filed; the unmatch stands either way.' })
  reported!: boolean;
}

/* ------------------------------------------------- admin match rules (P67) */

export class AdminDatingConfiguredKeyResponse {
  @ApiProperty() key!: string;
  @ApiProperty({ description: 'False until a row exists at any scope.' }) configured!: boolean;
  @ApiProperty({ type: () => [AdminDatingConfigRowResponse] })
  rows!: AdminDatingConfigRowResponse[];
}

export class AdminDatingMatchTimersResponse {
  @ApiProperty() defaultExpiryHours!: number;
  @ApiProperty() extendHours!: number;
  @ApiProperty({ type: () => AdminDatingConfiguredKeyResponse })
  extendLimit!: AdminDatingConfiguredKeyResponse;
  @ApiProperty({ type: () => AdminDatingConfiguredKeyResponse })
  expiringNoticeHours!: AdminDatingConfiguredKeyResponse;
  @ApiProperty() pausedWhenModeOff!: boolean;
  @ApiProperty() chatsWritableWhenModeOff!: boolean;
  @ApiProperty({ enum: ['/admin/config'] }) editor!: '/admin/config';
}

export class AdminDatingFirstMoveRulesResponse {
  @ApiProperty({ enum: ['match.first_move_rules'] }) key!: 'match.first_move_rules';
  @ApiProperty({ type: 'object', additionalProperties: true }) rules!: MatchFirstMoveRules;
  @ApiProperty({ enum: MATCH_RULE_INPUT_FIELD_KEYS, isArray: true }) inputs!: string[];
  @ApiProperty({ enum: ['opening_moves'] }) openingMovesFlag!: 'opening_moves';
  @ApiProperty({ enum: ['/admin/config'] }) editor!: '/admin/config';
  @ApiProperty({ enum: ['/admin/flags'] }) flagEditor!: '/admin/flags';
}

export class AdminDatingMatchGrantsResponse {
  @ApiProperty({ enum: ['dating.extend'] }) extend!: 'dating.extend';
  @ApiProperty({ enum: ['dating.rematch'] }) rematch!: 'dating.rematch';
  @ApiProperty({ enum: ['/admin/plans'] }) editor!: '/admin/plans';
}

/** P87c · `EVT-10`: Instant Match, explained on Dating ▸ Matching Rules. */
export class AdminDatingInstantMatchResponse {
  @ApiProperty({ enum: ['dating.instant_match_rules'] }) key!: 'dating.instant_match_rules';
  @ApiProperty({ type: 'object', additionalProperties: true }) rules!: InstantMatchRules;
  @ApiProperty({ type: () => [AdminDatingConfigRowResponse] })
  rows!: AdminDatingConfigRowResponse[];
  @ApiProperty({ enum: ['instant_match'] }) flagKey!: 'instant_match';
  @ApiProperty({
    type: String,
    nullable: true,
    description: 'Always null: §29 sells no tier of Instant Match, so it has no feature key.',
  })
  featureKey!: null;
  @ApiProperty({ enum: ['/admin/config'] }) editor!: '/admin/config';
  @ApiProperty({ enum: ['/admin/flags'] }) flagEditor!: '/admin/flags';
}

export class AdminDatingMatchRulesResponse {
  @ApiProperty({ type: () => AdminDatingMatchTimersResponse })
  timers!: AdminDatingMatchTimersResponse;
  @ApiProperty({ type: () => AdminDatingFirstMoveRulesResponse })
  firstMove!: AdminDatingFirstMoveRulesResponse;
  @ApiProperty({ type: () => AdminDatingMatchGrantsResponse })
  grants!: AdminDatingMatchGrantsResponse;
  @ApiProperty({ type: () => AdminDatingInstantMatchResponse })
  instantMatch!: AdminDatingInstantMatchResponse;
}
