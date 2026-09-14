/**
 * The wire shapes of P46's invitation routes. The contracts are
 * `Invitation*Schema` in `@jeiger/contracts`; these are their class-validator
 * and Swagger mirrors. The controllers also run the zod schema, because a
 * discriminated union — "a percentage only with `counter`" — is not something
 * a flat DTO can say.
 */

import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsIn,
  IsInt,
  IsISO8601,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  Min,
} from 'class-validator';
import {
  COST_SHARE_EVENT_TYPES,
  COST_SHARE_SCHEMES,
  EVENT_PARTICIPANT_STATUSES,
  EVENT_STATES,
  INVITATION_ACTIONS,
  type InvitationAction,
} from '@jeiger/contracts';

import { ApportionmentRowResponse, CostEstimateResponse } from './cost-share.dto.js';

const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/u;

/* -------------------------------------------------------------- parameters */

export class InvitationParamDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID('4')
  eventId!: string;
}

/**
 * `?t=` — the prompt's, and PDD §8.4's, link shape. It is a query string, so
 * `t` is in the logging and tracing redaction lists (`logging/redaction.ts`).
 */
export class InvitationTokenQueryDto {
  @ApiProperty({ description: 'The single-use token from the invitation link.' })
  @IsString()
  @Matches(TOKEN_PATTERN)
  t!: string;
}

/* ------------------------------------------------------------------- bodies */

export class InvitationAnswerDto {
  @ApiProperty({ enum: INVITATION_ACTIONS })
  @IsIn(INVITATION_ACTIONS)
  action!: InvitationAction;

  @ApiPropertyOptional({ minimum: 0, maximum: 100, description: '`counter` only.' })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(100)
  pct?: number;

  @ApiPropertyOptional({ format: 'date-time', description: '`counter` only.' })
  @IsOptional()
  @IsISO8601({ strict: true })
  startsAt?: string;

  @ApiPropertyOptional({ format: 'uuid', description: '`counter` only.' })
  @IsOptional()
  @IsUUID('4')
  venueId?: string;
}

export class InvitationLinkAnswerDto extends InvitationAnswerDto {
  @ApiProperty({ format: 'uuid', description: 'The participant the link was issued to.' })
  @IsUUID('4')
  participantId!: string;

  @ApiProperty({ description: 'The token from the link. In the body, not the query string.' })
  @IsString()
  @Matches(TOKEN_PATTERN)
  token!: string;
}

/* ---------------------------------------------------------------- responses */

export class InvitationProductResponse {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() name!: string;
  @ApiProperty({ nullable: true, type: Number }) priceMinor!: number | null;
  @ApiProperty({ nullable: true, type: String }) currency!: string | null;
  @ApiProperty({ nullable: true, type: String, description: 'A public CDN URL.' })
  imageUrl!: string | null;
}

export class InvitationVenueResponse {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() name!: string;
}

export class InvitationCounterFieldsResponse {
  @ApiProperty({
    nullable: true,
    type: [Number],
    description: 'Null when no share may be proposed.',
  })
  pctSteps!: number[] | null;

  @ApiProperty() startsAt!: boolean;
  @ApiProperty() venueId!: boolean;
}

export class InvitationFormResponse {
  @ApiProperty({ enum: INVITATION_ACTIONS, isArray: true }) actions!: InvitationAction[];
  @ApiProperty({ type: InvitationCounterFieldsResponse }) counter!: InvitationCounterFieldsResponse;
}

export class InvitationViewResponse {
  @ApiProperty({ format: 'uuid' }) eventId!: string;
  @ApiProperty({ enum: COST_SHARE_EVENT_TYPES }) eventType!: string;
  @ApiProperty({ enum: EVENT_STATES }) state!: string;
  @ApiProperty({ format: 'uuid' }) participantId!: string;
  @ApiProperty({ enum: EVENT_PARTICIPANT_STATUSES }) participantStatus!: string;
  @ApiProperty({ nullable: true, type: String }) title!: string | null;
  @ApiProperty({ nullable: true, type: String }) description!: string | null;
  @ApiProperty({ nullable: true, type: String, format: 'date-time' }) startsAt!: string | null;
  @ApiProperty({ nullable: true, type: Number }) durationMin!: number | null;
  @ApiProperty({ nullable: true, type: String }) timezone!: string | null;
  @ApiProperty() organizerName!: string;
  @ApiProperty({ nullable: true, type: InvitationVenueResponse })
  venue!: InvitationVenueResponse | null;

  @ApiProperty({ type: [InvitationProductResponse] }) products!: InvitationProductResponse[];
  @ApiProperty({ nullable: true, enum: COST_SHARE_SCHEMES }) scheme!: string | null;
  @ApiProperty({ type: CostEstimateResponse }) estimate!: CostEstimateResponse;
  @ApiProperty({ type: [ApportionmentRowResponse] }) rows!: ApportionmentRowResponse[];
  @ApiProperty({ nullable: true, type: String, format: 'date-time' }) expiresAt!: string | null;
  @ApiProperty({ type: InvitationFormResponse }) form!: InvitationFormResponse;
}

export class InvitationAnswerResultResponse {
  @ApiProperty({ format: 'uuid' }) eventId!: string;
  @ApiProperty({ format: 'uuid' }) participantId!: string;
  @ApiProperty({ enum: EVENT_PARTICIPANT_STATUSES }) participantStatus!: string;
  @ApiProperty({ enum: EVENT_STATES }) state!: string;
  @ApiProperty({ nullable: true, type: String, format: 'uuid' }) roundId!: string | null;
}
