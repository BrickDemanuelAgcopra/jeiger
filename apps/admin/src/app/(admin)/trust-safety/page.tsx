/**
 * Trust & Safety (feature map §40 ▸ Trust & Safety).
 *
 * Five of §40’s seven nodes. Identity verification is P74’s console and the automated detectors are P85’s; both name their task rather than showing a queue nothing fills.
 */

import type { Metadata } from 'next';

import { SectionPage } from '@/components/shell/section-page';

export const metadata: Metadata = { title: 'Trust & Safety' };

export default async function TrustSafetyPage(): Promise<React.JSX.Element> {
  return (
    <SectionPage
      path="/trust-safety"
      description="Reports and the reasons people file them, the moderation queue and its case detail, appeals, the rules that route and bound all of it, and the history."
    />
  );
}
