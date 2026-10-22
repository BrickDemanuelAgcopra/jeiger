/**
 * One email or push campaign and its counts (P90e · TASK-090e; ADR-117).
 *
 * The composer redirects here with `?sent=sent`. The fan-out runs in
 * `api-worker` a page at a time, so a campaign just sent is `queued` or
 * `sending` and its "addressed" count rises as pages complete: the page says so
 * rather than drawing a number that looks final.
 */

import type { Metadata, Route } from 'next';
import Link from 'next/link';

import { CampaignStatusBadge } from '@/components/notifications/campaign-table';
import { PageHeader, Panel, ReadNotice } from '@/components/panel';
import { Dash } from '@/components/table';
import {
  CAMPAIGNS_PATH,
  CHANNEL_LABELS,
  EMAIL_PUSH_PATH,
  placeLabel,
  toCampaignOutcome,
} from '@/lib/campaigns';
import { campaignDetail } from '@/lib/server/campaigns';

export const metadata: Metadata = { title: 'Campaigns · Email and push campaign' };

export default async function EmailPushCampaignPage({
  params,
  searchParams,
}: {
  readonly params: Promise<{ campaignId: string }>;
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const [{ campaignId }, query] = await Promise.all([params, searchParams]);
  const campaign = await campaignDetail(campaignId);
  const outcome = toCampaignOutcome(query['sent']);

  if (!campaign.ok) {
    return (
      <div className="space-y-6">
        <PageHeader title="Email and push campaign" />
        <ReadNotice reason={campaign.reason} />
        <Link href={EMAIL_PUSH_PATH as Route} className="text-sm text-link hover:underline">
          All email and push campaigns
        </Link>
      </div>
    );
  }

  const data = campaign.data;
  const running = data.status === 'queued' || data.status === 'sending';

  return (
    <div className="space-y-6">
      <PageHeader title={data.title} description={placeLabel(data.place)} />

      {outcome === 'sent' ? (
        <output
          className="block rounded-md border border-border bg-surface-muted px-3 py-2 text-sm"
          data-testid="campaign-sent"
        >
          The campaign was accepted for {data.consentingAtSend} consenting account
          {data.consentingAtSend === 1 ? '' : 's'} in {data.place.name}. It is sent a page at a time
          in the background.
        </output>
      ) : null}

      <Panel title="Counts">
        <dl
          className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm"
          data-testid="campaign-detail"
        >
          <dt className="text-foreground-muted">Status</dt>
          <dd>
            <CampaignStatusBadge status={data.status} />
          </dd>
          <dt className="text-foreground-muted">Opted in at send</dt>
          <dd className="tabular-nums">{data.consentingAtSend}</dd>
          <dt className="text-foreground-muted">Addressed so far</dt>
          <dd className="tabular-nums" data-testid="campaign-addressed">
            {data.addressed}
          </dd>
          <dt className="text-foreground-muted">Pages completed</dt>
          <dd className="tabular-nums">{data.pages}</dd>
          <dt className="text-foreground-muted">Channels</dt>
          <dd>{data.channels.map((channel) => CHANNEL_LABELS[channel]).join(' · ')}</dd>
          <dt className="text-foreground-muted">Sent</dt>
          <dd className="font-mono text-xs">{data.createdAt}</dd>
          <dt className="text-foreground-muted">Completed</dt>
          <dd className="font-mono text-xs">{data.completedAt ?? <Dash />}</dd>
          <dt className="text-foreground-muted">Sent by</dt>
          <dd className="font-mono text-xs">{data.sentBy ?? 'An account since erased'}</dd>
        </dl>
        {running ? (
          <p className="pt-3 text-xs text-foreground-muted">
            Still being sent: reload to see the counts rise. &ldquo;Addressed&rdquo; is the accounts
            handed to the notification engine; each is re-asked for its consent and channels as it
            is delivered, so an account that opted out since is skipped and logged.
          </p>
        ) : null}
      </Panel>

      <Panel title="Message">
        <p className="whitespace-pre-wrap text-sm">{data.body}</p>
      </Panel>

      <Link href={CAMPAIGNS_PATH as Route} className="text-sm text-link hover:underline">
        Back to Campaigns
      </Link>
    </div>
  );
}
