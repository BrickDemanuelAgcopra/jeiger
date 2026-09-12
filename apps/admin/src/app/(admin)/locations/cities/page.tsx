/**
 * Locations ▸ Cities (`GEO-1`, feature map §40).
 *
 * The tier that matters most in practice. `RegionSettings` resolve up this chain, so a city with no timezone inherits its state’s and then its country’s.
 */

import type { Metadata } from 'next';

import { LocationsScreen } from '@/components/locations/locations-screen';

export const metadata: Metadata = { title: 'Cities' };

export default async function CitiesPage({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const params = await searchParams;

  return (
    <LocationsScreen
      kind="city"
      title="Cities"
      description="The tier discovery is actually built around: a city carries the timezone, currency and language a region resolves with."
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
