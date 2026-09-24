/**
 * `PROF-6`'s wire shapes (P87d).
 *
 * The split every DTO file in this repository has: `class-validator` so the
 * global `ValidationPipe`'s `forbidNonWhitelisted` refuses a key nobody
 * declared, and `@nestjs/swagger` classes so the contract digest describes the
 * responses. The rules a schema states better than a decorator stay in
 * `@jeiger/contracts`.
 */

import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsString, IsUUID, Matches } from 'class-validator';

/** Exactly what `mintRecommendationToken` produces — 32 bytes of base64url. */
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/u;

export class RecommendationSubjectParamDto {
  @IsUUID('4')
  userId!: string;
}

export class RecommendationIdParamDto {
  @IsUUID('4')
  id!: string;
}

/** The link's own token, as a query parameter. `t` is in `SENSITIVE_KEYS`. */
export class RecommendationTokenQueryDto {
  @IsString()
  @Matches(TOKEN_PATTERN)
  t!: string;
}

/**
 * The token again, in a body, for the act that spends it.
 *
 * A body rather than a query string on the answer: it is the same rule the
 * invitation answer follows (P53), and it keeps the spent-able half out of a
 * referrer header and out of an access log that a read's query string reaches.
 */
export class AcceptRecommendationDto {
  @IsString()
  @Matches(TOKEN_PATTERN)
  t!: string;
}

export class ProfileRecommendationResponse {
  @ApiProperty() id!: string;
  @ApiProperty() subjectUserId!: string;
  @ApiProperty({ nullable: true, type: String }) subjectDisplayName!: string | null;
  @ApiProperty() createdAt!: string;
  @ApiProperty() expiresAt!: string;
  @ApiProperty({ nullable: true, type: String }) openedAt!: string | null;
  @ApiProperty({ nullable: true, type: String }) acceptedAt!: string | null;
  @ApiProperty({ nullable: true, type: String }) revokedAt!: string | null;
}

export class ProfileRecommendationCreatedResponse {
  @ApiProperty({ type: ProfileRecommendationResponse })
  recommendation!: ProfileRecommendationResponse;

  @ApiProperty({
    description:
      'The link to share. It universal-links into the app and falls back to a web page that ' +
      'offers it. Shown once — only its SHA-256 is stored.',
  })
  url!: string;

  @ApiProperty({ description: 'The same destination as `jeiger://r?t=…`.' })
  appUrl!: string;
}

export class ProfileRecommendationViewResponse {
  @ApiProperty({ nullable: true, type: String }) recommendedBy!: string | null;
  @ApiProperty({ nullable: true, type: String }) subjectDisplayName!: string | null;
  @ApiProperty() expiresAt!: string;
  @ApiProperty({ description: 'True once you have accepted it; accepting again is a repeat.' })
  acceptedByYou!: boolean;
}

export class ProfileRecommendationAcceptedResponse {
  @ApiProperty({ description: 'Whose profile it is — disclosed only by accepting.' })
  userId!: string;

  @ApiProperty({ description: 'False when you had already accepted this link.' })
  accepted!: boolean;
}

export class ReferralInsightsResponse {
  @ApiProperty() windowDays!: number;
  @ApiProperty() recommended!: number;
  @ApiProperty() opened!: number;
  @ApiProperty() accepted!: number;
  @ApiProperty() revoked!: number;
  @ApiPropertyOptional({
    nullable: true,
    type: Number,
    description: 'null when nothing was recommended — never zero for "nobody has tried".',
  })
  acceptanceRate!: number | null;
}

export class RecommendationRulesResponse {
  @ApiProperty() expiryHours!: number;
  @ApiProperty() maxLive!: number;
}

export class AdminRecommendationRulesResponse {
  @ApiProperty({ description: 'The `profile_recommendations` flag, resolved with no context.' })
  enabled!: boolean;

  @ApiProperty({ type: RecommendationRulesResponse })
  rules!: RecommendationRulesResponse;

  @ApiProperty({ type: ReferralInsightsResponse })
  insights!: ReferralInsightsResponse;
}
