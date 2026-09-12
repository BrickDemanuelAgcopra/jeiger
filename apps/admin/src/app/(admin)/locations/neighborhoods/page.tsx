/**
 * Locations ▸ Neighborhoods (`GEO-1`, feature map §40).
 *
 * Feature map §4’s "neighborhood polygons". A boundary is uploaded as GeoJSON and repaired with `ST_MakeValid`; the point count is bounded by `geo.max_polygon_points`.
 */

import type { Metadata } from 'next';

import { LocationsScreen } from '@/components/locations/locations-screen';

export const metadata: Metadata = { title: 'Neighborhoods' };

export default async function NeighborhoodsPage({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const params = await searchParams;

  return (
    <LocationsScreen
      kind="neighborhood"
      title="Neighborhoods"
      description="The finest tier, and the one feature map §4 gives polygons to. A boundary here is what a point-in-polygon search answers from."
      search={{
        q: one(params['q']),
        parentId: one(params['parentId']),
        supported: one(params['supported']),
        featured: one(params['featured']),
      }}
    />
  );
}

/** A search parameter that may legitimately repeat, narrowed to its first value. */
function one(value: string | string[] | undefined): string | undefined {
  const first = Array.isArray(value) ? value[0] : value;
  return first === undefined || first.length === 0 ? undefined : first;
}
