/**
 * The Dating section landing (`DATE-1`–`DATE-7`; feature map §15, §40; P74 ·
 * TASK-074).
 *
 * Seven consoles over rules other surfaces own — every figure is a config row,
 * a flag or a plan cell, shown here through the editor that already owns it —
 * and one decision of its own, turning a Share Date link off. Bee/Experiments
 * (TASK-105d) adds the pilot's cohort and questionnaire.
 */

import type { Metadata } from 'next';

import { SectionPage } from '@/components/shell/section-page';

export const metadata: Metadata = { title: 'Dating' };

export default async function DatingSectionPage(): Promise<React.JSX.Element> {
  return (
    <SectionPage
      path="/dating"
      description="The rules the People feed, Discover, matching, Liked You, the paid credits, Travel, Snooze, Incognito and Share Date run on, each resolved the way the API resolves it and edited through the editor that already owns it: config rows here (permission.config.edit), flags at System ▸ Feature Flags, grants at Subscriptions ▸ Entitlements. Reading is permission.dating.read; turning a Share Date link off is permission.dating.manage."
    />
  );
}
