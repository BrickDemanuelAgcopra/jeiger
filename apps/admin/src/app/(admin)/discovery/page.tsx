/**
 * Discovery (feature map §5, §40 ▸ Discovery; P95 · TASK-095).
 *
 * Search's engine settings, the ranking and recommendation weights, filters,
 * query analytics and editorial featured slots, over P83's `/admin/search/*`.
 */

import type { Metadata } from 'next';

import { SectionPage } from '@/components/shell/section-page';

export const metadata: Metadata = { title: 'Discovery' };

export default async function DiscoveryPage(): Promise<React.JSX.Element> {
  return (
    <SectionPage
      path="/discovery"
      description="How search matches, orders and suggests, what people search for, and the results pinned by hand."
    />
  );
}
