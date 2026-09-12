/**
 * Locations ▸ States (`GEO-1`, feature map §40).
 *
 * One tier below a country. `code` is not unique on its own — GeoNames has `CA` for both Canada and California — which is why the unique key is (parent, slug).
 */

import type { Metadata } from 'next';

import { LocationsScreen } from '@/components/locations/locations-screen';

export const metadata: Metadata = { title: 'States' };

export default async function StatesPage({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const params = await searchParams;

  return (
    <LocationsScreen
      kind="state"
      title="States"
      description="States, provinces and the equivalent admin tier. Their codes come from ISO-3166-2 or GeoNames."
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
