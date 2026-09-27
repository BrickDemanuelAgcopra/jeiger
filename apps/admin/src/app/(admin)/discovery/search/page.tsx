/**
 * Discovery ▸ Search (`SRCH-1`, `SRCH-2`; feature map §5 rows "Keyword/category/
 * location search", "NL/voice/semantic" and "Visibility toggles"; P95 ·
 * TASK-095).
 *
 * The first caller of P83b's `GET /admin/search/settings` and of `POST
 * /admin/search/rebuild` beside `…/reindex` (TASK-083d's line left both here).
 * The effective view is the route's; the rows are edited through the config
 * editor (`lib/discovery-consoles.ts` says why), and `search.vector`/`search.nl`
 * are AI ▸ Search's, explained and linked.
 *
 * ## Rebuild, not reindex, after a mapping or synonym change
 *
 * A reindex refreshes documents in place. `search.synonyms` is an index
 * setting and `search.vector` a mapping, so both need a **rebuild** (a new
 * index and an alias swap) — and a reindex after a vector change is worse than
 * nothing, because the strict mapping refuses every document it touches. The
 * panel says so beside the two buttons.
 */

import type { Metadata } from 'next';

import { SettingsScreen } from '@/components/config/settings-screen';
import { CsrfField } from '@/components/csrf-field';
import { EditorLink, Facts, Key, json } from '@/components/dating/rule-panels';
import { ReindexForm } from '@/components/discovery/discovery-forms';
import { PageHeader, Panel, ReadNotice } from '@/components/panel';
import { DISCOVERY_CONSOLES } from '@/lib/discovery-consoles';
import { can } from '@/lib/operator';
import { listConfig } from '@/lib/server/config';
import { currentSession } from '@/lib/server/roles';
import { searchSettings } from '@/lib/server/search';

export const metadata: Metadata = { title: 'Search' };

export default async function DiscoverySearchPage(): Promise<React.JSX.Element> {
  const [session, view, settings] = await Promise.all([
    currentSession(),
    searchSettings(),
    listConfig(),
  ]);

  return (
    <>
      <PageHeader
        title="Search"
        description="How the engine matches a query: synonyms, typo tolerance, which indexes exist, the keyword–semantic blend and voice search."
      />

      <Panel title="In force" description="As the search module resolves each row, globally.">
        {view.ok ? (
          <Facts
            items={[
              ['Synonym rules', String(view.data.synonyms.length)],
              [
                'Typo tolerance',
                view.data.typoTolerance.enabled
                  ? `on · fuzziness ${view.data.typoTolerance.fuzziness}`
                  : 'off',
              ],
              [
                'Indexes maintained',
                Object.entries(view.data.indexRules)
                  .filter(([, on]) => on)
                  .map(([type]) => type)
                  .join(', ') || 'none',
              ],
              [
                'Hybrid blend',
                view.data.hybrid.enabled
                  ? `on · keyword ${view.data.hybrid.weights.keyword} / semantic ${view.data.hybrid.weights.semantic}`
                  : 'off',
              ],
              ['Vector mapping', json(view.data.vector)],
              ['Natural language', view.data.naturalLanguage.enabled ? 'on' : 'off'],
              ['Voice search', view.data.voice.enabled ? 'on' : 'off'],
              ['Open-now horizon', `${view.data.openNowHorizonDays} days`],
            ]}
          />
        ) : (
          <ReadNotice reason={view.reason} />
        )}
        <p className="pt-3 text-sm text-foreground-muted">
          <Key>search.vector</Key> and <Key>search.nl</Key> are edited at{' '}
          <EditorLink href="/ai/search">AI ▸ Search</EditorLink>, beside the model capability they
          need. <Key>people</Key> is maintained for the dating deck and never searched publicly.
          Suggestions and trending are{' '}
          <EditorLink href="/discovery/trending">Discovery ▸ Trending</EditorLink>.
        </p>
      </Panel>

      <Panel
        title="Reindex or rebuild"
        description="A reindex refreshes documents in place — enough after a listing or taxonomy change. A rebuild makes a new index and swaps the alias — needed after a synonym change, and the only safe step after a vector change."
      >
        {can(session, 'permission.search.edit') ? (
          <ReindexForm csrfField={<CsrfField />} />
        ) : (
          <p className="text-sm text-foreground-muted">
            Queuing either needs <Key>permission.search.edit</Key>.
          </p>
        )}
      </Panel>

      <SettingsScreen
        settings={settings}
        canEdit={can(session, 'permission.config.edit')}
        keys={DISCOVERY_CONSOLES.search.keys}
        emptyMessage="None of the search rows are in the catalogue this API serves."
      />
    </>
  );
}
