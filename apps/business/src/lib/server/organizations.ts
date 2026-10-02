import 'server-only';

/**
 * The organization console's reads (P101e · `ADS-3`; ADR-141). The P100f
 * network shape: one cached `GET /me/organizations` per request decides who is
 * in the console and what they may do there (its `permissions`, computed by
 * the API from the grants, modules narrowed), and every section reads its own
 * route, parsed with the strict contracts schema so a drifted response is
 * "unavailable" rather than a broken page (P51).
 */

import { cache } from 'react';
import {
  BusinessOrganizationSchema,
  LeadRouteListSchema,
  LeadRoutingSchema,
  MyOrganizationsSchema,
  OrganizationImportListSchema,
  OrganizationImportSchema,
  OrganizationLocationGroupListSchema,
  OrganizationLocationListSchema,
  OrganizationSchema,
  OrganizationSurveyDashboardSchema,
  OrganizationTeamSchema,
  type BusinessOrganization,
  type LeadRouteList,
  type LeadRouting,
  type MyOrganization,
  type Organization,
  type OrganizationImport,
  type OrganizationImportList,
  type OrganizationLocation,
  type OrganizationLocationGroup,
  type OrganizationSurveyDashboard,
  type OrganizationTeamGrant,
  type PermissionKey,
} from '@jeiger/contracts';
import type { z } from 'zod';

import { apiFetch } from '@/lib/server/api-client';
import { forwardedFromHeaders } from '@/lib/server/bff';
import { queryString, readApi, type ReadResult } from '@/lib/server/read';
import { accessToken } from '@/lib/server/session';

/** Every organization this account holds a grant at (or at one of its groups). Empty on any failure. */
export const myOrganizations = cache(async (): Promise<readonly MyOrganization[]> => {
  const token = await accessToken();
  if (token === undefined) return [];

  try {
    const payload = await apiFetch<unknown>({
      path: '/me/organizations',
      accessToken: token,
      forward: await forwardedFromHeaders(),
    });
    const result = MyOrganizationsSchema.safeParse(payload);
    return result.success ? result.data.items : [];
  } catch {
    return [];
  }
});

export async function myOrganization(organizationId: string): Promise<MyOrganization | undefined> {
  return (await myOrganizations()).find((entry) => entry.organization.id === organizationId);
}

export function canAtOrganization(
  entry: MyOrganization | undefined,
  permission: PermissionKey,
): boolean {
  return entry !== undefined && entry.permissions.includes(permission);
}

export async function requireOrganizationPermission(
  organizationId: string,
  permission: PermissionKey,
): Promise<
  | { readonly ok: true; readonly token: string; readonly organization: MyOrganization }
  | { readonly ok: false; readonly reason: 'unauthenticated' | 'not_a_member' | 'forbidden' }
> {
  const token = await accessToken();
  if (token === undefined) return { ok: false, reason: 'unauthenticated' };

  const found = await myOrganization(organizationId);
  if (found === undefined) return { ok: false, reason: 'not_a_member' };
  if (!canAtOrganization(found, permission)) return { ok: false, reason: 'forbidden' };

  return { ok: true, token, organization: found };
}

/* --------------------------------------------------------------- the reads */

async function parsed<T>(path: string, schema: z.ZodType<T>): Promise<ReadResult<T>> {
  const result = await readApi<unknown>(path);
  if (!result.ok) return result;
  const checked = schema.safeParse(result.data);
  return checked.success ? { ok: true, data: checked.data } : { ok: false, reason: 'unavailable' };
}

export const organizationPath = (organizationId: string): string =>
  `/organizations/${encodeURIComponent(organizationId)}`;

export const organizationDetail = cache(
  async (organizationId: string): Promise<ReadResult<Organization>> =>
    parsed(organizationPath(organizationId), OrganizationSchema),
);

export async function locationsOf(
  organizationId: string,
): Promise<ReadResult<readonly OrganizationLocation[]>> {
  const list = await parsed(
    `${organizationPath(organizationId)}/locations`,
    OrganizationLocationListSchema,
  );
  return list.ok ? { ok: true, data: list.data.items } : list;
}

export async function locationGroupsOf(
  organizationId: string,
): Promise<ReadResult<readonly OrganizationLocationGroup[]>> {
  const list = await parsed(
    `${organizationPath(organizationId)}/location-groups`,
    OrganizationLocationGroupListSchema,
  );
  return list.ok ? { ok: true, data: list.data.items } : list;
}

export async function teamOf(
  organizationId: string,
): Promise<ReadResult<readonly OrganizationTeamGrant[]>> {
  const list = await parsed(`${organizationPath(organizationId)}/team`, OrganizationTeamSchema);
  return list.ok ? { ok: true, data: list.data.items } : list;
}

export async function importsOf(
  organizationId: string,
): Promise<ReadResult<OrganizationImportList['items']>> {
  const list = await parsed(
    `${organizationPath(organizationId)}/imports`,
    OrganizationImportListSchema,
  );
  return list.ok ? { ok: true, data: list.data.items } : list;
}

export async function importOf(
  organizationId: string,
  importId: string,
): Promise<ReadResult<OrganizationImport>> {
  return parsed(
    `${organizationPath(organizationId)}/imports/${encodeURIComponent(importId)}`,
    OrganizationImportSchema,
  );
}

/**
 * The organization a listing is a location of now — `permission.team.manage`
 * at the listing. `not_found` is "in no organization".
 */
export async function businessOrganization(
  businessId: string,
): Promise<ReadResult<BusinessOrganization>> {
  return parsed(
    `/businesses/${encodeURIComponent(businessId)}/organization`,
    BusinessOrganizationSchema,
  );
}

/* ------------------------------------------- P101h: routing, surveys */

/** The rule set and fallback — `permission.team.manage` here; `updatedAt` null before any save. */
export async function leadRoutingOf(organizationId: string): Promise<ReadResult<LeadRouting>> {
  return parsed(`${organizationPath(organizationId)}/lead-routing`, LeadRoutingSchema);
}

/** The routed leads, newest first, one keyset page (`?cursor=` is the API's opaque token). */
export async function leadRoutesOf(
  organizationId: string,
  cursor: string | undefined,
): Promise<ReadResult<LeadRouteList>> {
  return parsed(
    `${organizationPath(organizationId)}/lead-routes${queryString({ cursor })}`,
    LeadRouteListSchema,
  );
}

/** Every active location's survey figures, and all of them together — `permission.reservation.manage` here. */
export async function organizationSurveysOf(
  organizationId: string,
): Promise<ReadResult<OrganizationSurveyDashboard>> {
  return parsed(
    `${organizationPath(organizationId)}/surveys/summary`,
    OrganizationSurveyDashboardSchema,
  );
}
