import 'server-only';

/**
 * The Locations console's reads (`GEO-1`, `GEO-2`, feature map §40 Locations).
 *
 * ## One screen per kind, one read behind all of them
 *
 * §40 lists Countries, States, Cities and Neighborhoods as four nodes, and
 * `locations` is one table with a `kind` column and a parent chain. So the four
 * screens are {@link listLocations} with a different `kind`, which is also why
 * a country added today appears under Countries with no code change — and why
 * the tree's shape (`canParentLocation` in `@jeiger/contracts`) is enforced in
 * exactly one place rather than four.
 *
 * ## The boundary is a point count, never the polygon
 *
 * `LocationResponse` carries `hasPolygon` and not the GeoJSON, deliberately: a
 * country's boundary is megabytes of coordinates and a console listing two
 * hundred of them would ship all of it to a browser that draws none of it.
 * `boundaryPointCount` is what the editor shows against
 * `geo.max_polygon_points`, so somebody uploading a boundary can see why it was
 * refused.
 *
 * ## `featured` and `supported` are the two switches that change the product
 *
 * `supported: false` is a place JEIGER does not operate in — it still resolves,
 * so an address in it still geocodes, but it is excluded from discovery.
 * `featured` is editorial. They are shown together because an operator turning
 * a city on almost always means both, and a console that separated them would
 * produce featured cities nobody can use.
 */

import type {
  GeoJsonMultiPolygon,
  GeoJsonPolygon,
  LocationKind,
  ServiceArea,
} from '@jeiger/contracts';

import { queryString, readApi, type ReadResult } from '@/lib/server/read';

/** One row of `GET /admin/locations`. The polygon itself is never sent. */
export interface AdminLocation {
  readonly id: string;
  readonly kind: LocationKind;
  readonly parentId: string | null;
  readonly name: string;
  readonly slug: string;
  readonly code: string | null;
  readonly centroid: { readonly latitude: number; readonly longitude: number } | null;
  /** True when a boundary is stored; the geometry stays on the server. */
  readonly hasPolygon: boolean;
  readonly timezone: string | null;
  readonly currency: string | null;
  readonly language: string | null;
  readonly featured: boolean;
  readonly supported: boolean;
  readonly population: number | null;
  readonly overrides: unknown;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface LocationQuery {
  readonly kind?: LocationKind | undefined;
  readonly parentId?: string | undefined;
  readonly featured?: boolean | undefined;
  readonly supported?: boolean | undefined;
  readonly q?: string | undefined;
  readonly limit?: number | undefined;
  readonly offset?: number | undefined;
}

/** What one screen shows. Locations are a long tail; the filter is the tool. */
export const LOCATION_PAGE_SIZE = 50;

export async function listLocations(
  query: LocationQuery,
): Promise<ReadResult<{ items: AdminLocation[]; total: number }>> {
  return readApi<{ items: AdminLocation[]; total: number }>(
    `/admin/locations${queryString({
      kind: query.kind,
      parentId: query.parentId,
      featured: query.featured === undefined ? undefined : String(query.featured),
      supported: query.supported === undefined ? undefined : String(query.supported),
      q: query.q,
      limit: query.limit ?? LOCATION_PAGE_SIZE,
      offset: query.offset ?? 0,
    })}`,
  );
}

export async function getLocation(id: string): Promise<ReadResult<AdminLocation>> {
  return readApi<AdminLocation>(`/admin/locations/${encodeURIComponent(id)}`);
}

/**
 * The parents a row of this kind may hang from.
 *
 * A city's parent is a state or a country, and offering the whole table would
 * make the editor a search box over every neighborhood on the planet. The
 * caller asks for the one kind above, which `locationKindRank` defines — so the
 * console cannot offer a parenting the API's `canParentLocation` would refuse.
 */
export async function listParentCandidates(
  kind: LocationKind,
): Promise<ReadResult<{ items: AdminLocation[]; total: number }>> {
  return listLocations({ kind, limit: 200 });
}

/**
 * `GET /admin/service-areas` — a business's or organizer's delivery radius.
 *
 * The API requires both `ownerType` and `ownerId`: there is no "every service
 * area" query, and that is right. A service area belongs to one owner, the
 * table has no index for a platform-wide scan, and a console page that tried
 * would be a sequential scan on every render.
 */
export async function listServiceAreas(
  ownerType: string,
  ownerId: string,
): Promise<ReadResult<ServiceArea[]>> {
  return readApi<ServiceArea[]>(`/admin/service-areas${queryString({ ownerType, ownerId })}`);
}

/** A GeoJSON boundary, as the upload field accepts it. */
export type Boundary = GeoJsonPolygon | GeoJsonMultiPolygon;
