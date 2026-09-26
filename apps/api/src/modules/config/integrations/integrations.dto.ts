/**
 * `/admin/integrations/*` bodies, queries and responses (P91c · `INT-1`).
 * Settings are checked again by `IntegrationProviderSettingsSchema` in the
 * service, which is where the per-kind rules live.
 */

import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsBoolean,
  IsIn,
  IsInt,
  IsObject,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateIf,
} from 'class-validator';
import {
  INTEGRATION_KINDS,
  INTEGRATION_PRIORITY_MAX,
  INTEGRATION_PROVIDERS,
  INTEGRATION_RATE_LIMIT_MAX,
  INTEGRATION_SECRET_SOURCES,
} from '@jeiger/contracts';

const PROVIDER_KEYS = INTEGRATION_PROVIDERS.map((entry) => entry.key);

export class IntegrationProviderParamDto {
  @ApiProperty({ enum: PROVIDER_KEYS })
  @IsIn(PROVIDER_KEYS)
  providerKey!: string;
}

export class UpdateIntegrationProviderDto {
  @ApiPropertyOptional({ description: 'Off: the provider is never called, even as a primary.' })
  @IsOptional()
  @IsBoolean()
  enabled?: boolean;

  @ApiPropertyOptional({
    type: Number,
    nullable: true,
    minimum: 1,
    maximum: INTEGRATION_PRIORITY_MAX,
    description:
      'Failover order, lowest first; `null` = never a failover candidate. Only kinds that fail over accept one.',
  })
  @IsOptional()
  @ValidateIf((_body: unknown, value: unknown) => value !== null)
  @IsInt()
  @Min(1)
  @Max(INTEGRATION_PRIORITY_MAX)
  priority?: number | null;

  @ApiPropertyOptional({
    type: Number,
    nullable: true,
    minimum: 1,
    maximum: INTEGRATION_RATE_LIMIT_MAX,
    description: 'Calls a minute across the platform; `null` = no ceiling.',
  })
  @IsOptional()
  @ValidateIf((_body: unknown, value: unknown) => value !== null)
  @IsInt()
  @Min(1)
  @Max(INTEGRATION_RATE_LIMIT_MAX)
  rateLimitPerMinute?: number | null;

  @ApiPropertyOptional({
    description:
      'AI only: `{ "models": { "chat": "<model id>" } }` for each capability it may fail over to.',
  })
  @IsOptional()
  @IsObject()
  settings?: Record<string, unknown>;
}

export class SetIntegrationCredentialDto {
  @ApiProperty({ description: 'Sealed at rest; never returned.', minLength: 1, maxLength: 4096 })
  @IsString()
  @MinLength(1)
  @MaxLength(4_096)
  credential!: string;
}

export class IntegrationErrorsQueryDto {
  @ApiPropertyOptional({ enum: PROVIDER_KEYS })
  @IsOptional()
  @IsIn(PROVIDER_KEYS)
  provider?: string;

  @ApiPropertyOptional({ enum: INTEGRATION_KINDS })
  @IsOptional()
  @IsIn(INTEGRATION_KINDS)
  kind?: string;

  @ApiPropertyOptional({ description: 'The `nextCursor` of the previous page.' })
  @IsOptional()
  @Matches(/^[0-9]{1,20}\.[0-9]{1,20}$/u)
  cursor?: string;

  @ApiPropertyOptional({ minimum: 1, maximum: 200 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(200)
  limit?: number;
}

export class IntegrationProviderSettingsResponse {
  @ApiPropertyOptional({ type: 'object', additionalProperties: { type: 'string' } })
  models?: Record<string, string>;
}

export class IntegrationProviderResponse {
  @ApiProperty({ enum: PROVIDER_KEYS }) key!: string;
  @ApiProperty({ enum: INTEGRATION_KINDS }) kind!: string;
  @ApiProperty() name!: string;
  @ApiProperty() label!: string;
  @ApiProperty({ enum: INTEGRATION_SECRET_SOURCES }) secretSource!: string;
  @ApiProperty({ type: [String], description: 'Environment variable names — never values.' })
  secretEnv!: string[];
  @ApiProperty({ description: 'Whether this kind reads a failover order at all.' })
  failover!: boolean;
  @ApiProperty() enabled!: boolean;
  @ApiProperty({ type: Number, nullable: true }) priority!: number | null;
  @ApiProperty({ type: Number, nullable: true }) rateLimitPerMinute!: number | null;
  @ApiProperty({ type: IntegrationProviderSettingsResponse })
  settings!: IntegrationProviderSettingsResponse;
  @ApiProperty() configured!: boolean;
  @ApiProperty() hasCredential!: boolean;
  @ApiProperty({ type: String, nullable: true, format: 'date-time' }) updatedAt!: string | null;
}

export class IntegrationErrorResponse {
  @ApiProperty() id!: string;
  @ApiProperty({ enum: PROVIDER_KEYS }) provider!: string;
  @ApiProperty({ enum: INTEGRATION_KINDS }) kind!: string;
  @ApiProperty() operation!: string;
  @ApiProperty({ description: 'A machine code (`http_503`, `timeout`) — never a vendor message.' })
  code!: string;
  @ApiProperty({ format: 'date-time' }) occurredAt!: string;
}

export class IntegrationErrorPageResponse {
  @ApiProperty({ type: [IntegrationErrorResponse] }) items!: IntegrationErrorResponse[];
  @ApiProperty({ type: String, nullable: true }) nextCursor!: string | null;
}
