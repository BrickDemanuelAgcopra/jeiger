/**
 * `GET /me/can` request and response shapes.
 *
 * `class-validator` at the boundary (CLAUDE.md, Validation) checking the
 * envelope — are these catalogued feature keys, are there too many — while the
 * `Decision` itself is `@jeiger/contracts`'s `DecisionSchema`, the same shape
 * the client SDK re-validates on arrival.
 *
 * The response class matters as much as the request one: it is what puts the
 * refusal's `reason` and `upgradePath` into the OpenAPI document, so a client
 * team can see that a `plan` denial names a plan and a `quota` denial names a
 * time without reading this codebase.
 */

import { DENY_REASONS, FEATURE_KEYS, isFeatureKey, type FeatureKey } from '@jeiger/contracts';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsOptional,
  IsUUID,
  Validate,
  ValidatorConstraint,
  type ValidationArguments,
  type ValidatorConstraintInterface,
} from 'class-validator';

@ValidatorConstraint({ name: 'isFeatureKeyList' })
export class IsFeatureKeyListConstraint implements ValidatorConstraintInterface {
  validate(value: unknown): boolean {
    return (
      Array.isArray(value) && value.every((key) => typeof key === 'string' && isFeatureKey(key))
    );
  }

  defaultMessage(args: ValidationArguments): string {
    return `${args.property} must contain only catalogued feature keys`;
  }
}

/**
 * `?keys=a&keys=b`.
 *
 * Express gives a single `?keys=x` as a string and a repeated one as an array,
 * so the transform normalises the first shape rather than leaving a client to
 * discover that asking about one capability behaves differently from asking
 * about two.
 *
 * The 50-key ceiling mirrors `CanQuerySchema` in `@jeiger/contracts`, which is
 * what the client SDK chunks against — the two numbers being the same is what
 * stops a full-catalogue request from being rejected as too large.
 */
export class CanQueryDto {
  @ApiProperty({
    isArray: true,
    enum: FEATURE_KEYS,
    description: 'The capabilities to resolve. Repeat the parameter for each one.',
    example: ['event.create.date', 'gift.send'],
  })
  @Transform(({ value }) => (typeof value === 'string' ? [value] : value))
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(50)
  @Validate(IsFeatureKeyListConstraint)
  keys!: FeatureKey[];

  @ApiPropertyOptional({
    format: 'uuid',
    description:
      'The business a dashboard is acting on (ADR-176). Honoured per key only when the caller ' +
      'holds, at that business, the permission the key’s business routes require; then a ' +
      'business-audience key is answered from the business’s plans. Otherwise ignored.',
  })
  @IsOptional()
  @IsUUID()
  businessId?: string;

  @ApiPropertyOptional({
    format: 'uuid',
    description:
      'The group an organizer console is acting on (ADR-177). Honoured per key only when the ' +
      'caller holds, at that group, the permission the key’s group routes require; then an ' +
      'organizer-audience key is answered from the Primary Organizer’s plans. Otherwise ignored. ' +
      'At most one of businessId, groupId and networkId.',
  })
  @IsOptional()
  @IsUUID()
  groupId?: string;

  @ApiPropertyOptional({
    format: 'uuid',
    description:
      'The network an organizer console is acting on (ADR-177), honoured the same way from the ' +
      'founder’s plans. At most one of businessId, groupId and networkId.',
  })
  @IsOptional()
  @IsUUID()
  networkId?: string;
}

/** The allowance behind an allowed decision. */
export class EntitlementResponse {
  @ApiProperty({ nullable: true, description: 'The ceiling; null when unmetered.' })
  limit!: number | null;

  @ApiProperty({ nullable: true, description: 'What is left this period; null when unmetered.' })
  remaining!: number | null;

  @ApiProperty({ nullable: true, description: 'When the allowance refills.' })
  resetsAt!: string | null;
}

/** One capability's answer. Discriminated on `allowed`. */
export class DecisionResponse {
  @ApiProperty() allowed!: boolean;

  @ApiPropertyOptional({
    enum: DENY_REASONS,
    description:
      'Why it was refused, in pipeline order. A client renders plan and quota as an upgrade ' +
      'prompt and flag, geo, mode and role as a hidden control — no user action changes those.',
  })
  reason?: string;

  @ApiPropertyOptional({ description: 'The plan slug to offer; only on a plan refusal.' })
  upgradePath?: string;

  @ApiPropertyOptional({ description: 'When the allowance refills; only on a quota refusal.' })
  resetsAt?: string;

  @ApiPropertyOptional({ type: EntitlementResponse })
  entitlement?: EntitlementResponse;
}

/**
 * The batch answer.
 *
 * Keyed by the feature key so a client can look up exactly what it asked about;
 * only the keys that were asked for appear, which is why this is not a total
 * record over all 53.
 */
export class CanResponseDto {
  @ApiProperty({
    type: 'object',
    additionalProperties: { $ref: '#/components/schemas/DecisionResponse' },
    description: 'One decision per requested key.',
  })
  decisions!: Record<string, DecisionResponse>;
}
