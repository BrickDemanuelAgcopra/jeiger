/**
 * Home Feed (feature map §40 ▸ Home Feed).
 *
 * Two of the three nodes are read-only by design — featuring a product is a plan limit checked at purchase, and the card-action counters are a roll-up nobody may edit.
 */

import type { Metadata } from 'next';

import { SectionPage } from '@/components/shell/section-page';

export const metadata: Metadata = { title: 'Home Feed' };

export default async function HomeFeedPage(): Promise<React.JSX.Element> {
  return (
    <SectionPage
      path="/home-feed"
      description="The masonry: its nine ranking rules, what currently holds paid placement, and how much the seven card actions are being used."
    />
  );
}
