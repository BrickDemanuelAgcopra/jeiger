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
 *
 * The applications, tiers, standing and invoices are read for either owner
 * (P100i): a listing's under `/businesses/:id/developer`, a Pro Network's under
 * `/networks/:id/developer` (P100h, every route `permission.network.manage`).
 * Webhooks are a listing's and an organization's (its data feeds, P101h).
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

import type { DeveloperOwner } from '@/lib/developer-nav';
import { developerApiBase } from '@/lib/developer-form';
import { webhookApiBase, type WebhookOwner } from '@/lib/webhook-owner';
import { apiFetch } from '@/lib/server/api-client';
import { queryString, readApi, type ReadResult } from '@/lib/server/read';

const base = developerApiBase;
const app = (owner: DeveloperOwner, applicationId: string): string =>
  `${base(owner)}/applications/${encodeURIComponent(applicationId)}`;
const hook = (owner: WebhookOwner, endpointId: string): string =>
  `${webhookApiBase(owner)}/webhooks/${encodeURIComponent(endpointId)}`;

export async function developerRules(owner: DeveloperOwner): Promise<ReadResult<DeveloperRules>> {
  return readApi(`${base(owner)}/rules`, DeveloperRulesSchema);
}

export async function plansOnSale(
  owner: DeveloperOwner,
): Promise<ReadResult<readonly PublicApiPlan[]>> {
  return readApi(`${base(owner)}/plans`, z.array(PublicApiPlanSchema));
}

export async function applications(
  owner: DeveloperOwner,
): Promise<ReadResult<readonly ApiApplication[]>> {
  return readApi(`${base(owner)}/applications`, z.array(ApiApplicationSchema));
}

/**
 * One application. The API has no single-application read, so this is the
 * list filtered — the list is capped by `public_api.applications_max_per_business`
 * (per owner, a network's too), so it is small, and a second route would be a
 * second definition of "this owner's application".
 */
export async function application(
  owner: DeveloperOwner,
  applicationId: string,
): Promise<ReadResult<ApiApplication>> {
  const read = await applications(owner);
  if (!read.ok) return read;
  const found = read.data.find((entry) => entry.id === applicationId);
  return found === undefined ? { ok: false, reason: 'not_found' } : { ok: true, data: found };
}

export async function applicationKeys(
  owner: DeveloperOwner,
  applicationId: string,
): Promise<ReadResult<readonly ApiKey[]>> {
  return readApi(`${app(owner, applicationId)}/keys`, z.array(ApiKeySchema));
}

export async function applicationClients(
  owner: DeveloperOwner,
  applicationId: string,
): Promise<ReadResult<readonly ApiOauthClient[]>> {
  return readApi(`${app(owner, applicationId)}/oauth-clients`, z.array(ApiOauthClientSchema));
}

export async function applicationUsage(
  owner: DeveloperOwner,
  applicationId: string,
  month: string,
): Promise<ReadResult<ApiUsageReport>> {
  return readApi(
    `${app(owner, applicationId)}/usage${queryString({ month })}`,
    ApiUsageReportSchema,
  );
}

export async function apiBilling(owner: DeveloperOwner): Promise<ReadResult<ApiBillingAccount>> {
  return readApi(`${base(owner)}/billing`, ApiBillingAccountSchema);
}

export async function apiInvoices(
  owner: DeveloperOwner,
): Promise<ReadResult<readonly ApiInvoice[]>> {
  const read = await readApi(`${base(owner)}/invoices`, ApiInvoiceListSchema);
  return read.ok ? { ok: true, data: read.data.items } : read;
}

export async function webhookTopics(
  owner: WebhookOwner,
): Promise<ReadResult<readonly WebhookTopicView[]>> {
  return readApi(`${webhookApiBase(owner)}/webhook-topics`, z.array(WebhookTopicViewSchema));
}

export async function webhooks(
  owner: WebhookOwner,
): Promise<ReadResult<readonly WebhookEndpoint[]>> {
  return readApi(`${webhookApiBase(owner)}/webhooks`, z.array(WebhookEndpointSchema));
}

/** One endpoint — the list filtered, for the reason {@link application} gives. */
export async function webhook(
  owner: WebhookOwner,
  endpointId: string,
): Promise<ReadResult<WebhookEndpoint>> {
  const read = await webhooks(owner);
  if (!read.ok) return read;
  const found = read.data.find((entry) => entry.id === endpointId);
  return found === undefined ? { ok: false, reason: 'not_found' } : { ok: true, data: found };
}

export async function webhookDeliveries(
  owner: WebhookOwner,
  endpointId: string,
  filter: { readonly status?: string | undefined; readonly cursor?: string | undefined },
): Promise<ReadResult<WebhookDeliveryPage>> {
  return readApi(
    `${hook(owner, endpointId)}/deliveries${queryString({ status: filter.status, cursor: filter.cursor })}`,
    WebhookDeliveryPageSchema,
  );
}

export async function webhookDelivery(
  owner: WebhookOwner,
  endpointId: string,
  deliveryId: string,
): Promise<ReadResult<WebhookDeliveryDetail>> {
  return readApi(
    `${hook(owner, endpointId)}/deliveries/${encodeURIComponent(deliveryId)}`,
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

const PLAN_SLUG = /^[a-z][a-z0-9_]{1,40}$/u;

/**
 * The relay's answer for a tier's document — one 404 for a malformed slug, a
 * tier not on sale and an outage alike, since the document either exists for
 * that tier or it does not. Both owners' `plans/[slug]` routes answer this.
 */
export async function planDocumentResponse(slug: string): Promise<Response> {
  if (!PLAN_SLUG.test(slug)) return new Response('Not found', { status: 404 });
  const document = await planDocument(slug);
  if (document === undefined) return new Response('Not found', { status: 404 });
  return Response.json(document, {
    headers: {
      'content-disposition': `attachment; filename="jeiger-${slug}-openapi.json"`,
      'cache-control': 'no-store',
    },
  });
}
