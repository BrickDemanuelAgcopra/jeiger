/**
 * The Super Admin AI console's shapes (feature map §33; `AI-1`).
 *
 * Two consoles share this file's vocabulary: the prompt manager
 * (`AdminPromptsController`) and the usage/cost/errors view
 * (`AdminAiController`).
 *
 * The response classes carry as much weight as the request ones. P27's design
 * decision — confirmed with the user — is that **the AI log holds metadata and
 * never the prompt or response text**, and a response *class* is what puts that
 * in the OpenAPI document where `test/admin-routes.e2e.test.ts` and a reviewer
 * can both see it. Adding a `text` field here would be a visible change to a
 * published contract rather than a quiet widening of a `Record<string,
 * unknown>`.
 */

import {
  AI_CAPABILITIES,
  AI_PROVIDERS,
  type AiCapability,
  type AiProviderName,
  type CurrencyCode,
} from '@jeiger/contracts';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsBoolean,
  IsIn,
  IsInt,
  IsISO8601,
  IsNumber,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
} from 'class-validator';

/** `YYYY-MM-DD`. `ai_usage_daily.day` is a `date`, so the window is one too. */
const DAY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

/**
 * The window every usage query takes.
 *
 * Both bounds required, and both *days* rather than instants, because the
 * aggregate's grain is a UTC day: accepting a timestamp would promise an
 * precision the table does not have. The same argument
 * `FinanceWindowQueryDto` makes about stating the window at all.
 */
export class AiUsageWindowQueryDto {
  @ApiProperty({ description: 'Inclusive lower bound, `YYYY-MM-DD` (UTC).', example: '2026-09-01' })
  @IsString()
  @Matches(DAY_PATTERN, { message: 'from must be a UTC calendar day, YYYY-MM-DD' })
  from!: string;

  @ApiProperty({ description: 'Inclusive upper bound, `YYYY-MM-DD` (UTC).', example: '2026-09-30' })
  @IsString()
  @Matches(DAY_PATTERN, { message: 'to must be a UTC calendar day, YYYY-MM-DD' })
  to!: string;
}

export class AiLogQueryDto extends AiUsageWindowQueryDto {
  @ApiPropertyOptional({ default: 500, minimum: 1, maximum: 2000 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(2_000)
  limit?: number;
}

export class AiUsageBucketResponse {
  @ApiProperty({ description: 'The day, prompt key or model this bucket sums.' })
  key!: string;

  @ApiProperty() calls!: number;
  @ApiProperty() errors!: number;
  @ApiProperty() inputTokens!: number;
  @ApiProperty() outputTokens!: number;

  @ApiProperty({
    description:
      'Millionths of one unit of `currency`. Token prices are fractions of a cent, so minor ' +
      'units are too coarse to add up without losing money to rounding.',
  })
  costMicros!: number;

  @ApiProperty({ example: 'USD' }) currency!: CurrencyCode;
}

export class AiUsageTotalsResponse {
  @ApiProperty() calls!: number;
  @ApiProperty() errors!: number;
  @ApiProperty() inputTokens!: number;
  @ApiProperty() outputTokens!: number;
  @ApiProperty() costMicros!: number;
  @ApiProperty({ example: 'USD' }) currency!: CurrencyCode;
}

export class AiUsageReportResponse {
  @ApiProperty() from!: string;
  @ApiProperty() to!: string;
  @ApiProperty({ type: AiUsageTotalsResponse }) totals!: AiUsageTotalsResponse;

  @ApiProperty({
    type: [String],
    description:
      'Every currency present in the window. More than one means `totals.costMicros` is ' +
      'indicative only — this module does not hold an FX rate and will not invent one.',
  })
  currencies!: CurrencyCode[];

  @ApiProperty({ type: [AiUsageBucketResponse] }) byDay!: AiUsageBucketResponse[];
  @ApiProperty({ type: [AiUsageBucketResponse] }) byPrompt!: AiUsageBucketResponse[];
  @ApiProperty({ type: [AiUsageBucketResponse] }) byModel!: AiUsageBucketResponse[];

  @ApiProperty({
    type: [AiUsageBucketResponse],
    description:
      'The costliest accounts (P84c). The only **bounded** slice: `key` is an account id for ' +
      'the top `USAGE_TOP_ACCOUNTS`, `(other accounts)` for everything below the cut summed ' +
      'together, and `(platform)` for calls made with no account at all — every job, the ' +
      'indexer, and every prompt whose `feature_key` is null, which on a deployment running ' +
      'the unattended prompts is most of the bill. The remainder is summed rather than ' +
      'dropped, so the column reconciles against `totals`.',
  })
  byUser!: AiUsageBucketResponse[];
}

export class AiErrorBucketResponse extends AiUsageBucketResponse {
  @ApiProperty({ description: 'Failed calls over all calls, 0–1.', example: 0.0213 })
  errorRate!: number;
}

/**
 * One row of the call log.
 *
 * Everything here is metadata. There is no field for the prompt text, the
 * rendered variables or the model's answer, and there is not meant to be one —
 * see this file's header.
 */
export class AiLogRowResponse {
  @ApiProperty({ example: '2026-09-10' }) day!: string;

  @ApiProperty({
    nullable: true,
    description: 'Null for a platform call with no account, or for an erased one.',
  })
  userId!: string | null;

  @ApiProperty() promptKey!: string;
  @ApiProperty() model!: string;
  @ApiProperty() calls!: number;
  @ApiProperty() errors!: number;
  @ApiProperty() inputTokens!: number;
  @ApiProperty() outputTokens!: number;
  @ApiProperty() costMicros!: number;
  @ApiProperty({ example: 'USD' }) currency!: CurrencyCode;
}

export class AiCapabilityStatusResponse {
  @ApiProperty({ enum: AI_CAPABILITIES }) capability!: AiCapability;

  @ApiProperty({ enum: AI_PROVIDERS, nullable: true })
  provider!: AiProviderName | null;

  @ApiProperty({ nullable: true }) model!: string | null;
  @ApiProperty() available!: boolean;

  @ApiProperty({
    nullable: true,
    description:
      '`not_selected` (no `ai.providers` entry), `unsupported` (the vendor has no such API), ' +
      '`no_adapter` (this build does not implement it), `no_key` (the credential is not ' +
      'deployed) or `disabled` (switched off in the integration registry, P91c). Five different ' +
      'remedies, so five different answers.',
  })
  reason!: string | null;
}

export class AiStatusResponse {
  @ApiProperty({
    description:
      'The global kill switch, `ai.enabled`. False short-circuits every call in the platform ' +
      'before any provider is reached.',
  })
  enabled!: boolean;

  @ApiProperty({ type: [AiCapabilityStatusResponse] })
  capabilities!: AiCapabilityStatusResponse[];
}

/* ------------------------------------------------------------------ prompts */

export class PromptKeyParamDto {
  @ApiProperty({ description: 'Dotted lower_snake_case.', example: 'event.description.generate' })
  @IsString()
  @MaxLength(120)
  @Matches(/^[a-z0-9]+(?:_[a-z0-9]+)*(?:\.[a-z0-9]+(?:_[a-z0-9]+)*)*$/, {
    message: 'key must be dotted lower_snake_case',
  })
  key!: string;
}

export class PromptIdParamDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  id!: string;
}

/**
 * The editable half of a prompt.
 *
 * Not `version`, `active`, `updatedBy` or `createdAt`: a version number is
 * assigned by the store under a lock, and activation is a separate, separately
 * audited call — see `PromptService`.
 *
 * The guardrails object is validated by `AiGuardrailsSchema` in the service
 * rather than by decorators here, for the reason `SetFlagDto` leaves targeting
 * to `FlagTargetingSchema`: expressing it twice would be two rules that drift.
 */
export class CreatePromptVersionDto {
  @ApiPropertyOptional({ maxLength: 500 })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  description?: string;

  @ApiProperty({ enum: AI_CAPABILITIES })
  @IsIn(AI_CAPABILITIES)
  capability!: AiCapability;

  @ApiProperty({
    description: 'The template. `{{variable}}` placeholders only — deliberately not Handlebars.',
    maxLength: 100_000,
  })
  @IsString()
  @MaxLength(100_000)
  template!: string;

  @ApiPropertyOptional({
    description: 'Pin a model, overriding `ai.models`. Null follows the configured default.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  model?: string;

  @ApiPropertyOptional({ description: 'temperature, topP, stopSequences, system.' })
  @IsOptional()
  @IsObject()
  params?: Record<string, unknown>;

  @ApiPropertyOptional({ description: 'Per-prompt PII scrubbing, deny lists and output ceiling.' })
  @IsOptional()
  @IsObject()
  guardrails?: Record<string, unknown>;

  @ApiPropertyOptional({
    description:
      'The catalogued feature key `can()` is asked before this prompt runs — the enforceable ' +
      'gate. **Omit it only for a prompt no plan sells and no person triggers**: a background ' +
      'job runs with no account, so a key would refuse every call at `can()`’s `plan` step ' +
      'rather than gate anything. Such a prompt is still gated by `ai.enabled`, by `active`, by ' +
      'the flag its caller asks and by `dailyLimit`, which is then counted against one shared ' +
      'bucket and is the real cost ceiling.',
    example: 'ai.assistant',
  })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  featureKey?: string;

  @ApiPropertyOptional({
    format: 'uuid',
    description:
      'A plan id, shown by the console as a label. **Never read by `AiService`** — CLAUDE.md ' +
      'forbids branching on plan names, so the enforceable gate is `featureKey`. No foreign key ' +
      'either: a constraint would imply an enforcement that does not exist.',
  })
  @IsOptional()
  @IsUUID()
  planRequired?: string;

  @ApiPropertyOptional({ description: 'Calls per account per UTC day. Null means unlimited.' })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  dailyLimit?: number;

  @ApiPropertyOptional({
    description:
      'Ceiling on *input* tokens for this prompt. It may only lower `ai.max_input_tokens`, ' +
      'never raise it. The output ceiling is `guardrails.maxOutputTokens`.',
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  tokenLimit?: number;
}

export class AiPromptResponse {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() key!: string;
  @ApiProperty() version!: number;
  @ApiProperty({ nullable: true }) description!: string | null;
  @ApiProperty({ enum: AI_CAPABILITIES }) capability!: AiCapability;
  @ApiProperty() template!: string;
  @ApiProperty({ nullable: true }) model!: string | null;
  @ApiProperty({ type: Object }) params!: Record<string, unknown>;
  @ApiProperty({ type: Object }) guardrails!: Record<string, unknown>;
  @ApiProperty({ nullable: true }) featureKey!: string | null;
  @ApiProperty({ nullable: true, format: 'uuid' }) planRequired!: string | null;
  @ApiProperty({ nullable: true }) dailyLimit!: number | null;
  @ApiProperty({ nullable: true }) tokenLimit!: number | null;
  @ApiProperty() active!: boolean;
  @ApiProperty({ nullable: true }) updatedBy!: string | null;
  @ApiProperty({ format: 'date-time' }) @IsISO8601() createdAt!: string;
}

export class AiPromptWithMetaResponse extends AiPromptResponse {
  @ApiProperty({
    type: [String],
    description:
      'The `{{var}}` names this template references. The console renders a form from these.',
  })
  variables!: string[];

  @ApiProperty({
    description:
      'A conservative character-ratio estimate — the same one the guardrail enforces with, so a ' +
      'preview cannot show a template as acceptable and then refuse it.',
  })
  estimatedTokens!: number;
}

/** What `POST /admin/ai/prompts/:key/preview` answers. */
export class PromptPreviewDto {
  @ApiProperty({
    type: Object,
    description: 'Values for the template variables. Strings only.',
  })
  @IsObject()
  variables!: Record<string, string>;
}

export class PromptPreviewResponse {
  @ApiProperty({ description: 'The rendered prompt, after PII scrubbing.' })
  text!: string;

  @ApiProperty({ description: 'How many of each PII kind the scrubber removed. Never what.' })
  redactions!: Record<string, number>;

  @ApiProperty() estimatedTokens!: number;

  @ApiProperty({ description: 'The input ceiling this prompt would be checked against.' })
  maxInputTokens!: number;

  @ApiProperty({ description: 'Whether the rendered prompt is within that ceiling.' })
  @IsBoolean()
  withinLimit!: boolean;
}

/** `ai.model_pricing`, as the console shows it beside the usage numbers. */
export class AiModelPriceResponse {
  @ApiProperty() model!: string;

  @ApiProperty({
    description: 'Micro-units of `currency` per million input tokens. `$3.00 / 1M` is 3000000.',
  })
  @IsNumber()
  inputPerMillion!: number;

  @ApiProperty({ description: 'Micro-units of `currency` per million output tokens.' })
  @IsNumber()
  outputPerMillion!: number;

  @ApiProperty({ example: 'USD' }) currency!: CurrencyCode;
}

export class AiModelsResponse {
  @ApiProperty({ type: [AiCapabilityStatusResponse] })
  capabilities!: AiCapabilityStatusResponse[];

  @ApiProperty({
    type: [AiModelPriceResponse],
    description:
      'Empty until `ai.model_pricing` is set — which is a purchasing decision, so the key ships ' +
      'with no default. An unpriced model records zero cost rather than a guess.',
  })
  pricing!: AiModelPriceResponse[];
}
