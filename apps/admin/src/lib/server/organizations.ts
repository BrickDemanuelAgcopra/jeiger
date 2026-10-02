import 'server-only';

/**
 * The reads behind §40 Enterprise & Networks ▸ Brands/Organizations,
 * ▸ Locations and ▸ Bulk (P101f), every one under `permission.enterprise.read`
 * and parsed with the strict contracts schema, so a drifted response reads as
 * "unavailable" rather than as a broken page (P51).
 */

import {
  AdminOrganizationListItemSchema,
  AdminOrganizationListSchema,
  LeadRouteListSchema,
  LeadRoutingSchema,
  OrganizationImportListSchema,
  OrganizationLocationListSchema,
  type AdminOrganizationList,
  type AdminOrganizationListItem,
  type LeadRouteList,
  type LeadRouting,
  type OrganizationImportList,
  type OrganizationLocationList,
  type OrganizationStatus,
} from '@jeiger/contracts';
import type { z } from 'zod';

import { queryString, readApi, type ReadResult } from '@/lib/server/read';

export const ORGANIZATION_CONSOLE_PAGE_SIZE = 25;

function parsed<T>(result: ReadResult<unknown>, schema: z.ZodType<T>): ReadResult<T> {
  if (!result.ok) return result;
  const outcome = schema.safeParse(result.data);
  return outcome.success ? { ok: true, data: outcome.data } : { ok: false, reason: 'unavailable' };
}

const base = (organizationId: string): string =>
  `/admin/organizations/${encodeURIComponent(organizationId)}`;

export async function listOrganizations(query: {
  readonly status: OrganizationStatus | undefined;
  readonly cursor: string | undefined;
  readonly limit?: number;
}): Promise<ReadResult<AdminOrganizationList>> {
  return parsed(
    await readApi<unknown>(
      `/admin/organizations${queryString({
        status: query.status,
        cursor: query.cursor,
        limit: query.limit ?? ORGANIZATION_CONSOLE_PAGE_SIZE,
      })}`,
    ),
    AdminOrganizationListSchema,
  );
}

export async function readOrganization(
  organizationId: string,
): Promise<ReadResult<AdminOrganizationListItem>> {
  return parsed(await readApi<unknown>(base(organizationId)), AdminOrganizationListItemSchema);
}

export async function organizationLocations(
  organizationId: string,
): Promise<ReadResult<OrganizationLocationList>> {
  return parsed(
    await readApi<unknown>(`${base(organizationId)}/locations`),
    OrganizationLocationListSchema,
  );
}

export async function organizationImports(
  organizationId: string,
): Promise<ReadResult<OrganizationImportList>> {
  return parsed(
    await readApi<unknown>(`${base(organizationId)}/imports`),
    OrganizationImportListSchema,
  );
}

export async function organizationRouting(
  organizationId: string,
): Promise<ReadResult<LeadRouting>> {
  return parsed(await readApi<unknown>(`${base(organizationId)}/lead-routing`), LeadRoutingSchema);
}

export async function organizationRoutes(
  organizationId: string,
  cursor?: string,
): Promise<ReadResult<LeadRouteList>> {
  return parsed(
    await readApi<unknown>(
      `${base(organizationId)}/lead-routes${queryString({ cursor, limit: 25 })}`,
    ),
    LeadRouteListSchema,
  );
}
