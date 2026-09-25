/**
 * The Analytics section landing (feature map §40 ▸ Analytics; P89 · TASK-089c).
 *
 * Eight consoles over the read models TASK-089a built, every one read with
 * `permission.analytics.view` and none of them able to change anything.
 * HOME-6's product figures are on Home Feed ▸ Card Actions.
 */

import type { Metadata } from 'next';

import { SectionPage } from '@/components/shell/section-page';

export const metadata: Metadata = { title: 'Analytics' };

export default async function AnalyticsSectionPage(): Promise<React.JSX.Element> {
  return (
    <SectionPage
      path="/analytics"
      description="The platform's figures, day by day in UTC, recomputed nightly from the modules that own them — never incremented, and never zero where nothing was measured. Every money figure is per currency. Reading is permission.analytics.view; nothing here writes. Home Feed ▸ Card Actions carries HOME-6's product figures over time."
    />
  );
}
