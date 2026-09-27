/**
 * Discovery ▸ Recommendations (`SRCH-4`, `HOME-2`; feature map §5 row
 * "Personalized/Recommended/Hot & New/Popular/Near you": "Edited at
 * `/admin/config` until Discovery ▸ Recommendations, which is TASK-095's";
 * P95 · TASK-095).
 *
 * P83e's two rows. A shelf is a **pool** (what its name promises) and an
 * **order** (these weights, inside the pool), and they stay apart: with no
 * `recommendation.weights` row — the shipped state — every shelf is a stable
 * daily shuffle per shelf (PRD §12 q576), so writing weights is the first thing
 * that orders anything. "Related searches" are phrases whose *results* overlap,
 * never phrases people searched together (q574): the aggregate knows no
 * account, so co-occurrence cannot be computed.
 */

import type { Metadata } from 'next';
import { DISCOVERY_SHELVES } from '@jeiger/contracts';

import { SettingsScreen } from '@/components/config/settings-screen';
import { Key } from '@/components/dating/rule-panels';
import { PageHeader, Panel } from '@/components/panel';
import { DISCOVERY_CONSOLES } from '@/lib/discovery-consoles';
import { can } from '@/lib/operator';
import { listConfig } from '@/lib/server/config';
import { currentSession } from '@/lib/server/roles';

export const metadata: Metadata = { title: 'Recommendations' };

export default async function RecommendationsPage(): Promise<React.JSX.Element> {
  const [session, settings] = await Promise.all([currentSession(), listConfig()]);

  return (
    <>
      <PageHeader
        title="Recommendations"
        description="The discovery shelves' ordering, per region, and the nightly build of related searches."
      />
      <Panel title="How a shelf is ordered">
        <div className="space-y-2 text-sm text-foreground-muted">
          <p>
            The shelves are{' '}
            {DISCOVERY_SHELVES.map((shelf, index) => (
              <span key={shelf}>
                {index === 0 ? '' : ', '}
                <Key>{shelf}</Key>
              </span>
            ))}
            . Each shelf&rsquo;s name decides what is on it; <Key>recommendation.weights</Key>{' '}
            decides the order inside it, using the same six terms as search ranking. With no row a
            shelf is a stable daily shuffle (PRD §12 q576), so a region with no weights shows no
            ordering at all — deliberately, rather than an ordering nobody chose.
          </p>
          <p>
            <Key>recommendation.related</Key> bounds the nightly build of related searches. Two
            phrases are related when their <em>results</em> overlap, never because the same person
            searched both — the platform does not keep that (q574). A shelf has no &ldquo;next
            page&rdquo; (q577).
          </p>
        </div>
      </Panel>
      <SettingsScreen
        settings={settings}
        canEdit={can(session, 'permission.config.edit')}
        keys={DISCOVERY_CONSOLES.recommendations.keys}
        emptyMessage="The recommendation rows are not in the catalogue this API serves."
      />
    </>
  );
}
