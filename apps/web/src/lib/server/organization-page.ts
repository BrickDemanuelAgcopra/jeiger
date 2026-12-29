import 'server-only';

/**
 * An organization's public page (TASK-336 · `ADS-5`).
 *
 * `null` for the API's 404 and 400: an organization that is not live, or a
 * link somebody mistyped, is "not found" to a visitor either way.
 */

import {
  ListingOrganizationSchema,
  OrganizationPageSchema,
  type ListingOrganization,
  type OrganizationPage,
} from '@jeiger/contracts';

import { ApiError, apiFetch } from '@/lib/server/api-client';
import { forwardedFromHeaders } from '@/lib/server/bff';

export async function organizationPage(
  organizationId: string,
  origin: { readonly latitude: number; readonly longitude: number } | null,
): Promise<OrganizationPage | null> {
  const query =
    origin === null
      ? ''
      : `?lat=${encodeURIComponent(String(origin.latitude))}&lng=${encodeURIComponent(String(origin.longitude))}`;
  let payload: unknown;
  try {
    payload = await apiFetch<unknown>({
      forward: await forwardedFromHeaders(),
      path: `/organization-pages/${encodeURIComponent(organizationId)}${query}`,
    });
  } catch (error) {
    if (error instanceof ApiError && (error.status === 404 || error.status === 400)) return null;
    throw error;
  }
  // A reader: a field the API adds later must not turn the page into an error.
  const parsed = OrganizationPageSchema.loose().safeParse(payload);
  if (!parsed.success) {
    throw new Error('The API answered GET /organization-pages/:id with an unrecognised shape.');
  }
  return parsed.data;
}

/**
 * The brand a listing belongs to, for the link on its page. `null` for the
 * API's 404 and for **any** failure: the link is one line of a page, and a
 * listing without it is still a listing.
 */
export async function listingOrganization(businessId: string): Promise<ListingOrganization | null> {
  try {
    const parsed = ListingOrganizationSchema.loose().safeParse(
      await apiFetch<unknown>({
        forward: await forwardedFromHeaders(),
        path: `/organization-pages/by-listing/${encodeURIComponent(businessId)}`,
      }),
    );
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}
