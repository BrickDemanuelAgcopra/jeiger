/**
 * Discovery ▸ Ranking (`SRCH-4`; feature map §5 row "Personalized/Recommended":
 * "Ranking/recommendation models & weights"; P95 · TASK-095).
 *
 * `ranking.weights` and `ranking.scales`, region-scoped, over P83c's view.
 * Six terms and not seven (PRD §12 q572); **unset is not zero** — with no row
 * the engine builds no ranking wrapper at all and orders by relevance alone
 * (q571), so the page says "unset" rather than drawing six zeros.
 */

import type { Metadata } from 'next';
import { SEARCH_RANKING_TERMS } from '@jeiger/contracts';

import { SettingsScreen } from '@/components/config/settings-screen';
import { EditorLink, Facts, Key } from '@/components/dating/rule-panels';
import { PageHeader, Panel, ReadNotice } from '@/components/panel';
import { DISCOVERY_CONSOLES } from '@/lib/discovery-consoles';
import { can } from '@/lib/operator';
import { listConfig } from '@/lib/server/config';
import { currentSession } from '@/lib/server/roles';
import { searchSettings } from '@/lib/server/search';

export const metadata: Metadata = { title: 'Ranking' };

export default async function RankingPage(): Promise<React.JSX.Element> {
  const [session, view, settings] = await Promise.all([
    currentSession(),
    searchSettings(),
    listConfig(),
  ]);

  return (
    <>
      <PageHeader
        title="Ranking"
        description="How much location, interest, date, popularity, quality and sponsorship move a search result, and over what distances and ages each term fades."
      />

      <Panel
        title="Weights in force"
        description="The global row; a region row overrides it there."
      >
        {view.ok ? (
          view.data.rankingWeights === null ? (
            <output className="block text-sm text-warning">
              Unset — no ranking is applied and results are ordered by relevance alone (PRD §12
              q571). Writing a row below turns ranking on.
            </output>
          ) : (
            <Facts
              items={SEARCH_RANKING_TERMS.map((term) => [
                term,
                String(view.data.rankingWeights?.[term] ?? 0),
              ])}
            />
          )
        ) : (
          <ReadNotice reason={view.reason} />
        )}
        {view.ok ? (
          <div className="pt-3">
            <Facts
              items={[
                ['Location fades over', `${view.data.rankingScales.locationScaleKm} km`],
                ['Upcoming fades over', `${view.data.rankingScales.upcomingScaleDays} days`],
                ['Recency fades over', `${view.data.rankingScales.recencyScaleDays} days`],
                ['Popularity reference', String(view.data.rankingScales.popularityReference)],
              ]}
            />
          </div>
        ) : null}
        <p className="pt-3 text-sm text-foreground-muted">
          <Key>sponsorship</Key> lifts a result carrying <Key>featured</Key> — a paid masonry
          placement or an Event Boost — and nothing else; the ad auction is{' '}
          <EditorLink href="/monetization/ad-auction-cpc">
            Monetization ▸ Ad Auction &amp; CPC
          </EditorLink>
          . Discovery&rsquo;s shelves use their own weights, on{' '}
          <EditorLink href="/discovery/recommendations">Recommendations</EditorLink>.
        </p>
      </Panel>

      <SettingsScreen
        settings={settings}
        canEdit={can(session, 'permission.config.edit')}
        keys={DISCOVERY_CONSOLES.ranking.keys}
        emptyMessage="The ranking rows are not in the catalogue this API serves."
      />
    </>
  );
}
