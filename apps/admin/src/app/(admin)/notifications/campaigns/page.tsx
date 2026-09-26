/**
 * Notifications ▸ Campaigns (feature map §35 row 6, §40; P90c · TASK-090c).
 *
 * The in-app half of "email/push/app announcements, seasonal campaigns":
 * `announcement` documents, drawn by the CMS list with `CMS_CAMPAIGNS`. Email
 * and push campaigns are **not** here and not faked: they need a marketing
 * notification family with its own preference, the consent to send it and a
 * population source nobody owns yet — TASK-090d, blocked on PRD §12 q731.
 */

import type { Metadata } from 'next';

import { PlannedPanel } from '@/components/ai/ai-panels';
import { CmsListScreen } from '@/components/cms/cms-screens';
import { CMS_CAMPAIGNS } from '@/lib/cms-consoles';

export const metadata: Metadata = { title: 'Notifications · Campaigns' };

export default async function CampaignsPage({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  return (
    <>
      <CmsListScreen entry={CMS_CAMPAIGNS} params={await searchParams} />
      <PlannedPanel title="Email and push campaigns" task="TASK-090d" question="PRD §12 q731">
        A message to every account in a city or a segment needs a marketing notification family with
        its own preference, the consent to send it, and a population source that identity would
        answer. None exists, so nothing here sends email or push; TASK-090d builds it once PRD §12
        q731 is decided.
      </PlannedPanel>
    </>
  );
}
