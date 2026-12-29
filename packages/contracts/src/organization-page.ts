/**
 * An organization's public page and its store locator (TASK-336 · `ADS-5`,
 * PRD §12 q973).
 *
 * What anybody may read about a multi-location brand: its name, its words,
 * and its live locations with a link to each listing. Nothing here is the
 * organization's console — no team, no contract, no store code a brand uses
 * only internally is added to what the listings already show the public.
 *
 * The order is one pure rule: with a point to measure from, nearest first;
 * without one, by name. A location with no pin has no distance and comes
 * after every one that has.
 */

import { z } from 'zod';

import { haversineMetres } from './business.js';
import { IdSchema } from './primitives.js';

/** The most locations one page lists. A brand with more shows its nearest. */
export const ORGANIZATION_PAGE_LOCATIONS_MAX = 200;

/** `GET /organization-pages/:id?lat=&lng=` — both or neither. */
export const OrganizationPageQuerySchema = z
  .object({
    lat: z.coerce.number().min(-90).max(90).optional(),
    lng: z.coerce.number().min(-180).max(180).optional(),
  })
  .strict()
  .refine((query) => (query.lat === undefined) === (query.lng === undefined), {
    message: 'Give both a latitude and a longitude, or neither.',
    path: ['lng'],
  });
export type OrganizationPageQuery = z.infer<typeof OrganizationPageQuerySchema>;

export const OrganizationPageLocationSchema = z
  .object({
    businessId: IdSchema,
    name: z.string().min(1),
    slug: z.string().min(1),
    /** The listing's own address, as its page shows it. */
    addressLine: z.string().min(1).nullable(),
    coordinates: z
      .object({ latitude: z.number().min(-90).max(90), longitude: z.number().min(-180).max(180) })
      .strict()
      .nullable(),
    /** From the point asked about; `null` with no point, or for a location with no pin. */
    distanceMetres: z.int().min(0).nullable(),
  })
  .strict();
export type OrganizationPageLocation = z.infer<typeof OrganizationPageLocationSchema>;

export const OrganizationPageSchema = z
  .object({
    id: IdSchema,
    name: z.string().min(1),
    description: z.string().nullable(),
    /** How many live locations there are, which may be more than are listed. */
    locationCount: z.int().min(0),
    locations: z.array(OrganizationPageLocationSchema).max(ORGANIZATION_PAGE_LOCATIONS_MAX),
  })
  .strict();
export type OrganizationPage = z.infer<typeof OrganizationPageSchema>;

interface Placed {
  readonly name: string;
  readonly coordinates: { readonly latitude: number; readonly longitude: number } | null;
}

/**
 * The locations in the order the page lists them, each with its distance.
 * Ties, and everything when there is no point, are by name then by nothing
 * else: the input order of two same-named shops is kept.
 */
export function orderOrganizationLocations<T extends Placed>(
  locations: readonly T[],
  origin: { readonly latitude: number; readonly longitude: number } | null,
): (T & { readonly distanceMetres: number | null })[] {
  const measured = locations.map((location) => ({
    ...location,
    distanceMetres:
      origin === null || location.coordinates === null
        ? null
        : Math.round(haversineMetres(origin, location.coordinates)),
  }));
  return measured.toSorted((a, b) => {
    if (a.distanceMetres !== null && b.distanceMetres !== null) {
      if (a.distanceMetres !== b.distanceMetres) return a.distanceMetres - b.distanceMetres;
    } else if (a.distanceMetres !== null) {
      return -1;
    } else if (b.distanceMetres !== null) {
      return 1;
    }
    return a.name.localeCompare(b.name);
  });
}

/** One line of an address for a list: the street, then the town and region. */
export function addressLineOf(
  address:
    | {
        readonly line1: string;
        readonly locality?: string | null | undefined;
        readonly region?: string | null | undefined;
      }
    | null
    | undefined,
): string | null {
  if (address === null || address === undefined) return null;
  const parts = [address.line1, address.locality, address.region]
    .map((part) => (part ?? '').trim())
    .filter((part) => part.length > 0);
  return parts.length === 0 ? null : parts.join(', ');
}

/** `GET /organization-pages/by-listing/:businessId` — the brand a listing is a live location of. */
export const ListingOrganizationSchema = z
  .object({ id: IdSchema, name: z.string().min(1), locationCount: z.int().min(1) })
  .strict();
export type ListingOrganization = z.infer<typeof ListingOrganizationSchema>;

/**
 * A distance in kilometres as the brand page says it: to one decimal under
 * ten and whole above. One rule for the web and the phone.
 */
export function organizationDistanceKm(metres: number): number {
  const km = metres / 1000;
  return km < 10 ? Math.round(km * 10) / 10 : Math.round(km);
}
