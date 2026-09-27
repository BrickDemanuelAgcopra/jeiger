/**
 * Services Marketplace (feature map §21, §40 ▸ Services Marketplace; P95 ·
 * TASK-095), over P80's `/admin/services/*`.
 */

import type { Metadata } from 'next';

import { SectionPage } from '@/components/shell/section-page';

export const metadata: Metadata = { title: 'Services Marketplace' };

export default async function ServicesMarketplacePage(): Promise<React.JSX.Element> {
  return (
    <SectionPage
      path="/services-marketplace"
      description="Request a Quote: the projects people post, the leads and quotes businesses send back, appointments, and the matching and guarantee rules. Read-only except the questionnaires each category asks."
    />
  );
}
