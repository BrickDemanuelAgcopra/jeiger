/**
 * `/admin/flags` and `/flags/evaluate` request and response shapes.
 *
 * `class-validator` DTOs at the Nest boundary (CLAUDE.md, Validation) checking
 * the *envelope* — is this a catalogued flag, is this a legal state — while the
 * targeting object is checked by `FlagTargetingSchema`, the same zod schema the
 * Super Admin console validates against before it sends. Expressing a
 * ten-dimension conditional object as decorators would be a second, subtly
 * different copy of a rule that already exists.
 *
 * The response classes matter as much as the request ones here: P08's
 * acceptance criterion is that `/flags/evaluate` "never returns
 * `targeting_json`", and a response *class* is what makes that visible in the
 * OpenAPI document, where a test can assert it.
 */

import {
  FLAG_PLATFORMS,
  FLAG_STATES,
  FlagTargetingSchema,
  isFlagKey,
  type FlagKey,
  type FlagPlatform,
  type FlagState,
  type FlagTargeting,
} from '@jeiger/contracts';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  Validate,
  ValidatorConstraint,
  type ValidationArguments,
  type ValidatorConstraintInterface,
} from 'class-validator';

@ValidatorConstraint({ name: 'isFlagKey' })
export class IsFlagKeyConstraint implements ValidatorConstraintInterface {
  validate(value: unknown): boolean {
    return typeof value === 'string' && isFlagKey(value);
  }

  defaultMessage(args: ValidationArguments): string {
    return `${args.property} must be a catalogued feature flag`;
  }
}

@ValidatorConstraint({ name: 'isFlagTargeting' })
export class IsFlagTargetingConstraint implements ValidatorConstraintInterface {
  validate(value: unknown): boolean {
    return FlagTargetingSchema.safeParse(value).success;
  }

  defaultMessage(args: ValidationArguments): string {
    const parsed = FlagTargetingSchema.safeParse(args.value);
    if (parsed.success) return `${args.property} is not a valid targeting rule`;
    return parsed.error.issues
      .map((issue) => `${args.property}.${issue.path.join('.')} ${issue.message}`)
      .join('; ');
  }
}

export class FlagKeyParamDto {
  @ApiProperty({ description: 'A catalogued feature flag.', example: 'masonry_home_v2' })
  @IsString()
  @Validate(IsFlagKeyConstraint)
  key!: FlagKey;
}

export class SetFlagDto {
  @ApiProperty({ enum: FLAG_STATES, example: 'rollout' })
  @IsIn(FLAG_STATES)
  state!: FlagState;

  /**
   * Optional, defaulting to 0, because it is meaningless in three of the four
   * states — requiring it would make "turn this off" a two-field request whose
   * second field is ignored.
   */
  @ApiPropertyOptional({
    description: 'Percentage of users, whole percent. Only read in state `rollout`.',
    minimum: 0,
    maximum: 100,
    default: 0,
    example: 10,
  })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(100)
  rolloutPct?: number;

  /**
   * Optional, defaulting to `{}` — "everyone". An omitted rule and an empty one
   * mean the same thing, and the DTO makes them the same value so no reader has
   * to check both.
   */
  @ApiPropertyOptional({
    description:
      'Targeting rule: AND across dimensions, OR within one. An omitted dimension constrains ' +
      'nothing; a present one that the caller’s context cannot answer does not match.',
    type: 'object',
    additionalProperties: true,
    example: { countries: ['US'], platforms: ['web'] },
  })
  @IsOptional()
  @Validate(IsFlagTargetingConstraint)
  targeting?: FlagTargeting;
}

/**
 * The two facts about a caller the server cannot derive for itself.
 *
 * Everything else a flag targets — country, city, plan, groups, networks, user
 * type — comes from the request context (P10 identity, P14 entitlements, P15
 * geo), *not* from the client, because a query parameter is something the caller
 * chooses. These two are inherently client-reported and neither grants a
 * capability on its own: `/flags/evaluate` decides what the UI offers, and every
 * mutation re-runs `can()` server-side before it does anything.
 */
export class EvaluateFlagsQueryDto {
  @ApiPropertyOptional({ enum: FLAG_PLATFORMS, description: 'The client platform.' })
  @IsOptional()
  @IsIn(FLAG_PLATFORMS)
  platform?: FlagPlatform;

  @ApiPropertyOptional({ description: 'Client-reported device identifier.', maxLength: 128 })
  @IsOptional()
  @IsString()
  @MaxLength(128)
  device?: string;
}

/** One flag as the Super Admin flag manager sees it: catalogue entry plus row. */
export class AdminFlagResponse {
  @ApiProperty({ example: 'masonry_home_v2' }) key!: string;
  @ApiProperty() description!: string;
  @ApiProperty({ description: 'Where the key comes from.' }) source!: string;
  @ApiProperty({
    type: [String],
    description: 'Entitlement feature keys this flag switches off in the can() pipeline.',
  })
  gates!: string[];
  @ApiProperty({ enum: FLAG_STATES }) state!: FlagState;
  @ApiProperty({ minimum: 0, maximum: 100 }) rolloutPct!: number;
  @ApiProperty({ type: 'object', additionalProperties: true }) targeting!: FlagTargeting;
  @ApiProperty({
    description: 'False when the flag has no row and is resolving from its shipped default (off).',
  })
  stored!: boolean;
  @ApiProperty({ nullable: true, description: 'Admin who last wrote it; null if seeded.' })
  updatedBy!: string | null;
  @ApiProperty({ format: 'date-time', nullable: true })
  updatedAt!: string | null;
}

/**
 * `/flags/evaluate`'s response: resolved booleans, and structurally nothing
 * else.
 *
 * There is no `state`, no `rolloutPct` and no `targeting` field on this class,
 * which is what P08's acceptance criterion asks for — and because it is a class
 * rather than an inline object, the OpenAPI document says so too and a test can
 * hold it to that.
 */
export class FlagEvaluationResponse {
  @ApiProperty({
    description: 'Every catalogued flag, resolved for the caller.',
    type: 'object',
    additionalProperties: { type: 'boolean' },
    example: { date_events: false, masonry_home_v2: true },
  })
  flags!: Record<string, boolean>;
}
