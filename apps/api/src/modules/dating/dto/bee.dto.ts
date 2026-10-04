/**
 * Dates powered by Bee (P105b · `DATE-7`) at the Nest boundary. `class-validator`
 * shapes each request for the global pipe and OpenAPI; the rules that need the
 * catalogue (a choice question's options, a live question's frozen keys, an
 * answer fitting its question) are the `@jeiger/contracts` schemas', applied
 * by the controllers and services so the console and the API cannot disagree.
 * Responses mirror `BeeHomeSchema`, `BeeProposalPageSchema`, `BeeQuestionSchema`,
 * `AdminBeeOverviewSchema` and `AdminBeeCohortSchema`.
 */

import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsDefined,
  IsIn,
  IsInt,
  IsObject,
  IsUUID,
  Matches,
  Max,
  Min,
  ValidateNested,
} from 'class-validator';
import {
  BEE_COHORT_MAX,
  BEE_DECISIONS,
  BEE_MAX_OPTIONS,
  BEE_MAX_POSITION,
  BEE_MAX_QUESTIONS,
  BEE_PROPOSAL_STATUSES,
  BEE_QUESTION_ACTIONS,
  BEE_QUESTION_KINDS,
  BEE_QUESTION_STATES,
  BEE_RANKERS,
  BEE_RESPONSES,
  FLAG_STATES,
  type BeeAnswerValue,
  type BeeDecision,
  type BeeProposalStatus,
  type BeeQuestionAction,
  type BeeQuestionKind,
  type BeeQuestionState,
  type BeeRanker,
  type BeeResponse,
  type FlagState,
} from '@jeiger/contracts';

const KEY = /^[a-z][a-z0-9_]{1,62}$/u;
const LABELS_DESCRIPTION = 'One entry per language (BCP-47 tag → text), at least one.';

/* --------------------------------------------------------------- params */

export class BeeQuestionKeyParamDto {
  @ApiProperty({ example: 'ideal_weekend' })
  @Matches(KEY)
  key!: string;
}

export class BeeProposalParamDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID('4')
  proposalId!: string;
}

export class BeeCohortMemberParamDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID('4')
  userId!: string;
}

/* ------------------------------------------------------------- members */

export class BeeAnswerDto {
  @ApiProperty({ example: 'ideal_weekend' })
  @Matches(KEY)
  questionKey!: string;

  @ApiProperty({
    oneOf: [
      { type: 'array', items: { type: 'string' }, minItems: 1, maxItems: BEE_MAX_OPTIONS },
      { type: 'integer', minimum: 1, maximum: 5 },
    ],
    description: 'Option keys for a choice question; a whole number 1–5 for a scale.',
  })
  @IsDefined()
  value!: BeeAnswerValue;
}

export class BeeAnswersDto {
  @ApiProperty({ type: [BeeAnswerDto], minItems: 1, maxItems: BEE_MAX_QUESTIONS })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(BEE_MAX_QUESTIONS)
  @ValidateNested({ each: true })
  @Type(() => BeeAnswerDto)
  answers!: BeeAnswerDto[];
}

export class BeeRespondDto {
  @ApiProperty({ enum: BEE_RESPONSES })
  @IsIn(BEE_RESPONSES)
  response!: BeeResponse;
}

/* -------------------------------------------------------------- admin in */

export class BeeOptionDto {
  @ApiProperty({ example: 'outdoors' })
  @Matches(/^[a-z][a-z0-9_]{0,39}$/u)
  key!: string;

  @ApiProperty({
    type: 'object',
    additionalProperties: { type: 'string' },
    description: LABELS_DESCRIPTION,
  })
  @IsObject()
  labels!: Record<string, string>;
}

export class BeeQuestionFieldsDto {
  @ApiProperty({ enum: BEE_QUESTION_KINDS })
  @IsIn(BEE_QUESTION_KINDS)
  kind!: BeeQuestionKind;

  @ApiProperty({
    type: 'object',
    additionalProperties: { type: 'string' },
    description: LABELS_DESCRIPTION,
  })
  @IsObject()
  prompt!: Record<string, string>;

  @ApiProperty({
    type: [BeeOptionDto],
    maxItems: BEE_MAX_OPTIONS,
    description: 'None for a scale.',
  })
  @IsArray()
  @ArrayMaxSize(BEE_MAX_OPTIONS)
  @ValidateNested({ each: true })
  @Type(() => BeeOptionDto)
  options!: BeeOptionDto[];

  @ApiProperty({ description: 'Whether the questionnaire is complete without it.' })
  @IsBoolean()
  required!: boolean;

  @ApiProperty({ minimum: 0, maximum: BEE_MAX_POSITION })
  @IsInt()
  @Min(0)
  @Max(BEE_MAX_POSITION)
  position!: number;
}

export class CreateBeeQuestionDto extends BeeQuestionFieldsDto {
  @ApiProperty({ example: 'ideal_weekend', description: 'The question’s own key, never reused.' })
  @Matches(KEY)
  key!: string;
}

export class BeeQuestionTransitionDto {
  @ApiProperty({ enum: BEE_QUESTION_ACTIONS })
  @IsIn(BEE_QUESTION_ACTIONS)
  action!: BeeQuestionAction;
}

export class BeeInviteDto {
  @ApiProperty({ type: [String], format: 'uuid', minItems: 1, maxItems: 100 })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(100)
  @IsUUID('4', { each: true })
  userIds!: string[];
}

export class BeeCountriesDto {
  @ApiProperty({
    type: [String],
    maxItems: BEE_COHORT_MAX,
    example: ['GB'],
    description: 'ISO-3166-1 alpha-2. An empty list removes the restriction.',
  })
  @IsArray()
  @ArrayMaxSize(BEE_COHORT_MAX)
  @Matches(/^[A-Z]{2}$/u, { each: true })
  countries!: string[];
}

/* ------------------------------------------------------------ responses */

export class BeeAnswerResponse {
  @ApiProperty() questionKey!: string;
  @ApiProperty({
    oneOf: [{ type: 'array', items: { type: 'string' } }, { type: 'integer' }],
  })
  value!: BeeAnswerValue;
}

export class BeeQuestionOptionView {
  @ApiProperty() key!: string;
  @ApiProperty({ type: 'object', additionalProperties: { type: 'string' } })
  labels!: Record<string, string>;
}

export class BeeScaleView {
  @ApiProperty() min!: number;
  @ApiProperty() max!: number;
}

export class BeeQuestionViewResponse {
  @ApiProperty() key!: string;
  @ApiProperty({ enum: BEE_QUESTION_KINDS }) kind!: BeeQuestionKind;
  @ApiProperty({ type: 'object', additionalProperties: { type: 'string' } })
  prompt!: Record<string, string>;
  @ApiProperty({ type: [BeeQuestionOptionView] }) options!: BeeQuestionOptionView[];
  @ApiProperty() required!: boolean;
  @ApiProperty({ type: BeeScaleView, nullable: true }) scale!: BeeScaleView | null;
}

export class BeeHomeResponse {
  @ApiProperty({ description: 'False outside the pilot; then nothing else is present.' })
  offered!: boolean;
  @ApiPropertyOptional({ type: [BeeQuestionViewResponse] }) questions?: BeeQuestionViewResponse[];
  @ApiPropertyOptional({ type: [BeeAnswerResponse] }) answers?: BeeAnswerResponse[];
  @ApiPropertyOptional({ description: 'Every required live question answered.' })
  complete?: boolean;
}

export class BeeProposalResponse {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ format: 'uuid' }) counterpartId!: string;
  @ApiProperty({ type: String, nullable: true, description: 'Bee’s sentence to both of you.' })
  reason!: string | null;
  @ApiProperty({ enum: BEE_RANKERS }) rankedBy!: BeeRanker;
  @ApiProperty({ enum: BEE_PROPOSAL_STATUSES }) status!: BeeProposalStatus;
  @ApiProperty({ enum: BEE_DECISIONS }) myDecision!: BeeDecision;
  @ApiProperty({ type: String, nullable: true, format: 'uuid' }) matchId!: string | null;
  @ApiProperty({ format: 'date-time' }) expiresAt!: string;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
}

export class BeeProposalPageResponse {
  @ApiProperty({ format: 'date' }) day!: string;
  @ApiProperty({ type: [BeeProposalResponse] }) items!: BeeProposalResponse[];
  @ApiProperty({
    type: String,
    nullable: true,
    enum: ['questionnaire_incomplete', 'no_location'],
  })
  reason!: 'questionnaire_incomplete' | 'no_location' | null;
}

export class BeeRespondResponse {
  @ApiProperty({ type: BeeProposalResponse }) proposal!: BeeProposalResponse;
  @ApiProperty({ description: 'True when this answer made the match.' }) matched!: boolean;
}

export class BeeQuestionResponse extends BeeQuestionFieldsDto {
  @ApiProperty() key!: string;
  @ApiProperty({ enum: BEE_QUESTION_STATES }) state!: BeeQuestionState;
  @ApiProperty({ type: String, nullable: true, format: 'date-time' }) publishedAt!: string | null;
  @ApiProperty({ type: String, nullable: true, format: 'date-time' }) retiredAt!: string | null;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
  @ApiProperty({ format: 'date-time' }) updatedAt!: string;
}

export class BeeQuestionListResponse {
  @ApiProperty({ type: [BeeQuestionResponse] }) items!: BeeQuestionResponse[];
}

export class AdminBeeCohortMemberResponse {
  @ApiProperty({ format: 'uuid' }) userId!: string;
  @ApiProperty({ type: String, nullable: true }) displayName!: string | null;
}

export class AdminBeeCohortResponse {
  @ApiProperty({ enum: FLAG_STATES, description: '`bee_pilot`’s state — changed at /admin/flags.' })
  state!: FlagState;
  @ApiProperty({ type: [String] }) countries!: string[];
  @ApiProperty({ type: [AdminBeeCohortMemberResponse] }) members!: AdminBeeCohortMemberResponse[];
  @ApiProperty() max!: number;
}

class AdminBeeFlagView {
  @ApiProperty({ enum: ['bee_pilot'] }) key!: 'bee_pilot';
  @ApiProperty({ enum: FLAG_STATES }) state!: FlagState;
  @ApiProperty() cohortSize!: number;
  @ApiProperty({ type: [String] }) countries!: string[];
  @ApiProperty() editedAt!: string;
}

class AdminBeeExperimentView {
  @ApiProperty({ enum: ['bee_pilot'] }) surface!: 'bee_pilot';
  @ApiProperty({ enum: ['bee'] }) arm!: 'bee';
  @ApiProperty() editedAt!: string;
}

class AdminBeeAiView {
  @ApiProperty() enabled!: boolean;
  @ApiProperty() chatAvailable!: boolean;
  @ApiProperty() promptKey!: string;
  @ApiProperty() editedAt!: string;
}

class AdminBeeRulesView {
  @ApiProperty() dailyProposals!: number;
  @ApiProperty() shortlistSize!: number;
  @ApiProperty() proposalExpiryHours!: number;
  @ApiProperty() aiTimeoutMs!: number;
  @ApiProperty() editedAt!: string;
}

class AdminBeeQuestionCounts {
  @ApiProperty() draft!: number;
  @ApiProperty() live!: number;
  @ApiProperty() retired!: number;
}

class AdminBeeProposalCounts {
  @ApiProperty() open!: number;
  @ApiProperty() matched!: number;
  @ApiProperty() declined!: number;
  @ApiProperty() expired!: number;
  @ApiProperty() byModel!: number;
  @ApiProperty() byAnswers!: number;
}

export class AdminBeeOverviewResponse {
  @ApiProperty({ type: AdminBeeFlagView }) flag!: AdminBeeFlagView;
  @ApiProperty({ type: AdminBeeExperimentView }) experiment!: AdminBeeExperimentView;
  @ApiProperty({ type: AdminBeeAiView }) ai!: AdminBeeAiView;
  @ApiProperty({ type: AdminBeeRulesView }) rules!: AdminBeeRulesView;
  @ApiProperty({ type: AdminBeeQuestionCounts }) questions!: AdminBeeQuestionCounts;
  @ApiProperty({ description: 'People who answered at least one live question.' })
  answered!: number;
  @ApiProperty({ type: AdminBeeProposalCounts }) proposals!: AdminBeeProposalCounts;
}
