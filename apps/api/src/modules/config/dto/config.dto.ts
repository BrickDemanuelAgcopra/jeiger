/**
 * `/admin/config` request and response shapes.
 *
 * `class-validator` DTOs at the Nest boundary (CLAUDE.md, Validation) checking
 * the *envelope* — is this a catalogued key, is this a legal scope token. The
 * `value` itself is checked by the key's own zod schema in `ConfigStore.set`,
 * because its shape depends on which key is being written and no decorator can
 * express "an integer for `rps.best_of`, a `#rrggbb` map for
 * `site.brand_colors`".
 */

import {
  ConfigKeySchema,
  tryParseConfigScope,
  type ConfigKey,
  type ConfigScopeToken,
} from '@jeiger/contracts';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  Allow,
  IsString,
  Validate,
  ValidatorConstraint,
  type ValidationArguments,
  type ValidatorConstraintInterface,
} from 'class-validator';

@ValidatorConstraint({ name: 'isConfigKey' })
export class IsConfigKeyConstraint implements ValidatorConstraintInterface {
  validate(value: unknown): boolean {
    return ConfigKeySchema.safeParse(value).success;
  }

  defaultMessage(args: ValidationArguments): string {
    return `${args.property} must be a catalogued configuration key`;
  }
}

@ValidatorConstraint({ name: 'isConfigScope' })
export class IsConfigScopeConstraint implements ValidatorConstraintInterface {
  validate(value: unknown): boolean {
    return typeof value === 'string' && tryParseConfigScope(value) !== undefined;
  }

  defaultMessage(args: ValidationArguments): string {
    return `${args.property} must be global, region:<ISO-3166-1 alpha-2>, plan:<uuid> or brand:<slug>`;
  }
}

export class ConfigKeyParamDto {
  @ApiProperty({ description: 'A catalogued configuration key.', example: 'rps.best_of' })
  @IsString()
  @Validate(IsConfigKeyConstraint)
  key!: ConfigKey;
}

export class SetConfigValueDto {
  @ApiProperty({
    description: 'Which audience the value applies to.',
    example: 'region:US',
    default: 'global',
  })
  @IsString()
  @Validate(IsConfigScopeConstraint)
  scope!: ConfigScopeToken;

  /**
   * `@Allow()` rather than a type decorator: the global pipe runs with
   * `whitelist` + `forbidNonWhitelisted`, so an undecorated property would be
   * *rejected*, and this one is legitimately any JSON the key's schema accepts.
   * Its validation happens in `ConfigStore.set` against that schema.
   */
  @ApiProperty({
    description: 'The value, validated against the key’s own schema.',
    type: 'object',
    additionalProperties: true,
    example: 3,
  })
  @Allow()
  value!: unknown;
}

export class DeleteConfigQueryDto {
  @ApiProperty({ description: 'Which stored row to remove.', example: 'region:US' })
  @IsString()
  @Validate(IsConfigScopeConstraint)
  scope!: ConfigScopeToken;
}

/** One stored row, as returned. */
export class ConfigRowResponse {
  @ApiProperty() key!: string;
  @ApiProperty({ example: 'global' }) scope!: string;
  @ApiProperty({ description: 'The stored value.' }) value!: unknown;
  @ApiProperty({ nullable: true, description: 'Admin who last wrote it; null if seeded.' })
  updatedBy!: string | null;
  @ApiProperty({ format: 'date-time' }) updatedAt!: string;
}

/** One catalogue entry plus whatever rows exist for it. */
export class ConfigSettingResponse {
  @ApiProperty() key!: string;
  @ApiProperty() description!: string;
  @ApiProperty({ description: 'Where the key and its default come from.' }) source!: string;
  @ApiProperty({ enum: ['brand', 'plan', 'region', 'global'] }) scope!: string;
  @ApiPropertyOptional({ description: 'The catalogued default; absent when there is none.' })
  default?: unknown;
  @ApiProperty({
    description:
      'True when the catalogue declares no default, so an administrator must supply a value.',
  })
  requiresAdministratorValue!: boolean;
  @ApiProperty({ type: [ConfigRowResponse] }) rows!: ConfigRowResponse[];
}
