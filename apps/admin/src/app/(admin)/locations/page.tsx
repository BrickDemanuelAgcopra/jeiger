/**
 * Locations (feature map §40 ▸ Locations).
 *
 * Five nodes over two tables: `locations`, which ships empty and is filled by the GeoNames import, and `service_areas`, which businesses write and this console only reads.
 */

import type { Metadata } from 'next';

import { SectionPage } from '@/components/shell/section-page';

export const metadata: Metadata = { title: 'Locations' };

export default async function LocationsPage(): Promise<React.JSX.Element> {
  return (
    <SectionPage
      path="/locations"
      description="Countries, states, cities and neighborhoods — the hierarchy every region-scoped rule resolves against — and the service areas businesses declare over it."
    />
  );
}
