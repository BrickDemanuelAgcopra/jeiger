/**
 * One campaign, its status log and its decisions (`ADS-1`, `ADS-2`; P79's
 * `GET /admin/ads/campaigns/:id` and its four writes; P95 · TASK-095).
 *
 * `permission.ad.read` draws it; `permission.ad.manage` draws the forms, and
 * only the ones `adminCampaignDecisions` allows for the status read here. A
 * decision redirects back with a closed-list `?decided=` the page words (P52),
 * because the form that made it may no longer be drawn.
 *
 * TASK-335 · a brand campaign (it promotes an organization) also shows the
 * daily budget its organization stated per location. Read-only: the budgets
 * are the organization's to state, and no document gives an operator the write.
 */

import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { Badge, formatMoney } from '@jeiger/ui';
import { adAverageCostPerClickMinor, adClickThroughRate } from '@jeiger/contracts';
import { z } from 'zod';

import { CsrfField } from '@/components/csrf-field';
import {
  CampaignDecisionForm,
  CampaignQualityForm,
} from '@/components/advertising/campaign-decisions';
import { EditorLink, Facts, Key } from '@/components/dating/rule-panels';
import { PageHeader, Panel, ReadNotice } from '@/components/panel';
import { one } from '@/components/pager';
import { DataTable, Dash } from '@/components/table';
import {
  AD_DECISION_LABELS,
  AD_REVIEW_REASON_LABELS,
  adDecisionOf,
  adminCampaignDecisions,
  campaignReportRange,
  qualityEditable,
} from '@/lib/ad-consoles';
import { can } from '@/lib/operator';
import { adCampaign, adCampaignLocationBudgets, adCampaignReport } from '@/lib/server/advertising';
import { adPlacementLabel } from '@/lib/value-driver-consoles';
import { currentSession } from '@/lib/server/roles';

export const metadata: Metadata = { title: 'Campaign' };

/** A ratio with nothing under it is a dash, never 0%. */
function rateText(rate: number | null): string {
  return rate === null ? '—' : `${(rate * 100).toFixed(2)}%`;
}

function moneyOrDash(minor: number | null, currency: string): string {
  return minor === null ? '—' : formatMoney(minor, currency);
}

export default async function CampaignPage({
  params,
  searchParams,
}: {
  readonly params: Promise<{ readonly campaignId: string }>;
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const { campaignId } = await params;
  if (!z.uuid().safeParse(campaignId).success) notFound();
  const decided = adDecisionOf(one((await searchParams)['decided']));
  // TASK-320 · the last thirty UTC days of the report its advertiser reads.
  const range = campaignReportRange(new Date());
  const [session, detail, report] = await Promise.all([
    currentSession(),
    adCampaign(campaignId),
    adCampaignReport(campaignId, range),
  ]);
  if (!detail.ok && detail.reason === 'not_found') notFound();

  if (!detail.ok) {
    return (
      <>
        <PageHeader title="Campaign" />
        <Panel title="Campaign">
          <ReadNotice reason={detail.reason} />
        </Panel>
      </>
    );
  }

  const { campaign, transitions, reviewReason } = detail.data;
  // Only a brand campaign has a budget per location; nothing is asked for the rest.
  const locationBudgets =
    campaign.subject.type === 'organization' ? await adCampaignLocationBudgets(campaign.id) : null;
  const decisions = adminCampaignDecisions(campaign.status, campaign.kind);
  const canDecide = can(session, 'permission.ad.manage');

  return (
    <>
      <PageHeader
        title={campaign.name}
        description={`${campaign.kind} · ${campaign.objective} · created ${campaign.createdAt.slice(0, 10)}`}
      />
      {decided === undefined ? null : (
        <output className="block text-sm text-success">
          {decided === 'quality'
            ? 'Quality saved.'
            : `${AD_DECISION_LABELS[decided]}: recorded, and the campaign is now ${campaign.status}.`}
        </output>
      )}

      <Panel title="The campaign">
        <Facts
          items={[
            ['Status', campaign.status],
            ['Status note', campaign.statusNote ?? '—'],
            [
              'Bought by',
              campaign.owner === null
                ? 'erased account'
                : `${campaign.owner.type} ${campaign.owner.id}`,
            ],
            ['Promotes', `${campaign.subject.type} ${campaign.subject.id}`],
            ['Placements', campaign.placements.join(', ') || '—'],
            [
              'Bid',
              campaign.bidMinor === null
                ? '—'
                : `${formatMoney(campaign.bidMinor, campaign.currency)} ${campaign.bidModel ?? ''}`,
            ],
            [
              'Daily budget',
              campaign.dailyBudgetMinor === null
                ? '—'
                : formatMoney(campaign.dailyBudgetMinor, campaign.currency),
            ],
            [
              'Price paid',
              campaign.priceMinor === null
                ? '—'
                : formatMoney(campaign.priceMinor, campaign.currency),
            ],
            [
              'Runs',
              campaign.startsAt === null
                ? 'not yet'
                : `${campaign.startsAt} → ${campaign.endsAt ?? '…'}`,
            ],
          ]}
        />
      </Panel>

      <Panel
        title="Performance"
        description={`${range.from} to ${range.to} (UTC). Invalid clicks are counted and never charged.`}
      >
        {report.ok ? (
          <div className="flex flex-col gap-4" data-testid="campaign-performance">
            <Facts
              items={[
                ['Impressions', String(report.data.totals.impressions)],
                ['Clicks charged', String(report.data.totals.clicks)],
                ['Invalid clicks', String(report.data.totals.invalidClicks)],
                ['Click-through rate', rateText(adClickThroughRate(report.data.totals))],
                ['Spend', formatMoney(report.data.totals.spendMinor, report.data.currency)],
                [
                  'Average cost per click',
                  moneyOrDash(adAverageCostPerClickMinor(report.data.totals), report.data.currency),
                ],
                ['Leads', String(report.data.totals.leads)],
              ]}
            />
            <DataTable
              caption="The campaign by day and placement"
              empty="Nothing was served in this window."
              columns={[
                { key: 'day', header: 'Day', mono: true },
                { key: 'placement', header: 'Placement' },
                { key: 'impressions', header: 'Impressions', numeric: true },
                { key: 'clicks', header: 'Clicks', numeric: true },
                { key: 'invalid', header: 'Invalid', numeric: true },
                { key: 'spend', header: 'Spend', numeric: true },
              ]}
              rows={report.data.days.map((day) => ({
                key: `${day.day}:${day.placement}`,
                cells: {
                  day: day.day,
                  placement: adPlacementLabel(day.placement),
                  impressions: String(day.impressions),
                  clicks: String(day.clicks),
                  invalid: String(day.invalidClicks),
                  spend: formatMoney(day.spendMinor, report.data.currency),
                },
              }))}
            />
          </div>
        ) : (
          <ReadNotice reason={report.reason} />
        )}
      </Panel>

      {locationBudgets === null ? null : (
        <Panel
          title="Budget per location"
          description="What the organization set for each location, per day of the contract's timezone. A location that reaches its budget stops being drawn for the day and the others carry on; a location not listed is limited only by the contract line. Stated by the organization in its own console, not here."
        >
          {locationBudgets.ok ? (
            <div data-testid="campaign-location-budgets">
              <DataTable
                caption="The daily budget of each location that states one"
                empty="No location has a budget of its own: the contract line's cap is shared by all of them."
                columns={[
                  { key: 'location', header: 'Location (listing)', mono: true },
                  { key: 'budget', header: 'Daily budget', numeric: true },
                ]}
                rows={locationBudgets.data.budgets.map((row) => ({
                  key: row.businessId,
                  cells: {
                    location: row.businessId,
                    budget: formatMoney(row.dailyBudgetMinor, campaign.currency),
                  },
                }))}
              />
            </div>
          ) : (
            <ReadNotice reason={locationBudgets.reason} />
          )}
        </Panel>
      )}

      <Panel title="Creative" description="What a viewer sees, and the review of it.">
        <Facts
          items={[
            ['Headline', campaign.creative.headline],
            ['Body', campaign.creative.body ?? '—'],
            ['Image', campaign.creative.imageMediaId ?? '—'],
            ['Review', campaign.creative.reviewStatus],
            ['Rule', reviewReason === null ? '—' : AD_REVIEW_REASON_LABELS[reviewReason]],
            ['Review note', campaign.creative.reviewNote ?? '—'],
            ['Quality', String(campaign.creative.quality)],
          ]}
        />
      </Panel>

      <Panel
        title="Decide"
        description="Every decision is recorded in the audit log and in the status history below."
      >
        {!canDecide ? (
          <p className="text-sm text-foreground-muted">
            Deciding on a campaign needs <Key>permission.ad.manage</Key>.
          </p>
        ) : (
          <div className="space-y-4">
            {decisions.length === 0 ? (
              <p className="text-sm text-foreground-muted">
                A campaign that is <Key>{campaign.status}</Key> has no decision for an operator: it
                is the advertiser&rsquo;s or the system&rsquo;s to move.
              </p>
            ) : (
              decisions.map((decision) => (
                <CampaignDecisionForm
                  key={decision}
                  csrfField={<CsrfField />}
                  campaignId={campaign.id}
                  from={campaign.status}
                  decision={decision}
                />
              ))
            )}
            {qualityEditable(campaign.status) ? (
              <CampaignQualityForm
                csrfField={<CsrfField />}
                campaignId={campaign.id}
                quality={campaign.creative.quality}
              />
            ) : null}
          </div>
        )}
      </Panel>

      <Panel title="Status history" description="Append-only; oldest first.">
        <DataTable
          caption="Every status move this campaign made"
          empty="No moves recorded."
          columns={[
            { key: 'at', header: 'When (UTC)', mono: true },
            { key: 'move', header: 'Move' },
            { key: 'actor', header: 'By', mono: true },
            { key: 'note', header: 'Note' },
          ]}
          rows={transitions.map((entry, index) => ({
            key: `${entry.at}:${String(index)}`,
            cells: {
              at: entry.at.slice(0, 19).replace('T', ' '),
              move: (
                <span className="flex items-center gap-1">
                  {entry.from === null ? null : (
                    <>
                      <Badge mono size="sm">
                        {entry.from}
                      </Badge>
                      →
                    </>
                  )}
                  <Badge mono size="sm">
                    {entry.to}
                  </Badge>
                </span>
              ),
              actor:
                entry.actorId === null ? entry.actorType : `${entry.actorType} ${entry.actorId}`,
              note: entry.note ?? <Dash />,
            },
          }))}
        />
        <p className="pt-3 text-sm">
          <EditorLink href="/advertising/campaigns">Back to the review queue</EditorLink>
        </p>
      </Panel>
    </>
  );
}
