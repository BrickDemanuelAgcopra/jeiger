/**
 * Advertising (feature map §26, §40 ▸ Advertising; P95 · TASK-095), over P79's
 * `/admin/ads`. Enterprise Ads, Audiences and Attribution are `ADS-3`'s,
 * TASK-101j (TASK-101 was split; 101c–d and 101g build their API; q1003).
 */

import type { Metadata } from 'next';

import { SectionPage } from '@/components/shell/section-page';

export const metadata: Metadata = { title: 'Advertising' };

export default async function AdvertisingPage(): Promise<React.JSX.Element> {
  return (
    <SectionPage
      path="/advertising"
      description="Who advertises, the campaign review queue, where ads may appear, and the promotion packages people buy outright."
    />
  );
}
