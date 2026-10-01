/** Rows → the `@jeiger/contracts` wire shapes. No secret or hash ever crosses this line. */

import type {
  ApiAbuseDetection,
  ApiApplication,
  ApiInvoice,
  ApiKey,
  ApiOauthClient,
  ApiPlan,
  ApiUsageMonth,
  PublicApiPlan,
} from '@jeiger/contracts';

import type {
  ApiAbuseDetectionRow,
  ApiApplicationRow,
  ApiInvoiceRow,
  ApiKeyRow,
  ApiOauthClientRow,
  ApiPlanRow,
  ApiUsageMonthlyRow,
} from './public-api.types.js';
import { wireOwner } from './public-api.owner.js';

export function toApiPlan(row: ApiPlanRow): ApiPlan {
  return {
    ...toPublicApiPlan(row),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export function toPublicApiPlan(row: ApiPlanRow): PublicApiPlan {
  return {
    id: row.id,
    slug: row.slug,
    name: row.name,
    description: row.description,
    status: row.status,
    includedCallsPerMonth: row.includedCallsPerMonth,
    rateLimitPerMinute: row.rateLimitPerMinute,
    scopes: [...row.scopes],
    fields: row.fields,
    priceMinor: row.priceMinor,
    currency: row.currency,
  };
}

export function toApiApplication(row: ApiApplicationRow): ApiApplication {
  return {
    id: row.id,
    ...wireOwner(row),
    name: row.name,
    description: row.description,
    status: row.status,
    suspendedReason: row.suspendedReason,
    billingStatus: row.billingStatus,
    apiPlanId: row.apiPlanId,
    apiVersion: row.apiVersion,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export function toApiKey(row: ApiKeyRow): ApiKey {
  return {
    id: row.id,
    applicationId: row.applicationId,
    name: row.name,
    prefix: row.prefix,
    scopes: [...row.scopes],
    allowedCidrs: [...row.allowedCidrs],
    status: row.status,
    lastUsedAt: row.lastUsedAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
    revokedAt: row.revokedAt?.toISOString() ?? null,
  };
}

export function toApiOauthClient(row: ApiOauthClientRow): ApiOauthClient {
  return {
    id: row.id,
    applicationId: row.applicationId,
    name: row.name,
    clientId: row.clientId,
    scopes: [...row.scopes],
    status: row.status,
    createdAt: row.createdAt.toISOString(),
    revokedAt: row.revokedAt?.toISOString() ?? null,
  };
}

export function toApiUsageMonth(row: ApiUsageMonthlyRow): ApiUsageMonth {
  return {
    applicationId: row.applicationId,
    month: row.month,
    apiPlanId: row.apiPlanId,
    includedCalls: row.includedCalls,
    calls: row.calls,
    overageCalls: row.overageCalls,
    overageAmountMinor: row.overageAmountMinor,
    currency: row.currency,
    feeScheduleId: row.feeScheduleId,
    status: row.status,
    computedAt: row.computedAt.toISOString(),
  };
}

export function toApiInvoice(row: ApiInvoiceRow): ApiInvoice {
  return {
    id: row.id,
    applicationId: row.applicationId,
    ...wireOwner(row),
    month: row.month,
    apiPlanId: row.apiPlanId,
    planPriceMinor: row.planPriceMinor,
    overageCalls: row.overageCalls,
    overageAmountMinor: row.overageAmountMinor,
    amountMinor: row.amountMinor,
    currency: row.currency,
    status: row.status,
    attempts: row.attempts,
    lastError: row.lastError,
    createdAt: row.createdAt.toISOString(),
    paidAt: row.paidAt?.toISOString() ?? null,
  };
}

export function toApiAbuseDetection(row: ApiAbuseDetectionRow): ApiAbuseDetection {
  return {
    id: row.id,
    applicationId: row.applicationId,
    ...wireOwner(row),
    day: row.day,
    kind: row.kind,
    observed: row.observed,
    threshold: row.threshold,
    caseId: row.caseId,
    createdAt: row.createdAt.toISOString(),
  };
}
