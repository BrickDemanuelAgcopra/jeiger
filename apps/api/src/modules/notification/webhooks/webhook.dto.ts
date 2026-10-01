/** Outbound webhook routes' bodies, parameters and responses (P91c · `INT-1`). */

import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateIf,
} from 'class-validator';
import {
  WEBHOOK_DELIVERY_STATUSES,
  WEBHOOK_ENDPOINT_STATUSES,
  WEBHOOK_OWNER_TYPES,
  WEBHOOK_TOPICS,
} from '@jeiger/contracts';

export class WebhookEndpointParamDto {
  @ApiProperty({ format: 'uuid' }) @IsUUID() endpointId!: string;
}

export class BusinessWebhookEndpointParamDto extends WebhookEndpointParamDto {
  @ApiProperty({ format: 'uuid' }) @IsUUID() businessId!: string;
}

export class WebhookDeliveryParamDto extends WebhookEndpointParamDto {
  @ApiProperty({ format: 'uuid' }) @IsUUID() deliveryId!: string;
}

export class BusinessWebhookDeliveryParamDto extends WebhookDeliveryParamDto {
  @ApiProperty({ format: 'uuid' }) @IsUUID() businessId!: string;
}

export class CreateWebhookEndpointDto {
  @ApiProperty({ description: 'An https URL whose host resolves only to public addresses.' })
  @IsString()
  @MaxLength(2_048)
  url!: string;

  @ApiPropertyOptional({ type: String, nullable: true, maxLength: 200 })
  @IsOptional()
  @ValidateIf((_body: unknown, value: unknown) => value !== null)
  @IsString()
  @MaxLength(200)
  description?: string | null;

  @ApiProperty({ enum: WEBHOOK_TOPICS, isArray: true })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(WEBHOOK_TOPICS.length)
  @IsString({ each: true })
  topics!: string[];
}

export class UpdateWebhookEndpointDto {
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(2_048) url?: string;

  @ApiPropertyOptional({ type: String, nullable: true, maxLength: 200 })
  @IsOptional()
  @ValidateIf((_body: unknown, value: unknown) => value !== null)
  @IsString()
  @MaxLength(200)
  description?: string | null;

  @ApiPropertyOptional({ enum: WEBHOOK_TOPICS, isArray: true })
  @IsOptional()
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(WEBHOOK_TOPICS.length)
  @IsString({ each: true })
  topics?: string[];

  @ApiPropertyOptional({
    enum: WEBHOOK_ENDPOINT_STATUSES,
    description: 'Disabled: nothing new is sent and pending deliveries are abandoned.',
  })
  @IsOptional()
  @IsIn(WEBHOOK_ENDPOINT_STATUSES)
  status?: (typeof WEBHOOK_ENDPOINT_STATUSES)[number];
}

export class WebhookDeliveriesQueryDto {
  @ApiPropertyOptional({ enum: WEBHOOK_DELIVERY_STATUSES })
  @IsOptional()
  @IsIn(WEBHOOK_DELIVERY_STATUSES)
  status?: (typeof WEBHOOK_DELIVERY_STATUSES)[number];

  @ApiPropertyOptional({ description: 'The `nextCursor` of the previous page.' })
  @IsOptional()
  @Matches(/^[0-9]{1,20}\.[0-9a-f-]{36}$/u)
  cursor?: string;

  @ApiPropertyOptional({ minimum: 1, maximum: 200 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(200)
  limit?: number;
}

export class AdminWebhookEndpointsQueryDto {
  @ApiPropertyOptional({ enum: WEBHOOK_OWNER_TYPES })
  @IsOptional()
  @IsIn(WEBHOOK_OWNER_TYPES)
  ownerType?: (typeof WEBHOOK_OWNER_TYPES)[number];

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @Transform(({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value))
  @IsUUID()
  businessId?: string;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @Transform(({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value))
  @IsUUID()
  organizationId?: string;
}

/* ------------------------------------------------------------- responses */

export class WebhookEndpointResponse {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ enum: WEBHOOK_OWNER_TYPES }) ownerType!: string;
  @ApiProperty({ type: String, nullable: true, format: 'uuid' }) businessId!: string | null;
  @ApiProperty({ type: String, nullable: true, format: 'uuid' }) organizationId!: string | null;
  @ApiProperty() url!: string;
  @ApiProperty({ type: String, nullable: true }) description!: string | null;
  @ApiProperty({ enum: WEBHOOK_TOPICS, isArray: true }) topics!: string[];
  @ApiProperty({ enum: WEBHOOK_ENDPOINT_STATUSES }) status!: string;
  @ApiProperty({ description: 'The secret’s first characters. Never the secret.' })
  secretHint!: string;
  @ApiProperty({ type: String, nullable: true, format: 'date-time' })
  lastDeliveredAt!: string | null;
  @ApiProperty({ type: String, nullable: true, format: 'date-time' }) lastFailedAt!: string | null;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
  @ApiProperty({ format: 'date-time' }) updatedAt!: string;
}

export class WebhookEndpointWithSecretResponse {
  @ApiProperty({ type: WebhookEndpointResponse }) endpoint!: WebhookEndpointResponse;
  @ApiProperty({
    description:
      'Shown once. Verify `x-jeiger-signature` (`t=<unix>,v1=<hex HMAC-SHA256(secret, "<t>.<body>")>`) with it.',
  })
  secret!: string;
}

export class WebhookDeliveryResponse {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ format: 'uuid' }) endpointId!: string;
  @ApiProperty({ format: 'uuid' }) eventId!: string;
  @ApiProperty({ enum: WEBHOOK_TOPICS }) topic!: string;
  @ApiProperty({ enum: WEBHOOK_DELIVERY_STATUSES }) status!: string;
  @ApiProperty() attempts!: number;
  @ApiProperty({ type: String, nullable: true, format: 'date-time' }) nextAttemptAt!: string | null;
  @ApiProperty({ type: Number, nullable: true }) lastStatusCode!: number | null;
  @ApiProperty({ type: String, nullable: true }) lastErrorCode!: string | null;
  @ApiProperty({ type: String, nullable: true, format: 'date-time' }) deliveredAt!: string | null;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
}

export class WebhookDeliveryPageResponse {
  @ApiProperty({ type: [WebhookDeliveryResponse] }) items!: WebhookDeliveryResponse[];
  @ApiProperty({ type: String, nullable: true }) nextCursor!: string | null;
}

export class WebhookAttemptResponse {
  @ApiProperty() attempt!: number;
  @ApiProperty({ format: 'date-time' }) attemptedAt!: string;
  @ApiProperty({ type: Number, nullable: true }) statusCode!: number | null;
  @ApiProperty({ type: String, nullable: true }) errorCode!: string | null;
  @ApiProperty() durationMs!: number;
}

export class WebhookPayloadResponse {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ format: 'uuid' }) eventId!: string;
  @ApiProperty({ enum: WEBHOOK_TOPICS }) topic!: string;
  @ApiProperty({ format: 'date-time' }) occurredAt!: string;
  @ApiProperty({ format: 'uuid' }) businessId!: string;
  @ApiProperty({ type: 'object', additionalProperties: true }) data!: Record<string, unknown>;
}

export class WebhookDeliveryDetailResponse {
  @ApiProperty({ type: WebhookDeliveryResponse }) delivery!: WebhookDeliveryResponse;
  @ApiProperty({ type: WebhookPayloadResponse }) payload!: WebhookPayloadResponse;
  @ApiProperty({ type: [WebhookAttemptResponse] }) attempts!: WebhookAttemptResponse[];
}

export class WebhookTopicResponse {
  @ApiProperty({ enum: WEBHOOK_TOPICS }) topic!: string;
  @ApiProperty() description!: string;
  @ApiProperty({ type: [String] }) fields!: string[];
}

/* ------------------------------------------------- P101b · organization feeds */

export class OrganizationWebhookEndpointParamDto extends WebhookEndpointParamDto {
  @ApiProperty({ format: 'uuid' }) @IsUUID() organizationId!: string;
}

export class OrganizationWebhookDeliveryParamDto extends WebhookDeliveryParamDto {
  @ApiProperty({ format: 'uuid' }) @IsUUID() organizationId!: string;
}
