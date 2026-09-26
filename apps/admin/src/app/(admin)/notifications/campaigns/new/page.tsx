/** A new in-app announcement (P90c · TASK-090c). See `components/cms/cms-screens.tsx`. */

import type { Metadata } from 'next';

import { CmsNewScreen } from '@/components/cms/cms-screens';
import { CMS_CAMPAIGNS } from '@/lib/cms-consoles';

export const metadata: Metadata = { title: 'Campaigns · New announcement' };

export default async function NewCampaignPage(): Promise<React.JSX.Element> {
  return <CmsNewScreen entry={CMS_CAMPAIGNS} />;
}
