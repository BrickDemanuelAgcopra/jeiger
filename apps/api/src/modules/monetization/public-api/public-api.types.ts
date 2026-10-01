/**
 * The public API's rows, as the store answers them, and the narrow Redis port
 * its gateway and meter depend on (CLAUDE.md, data layer: a service depends on
 * the commands it uses, so a unit test supplies a small fake).
 */

import type {
  ApiAbuseKind,
  ApiApplicationStatus,
  ApiBillingStatus,
  ApiOwnerType,
  ApiInvoiceStatus,
  ApiCredentialStatus,
  ApiPlanFields,
  ApiPlanStatus,
  ApiUsageMonthStatus,
  CurrencyCode,
  PublicApiResource,
  PublicApiScope,
} from '@jeiger/contracts';

/**
 * P100h · who holds an application: a business listing, or a Pro Network (PRD
 * §12 q922; ADR-138). Every owner-keyed row carries both ids, exactly one set.
 */
export interface ApiOwner {
  readonly type: ApiOwnerType;
  readonly id: string;
}

/** The two id columns an owner-keyed row carries, exactly one set. */
export interface ApiOwnerIds {
  readonly businessId: string | null;
  readonly networkId: string | null;
}

export interface ApiPlanRow {
  readonly id: string;
  readonly slug: string;
  readonly name: string;
  readonly description: string | null;
  readonly status: ApiPlanStatus;
  readonly includedCallsPerMonth: number;
  readonly rateLimitPerMinute: number;
  readonly scopes: readonly PublicApiScope[];
  readonly fields: ApiPlanFields;
  readonly priceMinor: number;
  readonly currency: CurrencyCode;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export interface ApiApplicationRow extends ApiOwnerIds {
  readonly id: string;
  readonly apiPlanId: string;
  readonly name: string;
  readonly description: string | null;
  readonly status: ApiApplicationStatus;
  readonly suspendedReason: string | null;
  readonly suspendedAt: Date | null;
  /** P91b · `past_due` while a failed invoice is unpaid; the gateway answers 402. */
  readonly billingStatus: ApiBillingStatus;
  readonly apiVersion: string;
  readonly createdBy: string | null;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export interface ApiKeyRow {
  readonly id: string;
  readonly applicationId: string;
  readonly name: string;
  readonly prefix: string;
  readonly scopes: readonly PublicApiScope[];
  readonly allowedCidrs: readonly string[];
  readonly status: ApiCredentialStatus;
  readonly lastUsedAt: Date | null;
  readonly createdBy: string | null;
  readonly createdAt: Date;
  readonly revokedAt: Date | null;
}

export interface ApiOauthClientRow {
  readonly id: string;
  readonly applicationId: string;
  readonly name: string;
  readonly clientId: string;
  readonly secretHash: string;
  readonly scopes: readonly PublicApiScope[];
  readonly status: ApiCredentialStatus;
  readonly createdBy: string | null;
  readonly createdAt: Date;
  readonly revokedAt: Date | null;
}

export interface ApiUsageDailyRow {
  readonly applicationId: string;
  readonly day: string;
  readonly resource: PublicApiResource;
  readonly calls: number;
}

export interface ApiUsageMonthlyRow {
  readonly applicationId: string;
  readonly month: string;
  readonly apiPlanId: string;
  readonly includedCalls: number;
  readonly calls: number;
  readonly overageCalls: number;
  readonly overageAmountMinor: number;
  readonly currency: CurrencyCode;
  readonly feeScheduleId: string | null;
  readonly status: ApiUsageMonthStatus;
  readonly computedAt: Date;
  readonly closedAt: Date | null;
}

/** P91b · who pays for a business's (P100h: or a network's) API use. */
export interface ApiBillingAccountRow extends ApiOwnerIds {
  readonly billingUserId: string | null;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

/** P91b · one closed application-month, its terms fixed when it was raised. */
export interface ApiInvoiceRow extends ApiOwnerIds {
  readonly id: string;
  readonly applicationId: string;
  readonly month: string;
  readonly apiPlanId: string;
  readonly planPriceMinor: number;
  readonly overageCalls: number;
  readonly overageAmountMinor: number;
  readonly amountMinor: number;
  readonly currency: CurrencyCode;
  readonly billingUserId: string | null;
  readonly status: ApiInvoiceStatus;
  readonly attempts: number;
  readonly transactionId: string | null;
  readonly lastError: string | null;
  readonly paidAt: Date | null;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

/** P91b · a detector's finding, recorded before it is filed. */
export interface ApiAbuseDetectionRow extends ApiOwnerIds {
  readonly id: string;
  readonly applicationId: string;
  readonly day: string;
  readonly kind: ApiAbuseKind;
  readonly observed: number;
  readonly threshold: number;
  readonly caseId: string | null;
  readonly createdAt: Date;
}

/** Who is calling: the credential, its application and its tier, read in one query. */
export interface ApiCaller {
  readonly application: ApiApplicationRow;
  readonly plan: ApiPlanRow;
  /** The scopes the credential carries, narrowed to what the tier still sells. */
  readonly scopes: readonly PublicApiScope[];
  readonly credential:
    | { readonly kind: 'key'; readonly id: string; readonly lastUsedAt: Date | null }
    | { readonly kind: 'oauth'; readonly id: string };
}

/** The Redis commands the gateway, the meter and the token store use. */
export interface PublicApiRedis {
  incr(key: string): Promise<number>;
  expire(key: string, seconds: number): Promise<number>;
  get(key: string): Promise<string | null>;
  set(key: string, value: string, secondsToken: 'EX', seconds: number): Promise<'OK' | null>;
  del(...keys: string[]): Promise<number>;
  hincrby(key: string, field: string, increment: number): Promise<number>;
  hgetall(key: string): Promise<Record<string, string>>;
  sadd(key: string, ...members: string[]): Promise<number>;
  spop(key: string, count: number): Promise<string[]>;
}
