/**
 * Businesses (feature map §40 ▸ Businesses).
 *
 * Six nodes, and the largest section this task builds. Reads take `permission.business.read`; every decision takes `permission.business.verify`, which the Read-only Auditor does not hold.
 */

import type { Metadata } from 'next';

import { SectionPage } from '@/components/shell/section-page';

export const metadata: Metadata = { title: 'Businesses' };

export default async function BusinessesPage(): Promise<React.JSX.Element> {
  return (
    <SectionPage
      path="/businesses"
      description="Listings and everything that decides one: the submission and verification queues, the duplicate and edit reports, the category and attribute taxonomy, venue capability, and product moderation."
    />
  );
}
