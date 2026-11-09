/**
 * The wire shapes of P45's cost-share routes. The contracts are
 * `CostShare*Schema` in `@jeiger/contracts`; these are their class-validator
 * and Swagger mirrors, as every controller in `apps/api` has.
 *
 * **Nothing here decides a share.** A percentage outside the steps, a sum that
 * is not 100 or a percentage under a scheme that takes none reaches the engine
 * and comes back as a structured field error; the decorators only stop what is
 * not a percentage at all.
 */

import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Matches,
  Max,
  Min,
  ValidateNested,
} from 'class-validator';
import {
  COST_SHARE_ERROR_CODES,
  COST_SHARE_EVENT_TYPES,
  COST_SHARE_SCHEMES,
  ESTIMATE_EXCLUSIONS,
  ESTIMATE_LINE_KINDS,
  EVENT_PARTICIPANT_STATUSES,
  EVENT_STATES,
  FEATURE_KEYS,
  ORGANIZER_PARTY,
  PLANNED_HEADCOUNT_MIN,
  type CostShareEventType,
  type CostShareScheme,
  type EventParticipantStatus,
  type EventState,
  type FeatureKey,
} from '@jeiger/contracts';

/** `organizer`, or a participant id. */
const PARTY_PATTERN =
  /^(organizer|[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})$/iu;
const PARTY_DESCRIPTION = `\`${ORGANIZER_PARTY}\`, or an \`event_participants\` id.`;
/** One organizer plus `event.max_participants`' ceiling, with room to report a mistake. */
const SHARES_MAX = 101;

/* -------------------------------------------------------------- parameters */

export class CostShareEventParamDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID('4')
  eventId!: string;
}

export class CostShareSchemeParamDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID('4')
  schemeId!: string;
}

/* ------------------------------------------------------------------- bodies */

export class CostShareInputDto {
  @ApiProperty({ description: PARTY_DESCRIPTION })
  @IsString()
  @Matches(PARTY_PATTERN)
  party!: string;

  @ApiProperty({ minimum: 0, maximum: 100, description: 'A whole percentage.' })
  @IsInt()
  @Min(0)
  @Max(100)
  pct!: number;
}

export class CostShareWriteDto {
  @ApiProperty({
    enum: COST_SHARE_EVENT_TYPES,
    description: 'The event’s kind, restated so the route can gate on `event.create.<type>`.',
  })
  @IsIn(COST_SHARE_EVENT_TYPES)
  eventType!: CostShareEventType;

  @ApiProperty({ enum: COST_SHARE_SCHEMES })
  @IsIn(COST_SHARE_SCHEMES)
  scheme!: CostShareScheme;

  @ApiPropertyOptional({
    type: [CostShareInputDto],
    description: 'CUSTOM only. Refused under every other scheme.',
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(SHARES_MAX)
  @ValidateNested({ each: true })
  @Type(() => CostShareInputDto)
  shares?: CostShareInputDto[];

  @ApiPropertyOptional({
    type: Number,
    nullable: true,
    minimum: 0,
    description: 'Minor units. `null` clears it. Refused under RPS_CHALLENGE.',
  })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(Number.MAX_SAFE_INTEGER / 100)
  estimatedCostOverrideMinor?: number | null;

  @ApiPropertyOptional({
    type: Number,
    nullable: true,
    minimum: PLANNED_HEADCOUNT_MIN,
    description:
      'TASK-143. People expected, the organizer included, for the per-person estimate ' +
      'before anybody is invited; at most `event.max_participants`. Never billed. ' +
      '`null` clears it; absent keeps what was saved.',
  })
  @IsOptional()
  @IsInt()
  @Min(PLANNED_HEADCOUNT_MIN)
  @Max(10_000)
  plannedHeadcount?: number | null;

  @ApiPropertyOptional({
    type: Number,
    nullable: true,
    minimum: 0,
    description:
      'TASK-230. Minor units the organizer expects to spend beyond the venue and the Theme ' +
      'products, added to the computed total. `null` clears it; absent keeps what was saved. ' +
      'Refused under RPS_CHALLENGE.',
  })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(Number.MAX_SAFE_INTEGER / 100)
  otherCostMinor?: number | null;
}

export class CostShareSendDto {
  @ApiProperty({ enum: COST_SHARE_EVENT_TYPES })
  @IsIn(COST_SHARE_EVENT_TYPES)
  eventType!: CostShareEventType;
}

export class CostShareSchemePatchDto {
  @ApiPropertyOptional({ maxLength: 80 })
  @IsOptional()
  @IsString()
  @Length(1, 80)
  label?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  enabled?: boolean;

  @ApiPropertyOptional({
    type: [String],
    description: 'ISO-3166-1 alpha-2 codes. Empty means everywhere.',
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(250)
  @Matches(/^[A-Z]{2}$/u, { each: true })
  enabledRegions?: string[];

  @ApiPropertyOptional({ minimum: 0, maximum: 100 })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(100)
  position?: number;

  @ApiPropertyOptional({
    enum: FEATURE_KEYS,
    nullable: true,
    description: 'The capability the scheme needs, asked through can(). Never a plan.',
  })
  @IsOptional()
  @IsIn(FEATURE_KEYS)
  featureKey?: FeatureKey | null;
}

/* ---------------------------------------------------------------- responses */

export class CostShareFieldErrorResponse {
  @ApiProperty({ example: 'shares[1].pct' }) field!: string;
  @ApiProperty({ enum: COST_SHARE_ERROR_CODES }) code!: string;
  @ApiProperty() message!: string;
  @ApiPropertyOptional({ description: PARTY_DESCRIPTION }) party?: string;
}

export class EstimateLineResponse {
  @ApiProperty({ enum: ESTIMATE_LINE_KINDS }) kind!: string;
  @ApiProperty({ format: 'uuid' }) refId!: string;
  @ApiProperty() quantity!: number;
  @ApiProperty({ nullable: true, type: Number }) unitMinor!: number | null;
  @ApiProperty({ nullable: true, type: Number }) subtotalMinor!: number | null;
  @ApiProperty({ nullable: true, type: String }) currency!: string | null;
  @ApiProperty({ enum: ESTIMATE_EXCLUSIONS, nullable: true, type: String })
  excluded!: string | null;
}

export class CostEstimateResponse {
  @ApiProperty() currency!: string;
  @ApiProperty() computedMinor!: number;
  @ApiProperty({ description: 'False when a line could not be priced in the event’s currency.' })
  complete!: boolean;
  @ApiProperty({ nullable: true, type: Number }) overrideMinor!: number | null;
  @ApiProperty({ nullable: true, type: Number, description: 'TASK-230. The other costs.' })
  otherCostMinor!: number | null;
  @ApiProperty() effectiveMinor!: number;
  @ApiProperty({ type: [EstimateLineResponse] }) lines!: EstimateLineResponse[];
}

export class ApportionmentRowResponse {
  @ApiProperty({ description: PARTY_DESCRIPTION }) party!: string;
  @ApiProperty() name!: string;
  @ApiProperty({ enum: ['organizer', 'participant'] }) role!: string;
  @ApiProperty({ enum: EVENT_PARTICIPANT_STATUSES, nullable: true, type: String })
  status!: EventParticipantStatus | null;
  @ApiProperty({ nullable: true, type: Number }) pct!: number | null;
  @ApiProperty({ nullable: true, type: Number }) amountMinor!: number | null;
}

export class CostShareViewResponse {
  @ApiProperty({ format: 'uuid' }) eventId!: string;
  @ApiProperty({ enum: COST_SHARE_EVENT_TYPES }) eventType!: CostShareEventType;
  @ApiProperty({ enum: EVENT_STATES }) state!: EventState;
  @ApiProperty({ enum: COST_SHARE_SCHEMES, nullable: true, type: String })
  scheme!: CostShareScheme | null;
  @ApiProperty({ type: CostEstimateResponse }) estimate!: CostEstimateResponse;
  @ApiProperty({ type: [ApportionmentRowResponse] }) rows!: ApportionmentRowResponse[];
  @ApiProperty({ type: [CostShareFieldErrorResponse] }) errors!: CostShareFieldErrorResponse[];
  @ApiProperty({ format: 'date-time', nullable: true, type: String })
  inviteExpiresAt!: string | null;
  @ApiProperty({ nullable: true, type: Number }) maxRounds!: number | null;
  @ApiProperty({
    type: [Number],
    description: 'P52. `costshare.pct_steps`: the percentages a CUSTOM share may take.',
  })
  pctSteps!: number[];

  @ApiProperty({
    type: Number,
    nullable: true,
    description: 'TASK-143. The planned headcount, organizer included, when one was saved.',
  })
  plannedHeadcount!: number | null;
}

export class CostShareSchemeOptionResponse {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ enum: COST_SHARE_EVENT_TYPES }) eventType!: CostShareEventType;
  @ApiProperty({ enum: COST_SHARE_SCHEMES }) code!: CostShareScheme;
  @ApiProperty() label!: string;
  @ApiProperty() position!: number;
  @ApiProperty({ description: 'RPS Challenge: the form shows no other cost input.' })
  hidesCostInputs!: boolean;
  @ApiProperty() takesPercentages!: boolean;
  @ApiProperty({ nullable: true, type: Number }) partySize!: number | null;
}

export class CostShareSchemeOptionListResponse {
  @ApiProperty({ type: [CostShareSchemeOptionResponse] }) items!: CostShareSchemeOptionResponse[];
}

export class AdminCostShareSchemeResponse extends CostShareSchemeOptionResponse {
  @ApiProperty() enabled!: boolean;
  @ApiProperty({ type: [String] }) enabledRegions!: string[];
  @ApiProperty({ nullable: true, type: String }) featureKey!: string | null;
  @ApiProperty({ format: 'date-time' }) updatedAt!: string;
}

export class AdminCostShareSchemeListResponse {
  @ApiProperty({ type: [AdminCostShareSchemeResponse] }) items!: AdminCostShareSchemeResponse[];
}
