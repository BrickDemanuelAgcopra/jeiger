/**
 * `/admin/plans` request and response shapes.
 *
 * The arrangement `flags.dto.ts` uses, for the same reason: `class-validator`
 * at the Nest boundary checking the *envelope* — is this a legal slug, a
 * catalogued audience — while the plan's own body is checked by
 * `PlanInputSchema`, the same zod schema the Super Admin console validates
 * against before it sends. Expressing a fourteen-field object with two
 * cross-field rules as decorators would be a second, subtly different copy of a
 * rule that already exists.
 *
 * The same goes for a matrix write: `PlanEntitlementsInputSchema` already knows
 * that a value's shape is decided by its feature key and that a key may appear
 * once. Restating either here would be the copy that goes stale.
 */

import {
  FEATURE_AUDIENCES,
  FEATURE_KEYS,
  PLAN_INTERVALS,
  PLAN_STATUSES,
  PlanEntitlementsInputSchema,
  PlanInputSchema,
  SUBSCRIPTION_STATUSES,
  SUBSCRIPTION_STORES,
  type EntitlementValue,
  type FeatureAudience,
  type PlanEntitlementsInput,
  type PlanInput,
  type SubscriptionStatus,
  type SubscriptionStore,
} from '@jeiger/contracts';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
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
  Validate,
  ValidatorConstraint,
  type ValidationArguments,
  type ValidatorConstraintInterface,
} from 'class-validator';

/** Turns a zod failure into the field errors the envelope carries. */
function issuesOf(
  schema: {
    safeParse(value: unknown): {
      success: boolean;
      error?: { issues: { path: PropertyKey[]; message: string }[] };
    };
  },
  property: string,
  value: unknown,
): string {
  const parsed = schema.safeParse(value);
  if (parsed.success || parsed.error === undefined) return `${property} is not valid`;
  return parsed.error.issues
    .map((issue) => `${property}.${issue.path.map(String).join('.')} ${issue.message}`)
    .join('; ');
}

@ValidatorConstraint({ name: 'isPlanInput' })
export class IsPlanInputConstraint implements ValidatorConstraintInterface {
  validate(value: unknown): boolean {
    return PlanInputSchema.safeParse(value).success;
  }

  defaultMessage(args: ValidationArguments): string {
    return issuesOf(PlanInputSchema, args.property, args.value);
  }
}

@ValidatorConstraint({ name: 'isPlanEntitlements' })
export class IsPlanEntitlementsConstraint implements ValidatorConstraintInterface {
  validate(value: unknown): boolean {
    return PlanEntitlementsInputSchema.safeParse({ entitlements: value }).success;
  }

  defaultMessage(args: ValidationArguments): string {
    return issuesOf(PlanEntitlementsInputSchema, args.property, { entitlements: args.value });
  }
}

export class PlanIdParamDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID('4')
  id!: string;
}

export class SubscriptionIdParamDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID('4')
  id!: string;
}

export class UserIdParamDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID('4')
  userId!: string;
}

export class ListPlansQueryDto {
  @ApiPropertyOptional({ enum: FEATURE_AUDIENCES })
  @IsOptional()
  @IsIn(FEATURE_AUDIENCES)
  audience?: FeatureAudience;
}

export class CreatePlanDto {
  @ApiProperty({
    description: 'Stable identity, unique platform-wide, never edited afterwards.',
    example: 'premium_plus',
  })
  @IsString()
  @Matches(/^[a-z][a-z0-9_]{1,60}$/u, { message: 'slug must be lower_snake_case' })
  slug!: string;

  @ApiProperty({ enum: FEATURE_AUDIENCES })
  @IsIn(FEATURE_AUDIENCES)
  audience!: FeatureAudience;

  @ApiProperty({
    type: 'object',
    additionalProperties: true,
    description:
      'The plan body — name, description, price, interval, geo pricing, trial, intro offer, ' +
      'add-ons, upgrade path, grace period, tax, category and country eligibility, store ' +
      'products, status. Validated by PlanInputSchema.',
  })
  @Validate(IsPlanInputConstraint)
  plan!: PlanInput;
}

export class UpdatePlanDto {
  @ApiProperty({ type: 'object', additionalProperties: true })
  @Validate(IsPlanInputConstraint)
  plan!: PlanInput;
}

export class SetEntitlementsDto {
  @ApiProperty({
    isArray: true,
    description:
      'The plan’s whole matrix. A replace, not a patch: what is absent is not granted. Each ' +
      'value must match the shape its feature key requires — a bare boolean for a boolean key, ' +
      '{limit} for a limit key, {limit, period} for a quota key.',
    example: [
      { featureKey: 'event.create.date', value: true },
      { featureKey: 'dating.superswipe', value: { limit: 5, period: 'weekly' } },
    ],
  })
  @Validate(IsPlanEntitlementsConstraint)
  entitlements!: PlanEntitlementsInput['entitlements'];
}

export class GrantSubscriptionDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID('4')
  planId!: string;

  @ApiProperty({ enum: SUBSCRIPTION_STATUSES, default: 'active' })
  @IsIn(SUBSCRIPTION_STATUSES)
  status!: SubscriptionStatus;

  @ApiPropertyOptional({
    description: 'When the grant stops entitling. Omit for one that does not expire.',
  })
  @IsOptional()
  @IsISO8601({ strict: true })
  endsAt?: string;

  @ApiPropertyOptional({ enum: SUBSCRIPTION_STORES, default: 'admin' })
  @IsOptional()
  @IsIn(SUBSCRIPTION_STORES)
  store?: SubscriptionStore;

  @ApiPropertyOptional({
    format: 'uuid',
    description:
      'TASK-329. The one listing the grant is for: its rights apply there and nowhere else. Omit for the account’s own plan.',
  })
  @IsOptional()
  @IsUUID('4')
  businessId?: string;
}

/** TASK-329 · `GET /admin/plans/:id/subscribers`. */
export class PlanSubscribersQueryDto {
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

/** One plan as the builder renders it. */
export class PlanResponse {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ example: 'premium_plus' }) slug!: string;
  @ApiProperty({ enum: FEATURE_AUDIENCES }) audience!: string;
  @ApiProperty() name!: string;
  @ApiProperty({ nullable: true }) description!: string | null;
  @ApiProperty({ nullable: true, type: 'object', additionalProperties: true })
  price!: unknown;
  @ApiProperty({ enum: PLAN_INTERVALS }) interval!: string;
  @ApiProperty({ type: 'object', additionalProperties: true }) geoPricing!: unknown;
  @ApiProperty() trialDays!: number;
  @ApiProperty({ nullable: true, type: 'object', additionalProperties: true })
  introOffer!: unknown;
  @ApiProperty({ type: [String] }) addons!: string[];
  @ApiProperty({ nullable: true }) upgradePath!: string | null;
  @ApiProperty() graceDays!: number;
  @ApiProperty({ nullable: true, type: 'object', additionalProperties: true }) tax!: unknown;
  @ApiProperty({ type: [String] }) categoryEligibility!: string[];
  @ApiProperty({ type: [String] }) countryEligibility!: string[];
  @ApiProperty({ nullable: true, type: 'object', additionalProperties: true })
  storeProducts!: unknown;
  @ApiProperty({ enum: PLAN_STATUSES }) status!: string;
  @ApiProperty({ description: 'The audience’s free tier, held without a subscription.' })
  isDefault!: boolean;
  @ApiProperty({
    nullable: true,
    type: 'object',
    additionalProperties: true,
    description: 'TASK-092f · `{ model: "per_group", minimumQuantity }`, or null for a flat plan.',
  })
  quantityRule!: unknown;
  @ApiProperty({
    description: 'TASK-092f · free for an account that has never held an organizer subscription.',
  })
  firstTimeFree!: boolean;
  @ApiProperty({ nullable: true }) updatedBy!: string | null;
  @ApiProperty() updatedAt!: string;
}

/**
 * `GET /plans` — the catalogue a buyer sees (`TASK-033`).
 *
 * A narrower `PlanResponse`, and the narrowing is the point. Absent:
 * `storeProducts` (the Apple and Google product ids), `categoryEligibility` and
 * `countryEligibility` (which listings and which markets a plan is offered in),
 * `geoPricing` in full, `tax`, `addons`, `graceDays`, `status` and `updatedBy`.
 * Each is an administrator's decision rather than a thing on a price list, and
 * a public route that returned them would be publishing the commercial plan
 * behind the prices along with the prices.
 */
export class PublicPlanResponse {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ example: 'premium_plus' }) slug!: string;
  @ApiProperty({ enum: FEATURE_AUDIENCES }) audience!: string;
  @ApiProperty() name!: string;
  @ApiProperty({ nullable: true }) description!: string | null;
  @ApiProperty({
    nullable: true,
    type: 'object',
    additionalProperties: true,
    description: 'Integer minor units and a currency. Never a float (CLAUDE.md).',
  })
  price!: unknown;
  @ApiProperty({ enum: PLAN_INTERVALS }) interval!: string;
  @ApiProperty() trialDays!: number;
  @ApiProperty({ nullable: true, type: 'object', additionalProperties: true })
  introOffer!: unknown;
  @ApiProperty({
    nullable: true,
    description: 'The plan this one upgrades to, when the builder declared a path.',
  })
  upgradePath!: string | null;
  @ApiProperty({ description: 'The audience’s free tier, held without a subscription.' })
  isDefault!: boolean;
  @ApiProperty({
    nullable: true,
    type: 'object',
    additionalProperties: true,
    description:
      'TASK-092f · `{ model: "per_group", minimumQuantity }`: the price is charged once per live group the subscriber runs, never fewer than the minimum. Null for a flat plan.',
  })
  quantityRule!: unknown;
  @ApiProperty({
    description:
      'TASK-092f · free for an account that has never held an organizer subscription; everybody else pays the price.',
  })
  firstTimeFree!: boolean;
}

/** One cell of the matrix. */
export class PlanEntitlementResponse {
  @ApiProperty({ enum: FEATURE_KEYS }) featureKey!: string;
  @ApiProperty({
    oneOf: [{ type: 'boolean' }, { type: 'object', additionalProperties: true }],
    description: 'true, {limit}, or {limit, period} — decided by the feature key’s kind.',
  })
  value!: EntitlementValue;
}

export class PlanWithMatrixResponse {
  @ApiProperty({ type: PlanResponse }) plan!: PlanResponse;
  @ApiProperty({ type: [PlanEntitlementResponse] })
  entitlements!: PlanEntitlementResponse[];
}

export class SubscriptionResponse {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ format: 'uuid' }) userId!: string;
  @ApiProperty({ format: 'uuid' }) planId!: string;
  @ApiProperty({ enum: SUBSCRIPTION_STATUSES }) status!: string;
  @ApiProperty({ nullable: true }) renewsAt!: string | null;
  @ApiProperty({ nullable: true }) endsAt!: string | null;
  @ApiProperty({ enum: SUBSCRIPTION_STORES }) store!: string;
  @ApiProperty({ nullable: true }) externalId!: string | null;
  @ApiProperty({ nullable: true, format: 'uuid' }) businessId!: string | null;
  @ApiProperty() createdAt!: string;
  @ApiProperty() updatedAt!: string;
}

export class PlanSubscriberPageResponse {
  @ApiProperty({ type: [SubscriptionResponse] }) items!: SubscriptionResponse[];
  @ApiProperty() total!: number;
}
