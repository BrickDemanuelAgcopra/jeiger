/**
 * The public API's request and response classes.
 *
 * Bodies are checked here for shape (`whitelist` + `forbidNonWhitelisted`) and
 * again by the contracts schema in the service where a rule spans fields — a
 * tier's `fields` must name catalogued fields per resource, which is one
 * `superRefine` in `ApiPlanFieldsSchema` rather than a decorator per resource.
 */

import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsIn,
  IsInt,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
import {
  API_ABUSE_KINDS,
  API_APPLICATION_STATUSES,
  API_BILLING_STATUSES,
  API_CREDENTIAL_STATUSES,
  API_INVOICE_STATUSES,
  API_OWNER_TYPES,
  API_PLAN_STATUSES,
  API_USAGE_MONTH_STATUSES,
  DENY_REASONS,
  PUBLIC_API_RESOURCES,
  PUBLIC_API_SCOPES,
  type ApiApplicationStatus,
  type ApiInvoiceStatus,
  type ApiPlanFields,
  type ApiPlanStatus,
  type PublicApiScope,
} from '@jeiger/contracts';

const MONTH_PATTERN = /^\d{4}-(0[1-9]|1[0-2])$/u;
const CIDR_PATTERN = /^[0-9A-Fa-f:.]+\/\d{1,3}$/u;

/* ------------------------------------------------------------------- params */

export class ApiPlanIdParamDto {
  @ApiProperty({ format: 'uuid' }) @IsUUID() planId!: string;
}

export class ApiPlanSlugParamDto {
  @ApiProperty({ example: 'base' })
  @IsString()
  @Matches(/^[a-z][a-z0-9_]{1,40}$/u)
  slug!: string;
}

export class ApiApplicationParamDto {
  @ApiProperty({ format: 'uuid' }) @IsUUID() businessId!: string;
  @ApiProperty({ format: 'uuid' }) @IsUUID() applicationId!: string;
}

export class ApiCredentialParamDto extends ApiApplicationParamDto {
  @ApiProperty({ format: 'uuid' }) @IsUUID() credentialId!: string;
}

/** P100h · `/networks/:networkId/developer/applications/:applicationId…` (q922). */
export class NetworkApiApplicationParamDto {
  @ApiProperty({ format: 'uuid' }) @IsUUID() networkId!: string;
  @ApiProperty({ format: 'uuid' }) @IsUUID() applicationId!: string;
}

export class NetworkApiCredentialParamDto extends NetworkApiApplicationParamDto {
  @ApiProperty({ format: 'uuid' }) @IsUUID() credentialId!: string;
}

/** P100h · `POST /networks/:networkId/developer/invoices/:invoiceId/pay`. */
export class NetworkApiInvoiceParamDto {
  @ApiProperty({ format: 'uuid' }) @IsUUID() networkId!: string;
  @ApiProperty({ format: 'uuid' }) @IsUUID() invoiceId!: string;
}

export class AdminApiApplicationParamDto {
  @ApiProperty({ format: 'uuid' }) @IsUUID() applicationId!: string;
}

export class AdminApiCredentialParamDto {
  @ApiProperty({ format: 'uuid' }) @IsUUID() credentialId!: string;
}

export class PublicRecordParamDto {
  @ApiProperty({ format: 'uuid' }) @IsUUID() id!: string;
}

/* ------------------------------------------------------------------ queries */

export class PublicListQueryDto {
  @ApiPropertyOptional({ description: 'The `nextCursor` of the previous page.' })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  cursor?: string;

  @ApiPropertyOptional({
    minimum: 1,
    maximum: 500,
    description: 'Capped at `public_api.page_size_max`.',
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(500)
  limit?: number;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  categoryId?: string;
}

export class PublicPlacesQueryDto extends PublicListQueryDto {
  @ApiPropertyOptional({ format: 'uuid', description: 'A geo location (city, neighbourhood…).' })
  @IsOptional()
  @IsUUID()
  locationId?: string;
}

export class PublicEventsQueryDto extends PublicPlacesQueryDto {}

export class PublicProductsQueryDto extends PublicListQueryDto {
  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  businessId?: string;
}

export class PublicLeadsQueryDto {
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(200) cursor?: string;

  @ApiPropertyOptional({ minimum: 1, maximum: 500 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(500)
  limit?: number;
}

export class ApiUsageQueryDto {
  @ApiPropertyOptional({ example: '2026-09', description: 'UTC month; this month when omitted.' })
  @IsOptional()
  @Matches(MONTH_PATTERN)
  month?: string;
}

export class AdminApiPlansQueryDto {
  @ApiPropertyOptional({ enum: API_PLAN_STATUSES })
  @IsOptional()
  @IsIn(API_PLAN_STATUSES)
  status?: ApiPlanStatus;
}

export class AdminApiApplicationsQueryDto {
  @ApiPropertyOptional({ format: 'uuid' }) @IsOptional() @IsUUID() businessId?: string;

  @ApiPropertyOptional({ format: 'uuid', description: 'P100h · a Pro Network’s only.' })
  @IsOptional()
  @IsUUID()
  networkId?: string;

  @ApiPropertyOptional({ enum: API_APPLICATION_STATUSES })
  @IsOptional()
  @IsIn(API_APPLICATION_STATUSES)
  status?: ApiApplicationStatus;

  @ApiPropertyOptional({ minimum: 1, maximum: 100 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;

  @ApiPropertyOptional({ minimum: 0 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  offset?: number;
}

/** P91b · `GET /admin/api/invoices`. */
export class AdminApiInvoicesQueryDto {
  @ApiPropertyOptional({ format: 'uuid' }) @IsOptional() @IsUUID() businessId?: string;

  @ApiPropertyOptional({ format: 'uuid', description: 'P100h · a Pro Network’s only.' })
  @IsOptional()
  @IsUUID()
  networkId?: string;

  @ApiPropertyOptional({ enum: API_INVOICE_STATUSES })
  @IsOptional()
  @IsIn(API_INVOICE_STATUSES)
  status?: ApiInvoiceStatus;

  @ApiPropertyOptional({ minimum: 1, maximum: 100 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;

  @ApiPropertyOptional({ minimum: 0 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  offset?: number;
}

/** P91b · `GET /admin/api/detections`. */
export class AdminApiDetectionsQueryDto {
  @ApiPropertyOptional({ format: 'uuid' }) @IsOptional() @IsUUID() applicationId?: string;

  @ApiPropertyOptional({ minimum: 1, maximum: 100 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;

  @ApiPropertyOptional({ minimum: 0 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  offset?: number;
}

/** P91b · `POST …/developer/invoices/:invoiceId/pay`. */
export class ApiInvoiceParamDto {
  @ApiProperty({ format: 'uuid' }) @IsUUID() businessId!: string;
  @ApiProperty({ format: 'uuid' }) @IsUUID() invoiceId!: string;
}

/* ------------------------------------------------------------------- bodies */

/** P91b · paying a failed invoice by hand. Omit the method to confirm with Stripe Elements. */
export class ApiPayInvoiceBodyDto {
  @ApiPropertyOptional({ format: 'uuid', description: 'One of the caller’s own saved methods.' })
  @IsOptional()
  @IsUUID()
  paymentMethodId?: string;
}

export class ApiPlanBodyDto {
  @ApiProperty({ example: 'base' }) @IsString() @Matches(/^[a-z][a-z0-9_]{1,40}$/u) slug!: string;
  @ApiProperty() @IsString() @MinLength(1) @MaxLength(80) name!: string;

  @ApiProperty({ type: String, nullable: true })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  description!: string | null;

  @ApiProperty({ minimum: 0 }) @IsInt() @Min(0) @Max(1_000_000_000) includedCallsPerMonth!: number;
  @ApiProperty({ minimum: 1 }) @IsInt() @Min(1) @Max(100_000) rateLimitPerMinute!: number;

  @ApiProperty({ enum: PUBLIC_API_SCOPES, isArray: true })
  @IsArray()
  @ArrayMaxSize(PUBLIC_API_SCOPES.length)
  @IsIn(PUBLIC_API_SCOPES, { each: true })
  scopes!: PublicApiScope[];

  @ApiProperty({
    type: 'object',
    additionalProperties: { type: 'array', items: { type: 'string' } },
    description: `Fields per resource (${PUBLIC_API_RESOURCES.join(', ')}); a resource absent is not sold.`,
  })
  @IsObject()
  fields!: ApiPlanFields;

  @ApiProperty({ minimum: 0, description: 'Monthly price in minor units.' })
  @IsInt()
  @Min(0)
  priceMinor!: number;
  @ApiProperty({ example: 'USD' }) @IsString() @Matches(/^[A-Z]{3}$/u) currency!: string;
}

export class ApiPlanStatusBodyDto {
  @ApiProperty({ enum: API_PLAN_STATUSES }) @IsIn(API_PLAN_STATUSES) status!: ApiPlanStatus;
}

export class ApiApplicationBodyDto {
  @ApiProperty() @IsString() @MinLength(1) @MaxLength(80) name!: string;

  @ApiProperty({ type: String, nullable: true })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  description!: string | null;

  @ApiProperty({ format: 'uuid' }) @IsUUID() apiPlanId!: string;
  @ApiProperty({ example: '1' }) @IsString() @MinLength(1) @MaxLength(10) apiVersion!: string;
}

export class ApiKeyBodyDto {
  @ApiProperty() @IsString() @MinLength(1) @MaxLength(80) name!: string;

  @ApiProperty({ enum: PUBLIC_API_SCOPES, isArray: true })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(PUBLIC_API_SCOPES.length)
  @IsIn(PUBLIC_API_SCOPES, { each: true })
  scopes!: PublicApiScope[];

  @ApiProperty({
    type: [String],
    example: ['203.0.113.0/24'],
    description: 'Addresses the key may be used from, as CIDR ranges. Empty admits any.',
  })
  @IsArray()
  @ArrayMaxSize(50)
  @Matches(CIDR_PATTERN, { each: true })
  allowedCidrs!: string[];
}

export class ApiOauthClientBodyDto {
  @ApiProperty() @IsString() @MinLength(1) @MaxLength(80) name!: string;

  @ApiProperty({ enum: PUBLIC_API_SCOPES, isArray: true })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(PUBLIC_API_SCOPES.length)
  @IsIn(PUBLIC_API_SCOPES, { each: true })
  scopes!: PublicApiScope[];
}

export class ApiSuspendBodyDto {
  @ApiProperty({ description: 'Why — shown to the business on its portal.' })
  @IsString()
  @MinLength(3)
  @MaxLength(500)
  reason!: string;
}

/**
 * RFC 6749 §4.4.2, snake_case because that is the wire format every OAuth
 * library sends (form-encoded or JSON). The client may authenticate in the body
 * or with HTTP Basic, so the credentials are optional here and required by the
 * controller.
 */
export class OauthTokenBodyDto {
  @ApiProperty({ enum: ['client_credentials'] })
  @IsIn(['client_credentials'])
  grant_type!: 'client_credentials';

  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(100) client_id?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(100) client_secret?: string;

  @ApiPropertyOptional({ example: 'places:read events:read' })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  scope?: string;
}

/* ---------------------------------------------------------------- responses */

export class ApiPlanResponse {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() slug!: string;
  @ApiProperty() name!: string;
  @ApiProperty({ type: String, nullable: true }) description!: string | null;
  @ApiProperty({ enum: API_PLAN_STATUSES }) status!: string;
  @ApiProperty() includedCallsPerMonth!: number;
  @ApiProperty() rateLimitPerMinute!: number;
  @ApiProperty({ enum: PUBLIC_API_SCOPES, isArray: true }) scopes!: string[];
  @ApiProperty({
    type: 'object',
    additionalProperties: { type: 'array', items: { type: 'string' } },
  })
  fields!: Record<string, string[]>;
  @ApiProperty() priceMinor!: number;
  @ApiProperty() currency!: string;
}

export class AdminApiPlanResponse extends ApiPlanResponse {
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
  @ApiProperty({ format: 'date-time' }) updatedAt!: string;
}

export class ApiApplicationResponse {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ enum: API_OWNER_TYPES }) ownerType!: string;
  @ApiProperty({ type: String, format: 'uuid', nullable: true }) businessId!: string | null;
  @ApiProperty({ type: String, format: 'uuid', nullable: true }) networkId!: string | null;
  @ApiProperty() name!: string;
  @ApiProperty({ type: String, nullable: true }) description!: string | null;
  @ApiProperty({ enum: API_APPLICATION_STATUSES }) status!: string;
  @ApiProperty({ type: String, nullable: true }) suspendedReason!: string | null;
  @ApiProperty({ enum: API_BILLING_STATUSES }) billingStatus!: string;
  @ApiProperty({ format: 'uuid' }) apiPlanId!: string;
  @ApiProperty() apiVersion!: string;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
  @ApiProperty({ format: 'date-time' }) updatedAt!: string;
}

/** P91b. */
export class ApiInvoiceResponse {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ format: 'uuid' }) applicationId!: string;
  @ApiProperty({ enum: API_OWNER_TYPES }) ownerType!: string;
  @ApiProperty({ type: String, format: 'uuid', nullable: true }) businessId!: string | null;
  @ApiProperty({ type: String, format: 'uuid', nullable: true }) networkId!: string | null;
  @ApiProperty({ example: '2026-08' }) month!: string;
  @ApiProperty({ format: 'uuid' }) apiPlanId!: string;
  @ApiProperty() planPriceMinor!: number;
  @ApiProperty() overageCalls!: number;
  @ApiProperty() overageAmountMinor!: number;
  @ApiProperty() amountMinor!: number;
  @ApiProperty({ example: 'EUR' }) currency!: string;
  @ApiProperty({ enum: API_INVOICE_STATUSES }) status!: string;
  @ApiProperty() attempts!: number;
  @ApiProperty({ type: String, nullable: true }) lastError!: string | null;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) paidAt!: string | null;
}

export class ApiInvoiceListResponse {
  @ApiProperty({ type: [ApiInvoiceResponse] }) items!: ApiInvoiceResponse[];
}

export class AdminApiInvoiceListResponse extends ApiInvoiceListResponse {
  @ApiProperty() total!: number;
}

export class ApiBillingAccountResponse {
  @ApiProperty({ enum: API_OWNER_TYPES }) ownerType!: string;
  @ApiProperty({ type: String, format: 'uuid', nullable: true }) businessId!: string | null;
  @ApiProperty({ type: String, format: 'uuid', nullable: true }) networkId!: string | null;
  @ApiProperty({ type: String, format: 'uuid', nullable: true }) billingUserId!: string | null;
  @ApiProperty() hasPaymentMethod!: boolean;
  @ApiProperty({ type: [String] }) pastDueApplicationIds!: string[];
}

export class DeveloperAccessResponse {
  @ApiProperty() allowed!: boolean;
  @ApiProperty({ type: String, enum: DENY_REASONS, nullable: true }) reason!: string | null;
  @ApiProperty({ type: String, nullable: true, description: 'A plan id, never a page.' })
  upgradePath!: string | null;
}

export class DeveloperRulesResponse {
  @ApiProperty({ type: DeveloperAccessResponse }) access!: DeveloperAccessResponse;
  @ApiProperty({ type: [String] }) supportedVersions!: string[];
  @ApiProperty({ type: [String] }) deprecatedVersions!: string[];
  @ApiProperty() applicationsMax!: number;
  @ApiProperty() credentialsMaxPerApplication!: number;
}

export class ApiInvoicePaymentResponse {
  @ApiProperty({ format: 'uuid' }) transactionId!: string;
  @ApiProperty({ enum: ['pending', 'requires_action', 'succeeded', 'cancelled'] }) status!: string;
  @ApiProperty({ type: String, nullable: true }) clientSecret!: string | null;
}

export class ApiAbuseDetectionResponse {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ format: 'uuid' }) applicationId!: string;
  @ApiProperty({ enum: API_OWNER_TYPES }) ownerType!: string;
  @ApiProperty({ type: String, format: 'uuid', nullable: true }) businessId!: string | null;
  @ApiProperty({ type: String, format: 'uuid', nullable: true }) networkId!: string | null;
  @ApiProperty({ format: 'date' }) day!: string;
  @ApiProperty({ enum: API_ABUSE_KINDS }) kind!: string;
  @ApiProperty() observed!: number;
  @ApiProperty() threshold!: number;
  @ApiProperty({ type: String, format: 'uuid', nullable: true }) caseId!: string | null;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
}

export class AdminApiDetectionListResponse {
  @ApiProperty({ type: [ApiAbuseDetectionResponse] }) items!: ApiAbuseDetectionResponse[];
  @ApiProperty() total!: number;
}

export class AdminApiApplicationListResponse {
  @ApiProperty({ type: [ApiApplicationResponse] }) items!: ApiApplicationResponse[];
  @ApiProperty() total!: number;
}

export class ApiKeyResponse {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ format: 'uuid' }) applicationId!: string;
  @ApiProperty() name!: string;
  @ApiProperty({ description: 'The first characters of the secret, for recognising it.' })
  prefix!: string;
  @ApiProperty({ enum: PUBLIC_API_SCOPES, isArray: true }) scopes!: string[];
  @ApiProperty({ type: [String] }) allowedCidrs!: string[];
  @ApiProperty({ enum: API_CREDENTIAL_STATUSES }) status!: string;
  @ApiProperty({ type: String, nullable: true, format: 'date-time' }) lastUsedAt!: string | null;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
  @ApiProperty({ type: String, nullable: true, format: 'date-time' }) revokedAt!: string | null;
}

export class ApiKeyCreatedResponse {
  @ApiProperty({ type: ApiKeyResponse }) key!: ApiKeyResponse;
  @ApiProperty({ description: 'Shown once. Only its hash is kept.' }) secret!: string;
}

export class ApiOauthClientResponse {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ format: 'uuid' }) applicationId!: string;
  @ApiProperty() name!: string;
  @ApiProperty() clientId!: string;
  @ApiProperty({ enum: PUBLIC_API_SCOPES, isArray: true }) scopes!: string[];
  @ApiProperty({ enum: API_CREDENTIAL_STATUSES }) status!: string;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
  @ApiProperty({ type: String, nullable: true, format: 'date-time' }) revokedAt!: string | null;
}

export class ApiOauthClientCreatedResponse {
  @ApiProperty({ type: ApiOauthClientResponse }) client!: ApiOauthClientResponse;
  @ApiProperty({ description: 'Shown once. Only its hash is kept.' }) clientSecret!: string;
}

export class ApiTokenResponseDto {
  @ApiProperty() access_token!: string;
  @ApiProperty({ enum: ['Bearer'] }) token_type!: string;
  @ApiProperty() expires_in!: number;
  @ApiProperty({ example: 'places:read events:read' }) scope!: string;
}

class ApiUsageDayResponse {
  @ApiProperty({ example: '2026-09-01' }) day!: string;
  @ApiProperty({ enum: PUBLIC_API_RESOURCES }) resource!: string;
  @ApiProperty() calls!: number;
}

export class ApiUsageMonthResponse {
  @ApiProperty({ format: 'uuid' }) applicationId!: string;
  @ApiProperty({ example: '2026-09' }) month!: string;
  @ApiProperty({ format: 'uuid' }) apiPlanId!: string;
  @ApiProperty() includedCalls!: number;
  @ApiProperty() calls!: number;
  @ApiProperty() overageCalls!: number;
  @ApiProperty() overageAmountMinor!: number;
  @ApiProperty() currency!: string;
  @ApiProperty({ type: String, nullable: true, format: 'uuid' }) feeScheduleId!: string | null;
  @ApiProperty({ enum: API_USAGE_MONTH_STATUSES }) status!: string;
  @ApiProperty({ format: 'date-time' }) computedAt!: string;
}

export class ApiUsageReportResponse {
  @ApiProperty({ format: 'uuid' }) applicationId!: string;
  @ApiProperty({ example: '2026-09' }) month!: string;
  @ApiProperty({ type: [ApiUsageDayResponse] }) days!: ApiUsageDayResponse[];
  @ApiProperty({ type: ApiUsageMonthResponse, nullable: true })
  totals!: ApiUsageMonthResponse | null;
}

/** A page of masked records. Each record's properties depend on the tier: see its OpenAPI document. */
export class PublicRecordPageResponse {
  @ApiProperty({ type: 'array', items: { type: 'object', additionalProperties: true } })
  items!: Record<string, unknown>[];
  @ApiProperty({ type: String, nullable: true }) nextCursor!: string | null;
}

export class PublicRecordResponse {
  @ApiProperty({ format: 'uuid' }) id!: string;
}
