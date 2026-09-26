/** One in-app announcement (P90c · TASK-090c). */

import type { Metadata } from 'next';

import { CmsDocumentScreen } from '@/components/cms/cms-screens';
import { CMS_CAMPAIGNS } from '@/lib/cms-consoles';

export const metadata: Metadata = { title: 'Campaigns · Announcement' };

export default async function CampaignPage({
  params,
  searchParams,
}: {
  readonly params: Promise<{ readonly documentId: string }>;
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  return (
    <CmsDocumentScreen
      entry={CMS_CAMPAIGNS}
      id={(await params).documentId}
      params={await searchParams}
    />
  );
}
