import 'server-only';

/**
 * A business's public-API and webhook set-up, read for the Developer portal
 * (P93c · `INT-1`, `MON-3`; P91a/b/c's routes, first called here).
 *
 * Every read is **parsed with the contracts wire schema** (P51) through
 * `readApi(path, schema)`, so a shape this console does not recognise is the
 * `unavailable` panel rather than a half-drawn one. Every route asks
 * `permission.developer.manage` at the business except the invoices, which ask
 * `permission.billing.manage` — a page reading both gets a `forbidden` for the
 * half it may not see and says so.
 *
 * No read here ever carries a secret: the list and detail routes answer a
 * prefix or a hint, and the one moment a secret exists on this surface is the
 * create or rotate action's own answer.
 */

import {
  ApiApplicationSchema,
  ApiBillingAccountSchema,
  ApiInvoiceListSchema,
  ApiKeySchema,
  ApiOauthClientSchema,
  ApiUsageReportSchema,
  DeveloperRulesSchema,
  PublicApiPlanSchema,
  WebhookDeliveryDetailSchema,
  WebhookDeliveryPageSchema,
  WebhookEndpointSchema,
  WebhookTopicViewSchema,
  type ApiApplication,
  type ApiBillingAccount,
  type ApiInvoice,
  type ApiKey,
  type ApiOauthClient,
  type ApiUsageReport,
  type DeveloperRules,
  type PublicApiPlan,
  type WebhookDeliveryDetail,
  type WebhookDeliveryPage,
  type WebhookEndpoint,
  type WebhookTopicView,
} from '@jeiger/contracts';
import { z } from 'zod';

import { apiFetch } from '@/lib/server/api-client';
import { queryString, readApi, type ReadResult } from '@/lib/server/read';

const base = (businessId: string): string =>
  `/businesses/${encodeURIComponent(businessId)}/developer`;
const app = (businessId: string, applicationId: string): string =>
  `${base(businessId)}/applications/${encodeURIComponent(applicationId)}`;
const hook = (businessId: string, endpointId: string): string =>
  `${base(businessId)}/webhooks/${encodeURIComponent(endpointId)}`;

export async function developerRules(businessId: string): Promise<ReadResult<DeveloperRules>> {
  return readApi(`${base(businessId)}/rules`, DeveloperRulesSchema);
}

export async function plansOnSale(
  businessId: string,
): Promise<ReadResult<readonly PublicApiPlan[]>> {
  return readApi(`${base(businessId)}/plans`, z.array(PublicApiPlanSchema));
}

export async function applications(
  businessId: string,
): Promise<ReadResult<readonly ApiApplication[]>> {
  return readApi(`${base(businessId)}/applications`, z.array(ApiApplicationSchema));
}

/**
 * One application. The API has no single-application read, so this is the
 * list filtered — the list is capped by `public_api.applications_max_per_business`,
 * so it is small, and a second route would be a second definition of "this
 * business's application".
 */
export async function application(
  businessId: string,
  applicationId: string,
): Promise<ReadResult<ApiApplication>> {
  const read = await applications(businessId);
  if (!read.ok) return read;
  const found = read.data.find((entry) => entry.id === applicationId);
  return found === undefined ? { ok: false, reason: 'not_found' } : { ok: true, data: found };
}

export async function applicationKeys(
  businessId: string,
  applicationId: string,
): Promise<ReadResult<readonly ApiKey[]>> {
  return readApi(`${app(businessId, applicationId)}/keys`, z.array(ApiKeySchema));
}

export async function applicationClients(
  businessId: string,
  applicationId: string,
): Promise<ReadResult<readonly ApiOauthClient[]>> {
  return readApi(`${app(businessId, applicationId)}/oauth-clients`, z.array(ApiOauthClientSchema));
}

export async function applicationUsage(
  businessId: string,
  applicationId: string,
  month: string,
): Promise<ReadResult<ApiUsageReport>> {
  return readApi(
    `${app(businessId, applicationId)}/usage${queryString({ month })}`,
    ApiUsageReportSchema,
  );
}

export async function apiBilling(businessId: string): Promise<ReadResult<ApiBillingAccount>> {
  return readApi(`${base(businessId)}/billing`, ApiBillingAccountSchema);
}

export async function apiInvoices(businessId: string): Promise<ReadResult<readonly ApiInvoice[]>> {
  const read = await readApi(`${base(businessId)}/invoices`, ApiInvoiceListSchema);
  return read.ok ? { ok: true, data: read.data.items } : read;
}

export async function webhookTopics(
  businessId: string,
): Promise<ReadResult<readonly WebhookTopicView[]>> {
  return readApi(`${base(businessId)}/webhook-topics`, z.array(WebhookTopicViewSchema));
}

export async function webhooks(
  businessId: string,
): Promise<ReadResult<readonly WebhookEndpoint[]>> {
  return readApi(`${base(businessId)}/webhooks`, z.array(WebhookEndpointSchema));
}

/** One endpoint — the list filtered, for the reason {@link application} gives. */
export async function webhook(
  businessId: string,
  endpointId: string,
): Promise<ReadResult<WebhookEndpoint>> {
  const read = await webhooks(businessId);
  if (!read.ok) return read;
  const found = read.data.find((entry) => entry.id === endpointId);
  return found === undefined ? { ok: false, reason: 'not_found' } : { ok: true, data: found };
}

export async function webhookDeliveries(
  businessId: string,
  endpointId: string,
  filter: { readonly status?: string | undefined; readonly cursor?: string | undefined },
): Promise<ReadResult<WebhookDeliveryPage>> {
  return readApi(
    `${hook(businessId, endpointId)}/deliveries${queryString({ status: filter.status, cursor: filter.cursor })}`,
    WebhookDeliveryPageSchema,
  );
}

export async function webhookDelivery(
  businessId: string,
  endpointId: string,
  deliveryId: string,
): Promise<ReadResult<WebhookDeliveryDetail>> {
  return readApi(
    `${hook(businessId, endpointId)}/deliveries/${encodeURIComponent(deliveryId)}`,
    WebhookDeliveryDetailSchema,
  );
}

/**
 * A tier's OpenAPI document — a **public** read (`GET /developer/api-plans/:slug/openapi.json`,
 * no credential), relayed by this app's own route because the API's address is
 * internal here. `undefined` for a slug no tier on sale has.
 */
export async function planDocument(slug: string): Promise<Record<string, unknown> | undefined> {
  try {
    return await apiFetch<Record<string, unknown>>({
      path: `/developer/api-plans/${encodeURIComponent(slug)}/openapi.json`,
    });
  } catch {
    return undefined;
  }
}
