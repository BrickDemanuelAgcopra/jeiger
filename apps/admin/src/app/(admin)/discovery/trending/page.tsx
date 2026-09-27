/**
 * Discovery ▸ Trending (`SRCH-2`, `SRCH-6`; feature map §5 rows
 * "Suggestions/trending" and "Search analytics": "Query analytics dashboard";
 * P95 · TASK-095).
 *
 * The first caller of `GET /admin/search/analytics`: the most searched and the
 * most fruitless queries per UTC day in a window, beside `search.suggestions`
 * (type-ahead and the public trending list's floors) and the trending-topic
 * rows.
 *
 * ## What the numbers are, and what they are not
 *
 * The aggregate carries no account and no session (PRD §12 q67), so a count is
 * **searches, not searchers**, and the public trending floor is a floor on
 * searches — not k-anonymity (P83b). The admin view shows the raw phrases
 * because only staff read it; a phrase reaches the public list only above the
 * floor and only when the PII scrubber leaves it unchanged — a scrubber known
 * to miss a five-digit phone prefix (q578).
 */

import type { Metadata } from 'next';
import { Button, Input } from '@jeiger/ui';
import type { SearchQueryStat } from '@jeiger/contracts';

import { SettingsScreen } from '@/components/config/settings-screen';
import { Key } from '@/components/dating/rule-panels';
import { PageHeader, Panel, ReadNotice } from '@/components/panel';
import { DataTable, Dash } from '@/components/table';
import { DISCOVERY_CONSOLES } from '@/lib/discovery-consoles';
import { financeWindowOf } from '@/lib/monetization-consoles';
import { can } from '@/lib/operator';
import { listConfig } from '@/lib/server/config';
import { currentSession } from '@/lib/server/roles';
import { searchAnalytics } from '@/lib/server/search';

export const metadata: Metadata = { title: 'Trending' };

export default async function TrendingPage({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const params = await searchParams;
  const window = financeWindowOf(one(params['from']), one(params['to']), new Date());
  const [session, analytics, settings] = await Promise.all([
    currentSession(),
    searchAnalytics({ from: window.from, to: window.to }),
    listConfig(),
  ]);

  return (
    <>
      <PageHeader
        title="Trending"
        description="What people search for and what finds nothing, day by day, and the floors a phrase must clear before anybody else is shown it."
        actions={
          <form className="flex items-end gap-2">
            <Input name="from" label="From (UTC)" type="date" defaultValue={window.from} />
            <Input name="to" label="To (UTC)" type="date" defaultValue={window.to} />
            <Button type="submit" size="sm" variant="secondary">
              Show
            </Button>
          </form>
        }
      />
      {window.adjusted ? (
        <output className="block text-sm text-warning">
          That window could not be read, so the default is shown.
        </output>
      ) : null}

      {analytics.ok ? (
        <>
          <Panel
            title="Most searched"
            description={`${analytics.data.totalSearches} searches from ${analytics.data.from} to ${analytics.data.to}, ${analytics.data.totalZeroResultSearches} of them finding nothing. Counts are searches, not people.`}
          >
            <QueryTable rows={analytics.data.topQueries} empty="Nobody searched in this window." />
          </Panel>
          <Panel
            title="Most searched, found nothing"
            description="The half of this dashboard worth acting on: a synonym, a category or a missing listing."
          >
            <QueryTable
              rows={analytics.data.topZeroResultQueries}
              empty="Every search in this window found something."
            />
          </Panel>
        </>
      ) : (
        <Panel title="Query analytics">
          <ReadNotice reason={analytics.reason} />
        </Panel>
      )}

      <Panel title="What reaches the public">
        <p className="text-sm text-foreground-muted">
          <Key>search.suggestions</Key> sets the type-ahead and the public trending list: a phrase
          appears only once enough searches have asked it, and only when the PII scrubber leaves it
          unchanged. That floor counts searches, not searchers — the aggregate knows no account (PRD
          §12 q67) — and the scrubber misses a five-digit phone prefix (q578). Trending{' '}
          <em>topics</em> are a different list, from taxonomy assignments, set by the three{' '}
          <Key>taxonomy.trending_*</Key> rows.
        </p>
      </Panel>

      <SettingsScreen
        settings={settings}
        canEdit={can(session, 'permission.config.edit')}
        keys={DISCOVERY_CONSOLES.trending.keys}
        emptyMessage="The suggestion and trending rows are not in the catalogue this API serves."
      />
    </>
  );
}

function QueryTable({
  rows,
  empty,
}: {
  readonly rows: readonly SearchQueryStat[];
  readonly empty: string;
}): React.JSX.Element {
  return (
    <DataTable
      caption="Queries by day, most searched first"
      empty={empty}
      columns={[
        { key: 'day', header: 'Day', mono: true },
        { key: 'query', header: 'Query' },
        { key: 'type', header: 'Searched', mono: true },
        { key: 'searches', header: 'Searches', numeric: true },
        { key: 'zero', header: 'Found nothing', numeric: true },
      ]}
      rows={rows.map((row) => ({
        key: `${row.day}:${row.entityType ?? '*'}:${row.query}`,
        cells: {
          day: row.day,
          query: row.query,
          type: row.entityType ?? <Dash />,
          searches: row.searches,
          zero: row.zeroResultSearches,
        },
      }))}
    />
  );
}

function one(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}
