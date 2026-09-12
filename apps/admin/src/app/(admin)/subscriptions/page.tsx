/**
 * Subscriptions (feature map §40 ▸ Subscriptions).
 *
 * Feature map §29’s matrix, as a grid. A cell changed here is felt by subscribers within `entitlement.cache_ttl_seconds` — at most sixty seconds — which is what this task’s third acceptance criterion asserts.
 */

import type { Metadata } from 'next';

import { SectionPage } from '@/components/shell/section-page';

export const metadata: Metadata = { title: 'Subscriptions' };

export default async function SubscriptionsPage(): Promise<React.JSX.Element> {
  return (
    <SectionPage
      path="/subscriptions"
      description="Plans, the entitlement matrix they grant, the quotas inside it, regional pricing, coupons, and the record of every change to all of it."
    />
  );
}
