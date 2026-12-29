/**
 * Monetization ▸ Ad Auction & CPC (`MON-2`, `ADS-1`; feature map §39 row "Ad
 * auction & CPC engine"; P95 · TASK-095; PRD §12 q816).
 *
 * P79's auction explained from `GET /admin/ads/rules` (which asks
 * `permission.ad.read`) and edited through the config editor:
 * `rank = eCPM × quality × relevance` with `ads.weights`, CPC/CPM priced first
 * or second by `ads.auction_pricing` (TASK-315, q1515), whose floors and
 * ceilings are the `ad_cpc`/`ad_cpm` fee rows' `min`/`max` (q508), Redis pacing flushed on `ads.flush_cron`, invalid-click filtering
 * (q509), and daily postpaid invoicing on `ads.billing_cron`. The fee rows are
 * Revenue Streams'; the campaign quality is set per campaign.
 */

import type { Metadata } from 'next';

import { SettingsScreen } from '@/components/config/settings-screen';
import { EditorLink, Key } from '@/components/dating/rule-panels';
import { PageHeader, Panel, ReadNotice } from '@/components/panel';
import { AD_CONSOLES } from '@/lib/ad-consoles';
import { can } from '@/lib/operator';
import { adRules } from '@/lib/server/advertising';
import { listConfig } from '@/lib/server/config';
import { currentSession } from '@/lib/server/roles';

export const metadata: Metadata = { title: 'Ad Auction & CPC' };

export default async function AdAuctionPage(): Promise<React.JSX.Element> {
  const [session, rules, settings] = await Promise.all([currentSession(), adRules(), listConfig()]);
  const unset = rules.ok ? rules.data.keys.filter((row) => row.unset).map((row) => row.key) : [];

  return (
    <>
      <PageHeader
        title="Ad Auction & CPC"
        description="How competing ads are ranked and priced per click or thousand views, how spend is paced and billed, and which clicks are not charged."
      />
      <Panel title="How the auction works">
        <div className="space-y-2 text-sm text-foreground-muted">
          <p>
            Each eligible campaign is ranked by <Key>eCPM × quality × relevance</Key>, weighted by{' '}
            <Key>ads.weights</Key>. <Key>ads.auction_pricing</Key> decides what the winner pays: its
            own bid (<Key>first</Key>), or the least that still beats the bidder ranked below it,
            never under the minimum nor over its bid (<Key>second</Key>). A bid below the{' '}
            <Key>ad_cpc</Key> or <Key>ad_cpm</Key> fee row&rsquo;s minimum is refused and above its
            maximum is capped — those rows are edited at{' '}
            <EditorLink href="/monetization/revenue-streams">Revenue Streams</EditorLink>. A
            campaign&rsquo;s quality is set on the campaign, at{' '}
            <EditorLink href="/advertising/campaigns">Advertising ▸ Campaigns</EditorLink>.
          </p>
          <p>
            Spend is counted in Redis and flushed on <Key>ads.flush_cron</Key>; postpaid advertisers
            are invoiced for completed local days on <Key>ads.billing_cron</Key>. A click that{' '}
            <Key>ads.invalid_click_rules</Key> refuses is counted and never charged (q509). A
            declined card is charged again on the days <Key>ads.card_retry_days</Key> states after
            each decline; empty, it never is, and the advertiser pays the invoice by hand (q516). An
            ad credit is taken off the auction spend of an advertiser&rsquo;s next invoice before
            any card is charged.
          </p>
        </div>
        {rules.ok ? (
          unset.length === 0 ? null : (
            <p className="pt-3 text-sm text-warning">
              {`Unset (no row, and no default): ${unset.join(', ')}.`}
            </p>
          )
        ) : (
          <ReadNotice reason={rules.reason} />
        )}
      </Panel>
      <SettingsScreen
        settings={settings}
        canEdit={can(session, 'permission.config.edit')}
        keys={AD_CONSOLES.auction.keys}
        emptyMessage="The auction rows are not in the catalogue this API serves."
      />
    </>
  );
}
