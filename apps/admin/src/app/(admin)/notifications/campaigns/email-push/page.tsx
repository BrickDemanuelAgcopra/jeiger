/**
 * Every email and push campaign, newest first (P90e · TASK-090e; ADR-117).
 * `GET /admin/campaigns` under `permission.notification.read`.
 */

import type { Metadata, Route } from 'next';
import Link from 'next/link';

import { CampaignTable } from '@/components/notifications/campaign-table';
import { PageHeader, Panel, ReadNotice } from '@/components/panel';
import { pageSummary } from '@/components/table';
import {
  CAMPAIGNS_PATH,
  CAMPAIGNS_SEND,
  CAMPAIGN_PAGE_SIZE,
  COMPOSE_PATH,
  EMAIL_PUSH_PATH,
} from '@/lib/campaigns';
import { can } from '@/lib/operator';
import { campaignList } from '@/lib/server/campaigns';
import { currentSession } from '@/lib/server/roles';

export const metadata: Metadata = { title: 'Campaigns · Email and push' };

export default async function EmailPushCampaignsPage({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const params = await searchParams;
  const raw = Number(typeof params['offset'] === 'string' ? params['offset'] : '0');
  const offset = Number.isInteger(raw) && raw >= 0 ? raw : 0;
  const [session, list] = await Promise.all([currentSession(), campaignList(offset)]);
  const canSend = can(session, CAMPAIGNS_SEND);

  return (
    <div className="space-y-6">
      <PageHeader
        title="Email and push campaigns"
        description="Every campaign sent to the consenting accounts of a country or a city, newest first, with its counts."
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
      />
      <Panel title="Campaigns">
        {list.ok ? (
          <div className="space-y-3">
            <p className="text-sm text-foreground-muted">
              {pageSummary(list.data.items.length, list.data.total, 'campaigns')}
            </p>
            <CampaignTable
              campaigns={list.data.items}
              empty="No email or push campaign has been sent yet."
            />
            <nav aria-label="Pages" className="flex gap-4 text-sm">
              {offset > 0 ? (
                <Link
                  href={
                    `${EMAIL_PUSH_PATH}?offset=${String(Math.max(0, offset - CAMPAIGN_PAGE_SIZE))}` as Route
                  }
                  className="text-link hover:underline"
                >
                  Newer
                </Link>
              ) : null}
              {offset + CAMPAIGN_PAGE_SIZE < list.data.total ? (
                <Link
                  href={`${EMAIL_PUSH_PATH}?offset=${String(offset + CAMPAIGN_PAGE_SIZE)}` as Route}
                  className="text-link hover:underline"
                >
                  Older
                </Link>
              ) : null}
            </nav>
          </div>
        ) : (
          <ReadNotice reason={list.reason} />
        )}
      </Panel>
      <Link href={CAMPAIGNS_PATH as Route} className="text-sm text-link hover:underline">
        Back to Campaigns
      </Link>
    </div>
  );
}
