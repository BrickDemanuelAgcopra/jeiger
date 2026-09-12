/**
 * Locations ▸ Countries (`GEO-1`, feature map §40).
 *
 * Every other tier hangs from one of these, and `eligibility_rules` are written against a country's code — so a country that is not here is a place no rule can name.
 */

import type { Metadata } from 'next';

import { LocationsScreen } from '@/components/locations/locations-screen';

export const metadata: Metadata = { title: 'Countries' };

export default async function CountriesPage({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const params = await searchParams;

  return (
    <LocationsScreen
      kind="country"
      title="Countries"
      description="The root of the hierarchy. A country is the only kind with no parent, and its code is what `can()` step 2 resolves a geo rule against."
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
