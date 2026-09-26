/**
 * Notifications ▸ Campaigns (feature map §35 row 6, §40).
 *
 * Both halves of "email/push/app announcements, seasonal campaigns":
 *
 * - the in-app half — `announcement` documents, drawn by the CMS list with
 *   `CMS_CAMPAIGNS` (P90c · TASK-090c);
 * - email and push campaigns to every consenting account in a country or a
 *   city — P90d's `/admin/campaigns` (ADR-117), composed and listed here since
 *   P90e · TASK-090e. The latest few are shown with a link to them all and, for
 *   an operator holding `permission.campaign.send`, to the composer.
 */

import type { Metadata } from 'next';
import type { Route } from 'next';
import Link from 'next/link';

import { CampaignTable } from '@/components/notifications/campaign-table';
import { CmsListScreen } from '@/components/cms/cms-screens';
import { Panel, ReadNotice } from '@/components/panel';
import { CAMPAIGNS_SEND, COMPOSE_PATH, EMAIL_PUSH_PATH } from '@/lib/campaigns';
import { CMS_CAMPAIGNS } from '@/lib/cms-consoles';
import { can } from '@/lib/operator';
import { campaignList } from '@/lib/server/campaigns';
import { currentSession } from '@/lib/server/roles';

export const metadata: Metadata = { title: 'Notifications · Campaigns' };

/** How many recent campaigns this page shows before "all of them". */
const RECENT = 5;

export default async function CampaignsPage({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const [params, session, recent] = await Promise.all([
    searchParams,
    currentSession(),
    campaignList(0, RECENT),
  ]);
  const canSend = can(session, CAMPAIGNS_SEND);

  return (
    <>
      <CmsListScreen entry={CMS_CAMPAIGNS} params={params} />
      <Panel
        title="Email and push campaigns"
        description="A message to every account in a country or a city that has opted in to marketing. Nobody is sent one until they turn it on, in every region, and this console sees counts, never people."
        actions={
          canSend ? (
            <Link
              href={COMPOSE_PATH as Route}
              className="text-sm font-medium text-link hover:underline"
            >
              New email or push campaign
            </Link>
          ) : undefined
        }
      >
        {recent.ok ? (
          <div className="space-y-3">
            <CampaignTable
              campaigns={recent.data.items}
              empty="No email or push campaign has been sent yet."
            />
            {recent.data.total > 0 ? (
              <Link href={EMAIL_PUSH_PATH as Route} className="text-sm text-link hover:underline">
                All {recent.data.total} email and push campaigns
              </Link>
            ) : null}
          </div>
        ) : (
          <ReadNotice reason={recent.reason} />
        )}
        {canSend ? null : (
          <p className="pt-3 text-sm text-foreground-muted">
            Sending a campaign needs {CAMPAIGNS_SEND}, which no role holds by default — the Super
            Admin has it (PRD §12 q741). This view is read-only.
          </p>
        )}
      </Panel>
    </>
  );
}
