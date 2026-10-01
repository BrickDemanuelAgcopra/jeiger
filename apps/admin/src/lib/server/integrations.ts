import 'server-only';

/**
 * Integrations and API Plans & Metering — every read (P91d · TASK-091d; feature
 * map §36, §39, §40; ADR-118, ADR-119, ADR-120).
 *
 * All under `permission.api.read`, so the Read-only Auditor sees these screens
 * and the Developer/API role reads and writes them. Each answer is **parsed with
 * its contracts wire schema** (P51): a `.strict()` schema nothing parses with
 * has already drifted, and five of these routes had no caller until now — the
 * page schemas (`ApiApplicationPageSchema`, `IntegrationErrorPageSchema`,
 * `WebhookDeliveryPageSchema`, …) were added to contracts for exactly this.
 *
 * There is no single-endpoint read: `GET /admin/integrations/webhooks` is not
 * paged, so an endpoint's page finds its row in that list rather than inventing
 * a route the API does not have.
 */

import {
  ApiAbuseDetectionPageSchema,
  ApiApplicationPageSchema,
  ApiApplicationSchema,
  ApiInvoicePageSchema,
  ApiKeySchema,
  ApiOauthClientSchema,
  ApiPlanSchema,
  ApiUsageMonthSchema,
  ApiUsageReportSchema,
  IntegrationErrorPageSchema,
  IntegrationProviderListSchema,
  WebhookDeliveryDetailSchema,
  WebhookDeliveryPageSchema,
  WebhookEndpointSchema,
  WebhookTopicViewSchema,
  type ApiAbuseDetectionPage,
  type ApiApplication,
  type ApiApplicationPage,
  type ApiApplicationStatus,
  type ApiInvoicePage,
  type ApiInvoiceStatus,
  type ApiKey,
  type ApiOauthClient,
  type ApiPlan,
  type ApiUsageMonth,
  type ApiUsageReport,
  type IntegrationErrorPage,
  type IntegrationKind,
  type IntegrationProvider,
  type WebhookDeliveryDetail,
  type WebhookDeliveryPage,
  type WebhookDeliveryStatus,
  type WebhookEndpoint,
  type WebhookOwnerType,
  type WebhookTopicView,
} from '@jeiger/contracts';
import { z } from 'zod';

import { queryString, readApi, type ReadResult } from '@/lib/server/read';

function parsed<T>(result: ReadResult<unknown>, schema: z.ZodType<T>): ReadResult<T> {
  if (!result.ok) return result;
  const value = schema.safeParse(result.data);
  return value.success ? { ok: true, data: value.data } : { ok: false, reason: 'unavailable' };
}

const seg = encodeURIComponent;

/* ------------------------------------------------------------ providers */

export async function integrationProviders(): Promise<ReadResult<IntegrationProvider[]>> {
  return parsed(
    await readApi<unknown>('/admin/integrations/providers'),
    IntegrationProviderListSchema,
  );
}

export async function integrationErrors(filter: {
  readonly kind?: IntegrationKind | undefined;
  readonly provider?: string | undefined;
  readonly cursor?: string | undefined;
  readonly limit?: number | undefined;
}): Promise<ReadResult<IntegrationErrorPage>> {
  return parsed(
    await readApi<unknown>(
      `/admin/integrations/errors${queryString({
        kind: filter.kind,
        provider: filter.provider,
        cursor: filter.cursor,
        limit: filter.limit ?? 25,
      })}`,
    ),
    IntegrationErrorPageSchema,
  );
}

/* ------------------------------------------------------------- webhooks */

export async function webhookTopics(): Promise<ReadResult<WebhookTopicView[]>> {
  return parsed(
    await readApi<unknown>('/admin/integrations/webhook-topics'),
    z.array(WebhookTopicViewSchema),
  );
}

export async function webhookEndpoints(filter: {
  readonly ownerType?: WebhookOwnerType | undefined;
  readonly businessId?: string | undefined;
}): Promise<ReadResult<WebhookEndpoint[]>> {
  return parsed(
    await readApi<unknown>(
      `/admin/integrations/webhooks${queryString({
        ownerType: filter.ownerType,
        businessId: filter.businessId,
      })}`,
    ),
    z.array(WebhookEndpointSchema),
  );
}

export async function webhookDeliveries(
  endpointId: string,
  filter: {
    readonly status?: WebhookDeliveryStatus | undefined;
    readonly cursor?: string | undefined;
  },
): Promise<ReadResult<WebhookDeliveryPage>> {
  return parsed(
    await readApi<unknown>(
      `/admin/integrations/webhooks/${seg(endpointId)}/deliveries${queryString({
        status: filter.status,
        cursor: filter.cursor,
        limit: 25,
      })}`,
    ),
    WebhookDeliveryPageSchema,
  );
}

export async function webhookDelivery(
  endpointId: string,
  deliveryId: string,
): Promise<ReadResult<WebhookDeliveryDetail>> {
  return parsed(
    await readApi<unknown>(
      `/admin/integrations/webhooks/${seg(endpointId)}/deliveries/${seg(deliveryId)}`,
    ),
    WebhookDeliveryDetailSchema,
  );
}

/* ---------------------------------------------------------- public API */

export async function apiPlans(): Promise<ReadResult<ApiPlan[]>> {
  return parsed(await readApi<unknown>('/admin/api/plans'), z.array(ApiPlanSchema));
}

export async function apiApplications(filter: {
  readonly businessId?: string | undefined;
  readonly status?: ApiApplicationStatus | undefined;
  readonly offset?: number | undefined;
}): Promise<ReadResult<ApiApplicationPage>> {
  return parsed(
    await readApi<unknown>(
      `/admin/api/applications${queryString({
        businessId: filter.businessId,
        status: filter.status,
        limit: 50,
        offset: filter.offset ?? 0,
      })}`,
    ),
    ApiApplicationPageSchema,
  );
}

export async function apiApplication(id: string): Promise<ReadResult<ApiApplication>> {
  return parsed(await readApi<unknown>(`/admin/api/applications/${seg(id)}`), ApiApplicationSchema);
}

export async function apiApplicationKeys(id: string): Promise<ReadResult<ApiKey[]>> {
  return parsed(
    await readApi<unknown>(`/admin/api/applications/${seg(id)}/keys`),
    z.array(ApiKeySchema),
  );
}

export async function apiApplicationClients(id: string): Promise<ReadResult<ApiOauthClient[]>> {
  return parsed(
    await readApi<unknown>(`/admin/api/applications/${seg(id)}/oauth-clients`),
    z.array(ApiOauthClientSchema),
  );
}

export async function apiApplicationUsage(
  id: string,
  month: string | undefined,
): Promise<ReadResult<ApiUsageReport>> {
  return parsed(
    await readApi<unknown>(`/admin/api/applications/${seg(id)}/usage${queryString({ month })}`),
    ApiUsageReportSchema,
  );
}

export async function apiApplicationMonths(id: string): Promise<ReadResult<ApiUsageMonth[]>> {
  return parsed(
    await readApi<unknown>(`/admin/api/applications/${seg(id)}/months`),
    z.array(ApiUsageMonthSchema),
  );
}

export async function apiInvoices(filter: {
  readonly status?: ApiInvoiceStatus | undefined;
  readonly businessId?: string | undefined;
  /** P100h · a Pro Network's invoices (q922). */
  readonly networkId?: string | undefined;
  readonly offset?: number | undefined;
}): Promise<ReadResult<ApiInvoicePage>> {
  return parsed(
    await readApi<unknown>(
      `/admin/api/invoices${queryString({
        status: filter.status,
        businessId: filter.businessId,
        networkId: filter.networkId,
        limit: 50,
        offset: filter.offset ?? 0,
      })}`,
    ),
    ApiInvoicePageSchema,
  );
}

export async function apiDetections(filter: {
  readonly applicationId?: string | undefined;
  readonly offset?: number | undefined;
}): Promise<ReadResult<ApiAbuseDetectionPage>> {
  return parsed(
    await readApi<unknown>(
      `/admin/api/detections${queryString({
        applicationId: filter.applicationId,
        limit: 50,
        offset: filter.offset ?? 0,
      })}`,
    ),
    ApiAbuseDetectionPageSchema,
  );
}
