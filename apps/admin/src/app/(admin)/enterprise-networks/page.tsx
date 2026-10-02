/**
 * Enterprise & Networks (feature map §27, §40; P101f · TASK-101f): brands that
 * run several listings, Pro Networks of groups, their sponsors and segments.
 */

import type { Metadata } from 'next';

import { SectionPage } from '@/components/shell/section-page';

export const metadata: Metadata = { title: 'Enterprise & Networks' };

export default async function EnterpriseNetworksPage(): Promise<React.JSX.Element> {
  return (
    <SectionPage
      path="/enterprise-networks"
      description="Organizations that run several listings — their locations and bulk uploads — and Pro Networks of groups, with their sponsors and segments."
    />
  );
}
