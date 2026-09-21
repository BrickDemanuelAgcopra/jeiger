/**
 * AI ▸ Search (`AI-1`, `SRCH-2`, feature map §5, §33, §40 · P84d).
 *
 * Two config rows and one capability, and the interesting thing about all three
 * is how differently they fail.
 *
 * `search.vector` is a **mapping** switch. P83b found the trap the hard way:
 * a `dynamic: 'strict'` mapping rejects a whole document over one unknown
 * field, so turning semantic search on and reindexing in place does not fail to
 * add the vector — it stops indexing every row it touches. That is why the
 * rebuild that changes a mapping dual-writes through a second alias, and why
 * this screen says so rather than presenting the switch as a preference.
 *
 * `search.nl` is a **query** switch and costs a model call per search that uses
 * it, which is a vendor bill rather than a feature ceiling — so what bounds it
 * is a cache and a bucket on the route, not a plan.
 *
 * `embed` is the capability both need. Without a provider for it the rows can
 * be set to anything and nothing changes, which is exactly the "it is on and
 * nothing happens" question this section exists to answer.
 */

import type { Metadata } from 'next';

import { AiConsoleRules, CapabilityPanel } from '@/components/ai/ai-panels';
import { EditorLink, Key } from '@/components/dating/rule-panels';
import { PageHeader, Panel } from '@/components/panel';
import { AI_RULE_EDITORS } from '@/lib/ai-consoles';
import { can } from '@/lib/operator';
import { aiStatus } from '@/lib/server/ai';
import { listConfig } from '@/lib/server/config';
import { listFlags } from '@/lib/server/flags';
import { currentSession } from '@/lib/server/roles';

export const metadata: Metadata = { title: 'Search' };

export default async function AiSearchPage(): Promise<React.JSX.Element> {
  const [session, status, settings, flags] = await Promise.all([
    currentSession(),
    aiStatus(),
    listConfig(),
    listFlags(),
  ]);

  return (
    <>
      <PageHeader
        title="Search"
        description="Semantic search and natural-language queries — the two places a model touches discovery. One reshapes the index and one reshapes a query, and they fail in completely different ways."
      />

      <CapabilityPanel status={status} only={['embed', 'chat', 'transcribe']} />

      <Panel
        title="Turning semantic search on is an index change, not a setting"
        description="Read this before editing search.vector below."
      >
        <div className="space-y-3 text-sm text-foreground-muted">
          <p>
            A strict mapping <strong>rejects the whole document</strong> over one unknown field. So
            enabling the vector and running an in-place reindex does not quietly fail to add
            embeddings — it stops indexing every row it touches, and search goes empty behind you.
            The rebuild that can change a mapping buys its alias swap back by dual-writing through a
            second alias, which is why a rebuild is the operation and a toggle is not.
          </p>
          <p>
            With no <Key>embed</Key> provider configured above, the row can be set and nothing
            happens at all. The blend weights and the scales that order results are{' '}
            <EditorLink href="/discovery/ranking">Discovery ▸ Ranking</EditorLink>&rsquo;s, and they
            ship with <strong>no default</strong> — an unweighted deployment runs byte for byte the
            query it ran before.
          </p>
        </div>
      </Panel>

      <Panel
        title="Natural-language and voice search"
        description="A model call on a read path, which is a vendor bill rather than a feature."
      >
        <div className="space-y-3 text-sm text-foreground-muted">
          <p>
            <Key>search.nl</Key> turns a typed sentence into filters, and voice search transcribes
            first. Both are cached by a normalised key and bounded by the caller&rsquo;s own race,
            and both <strong>degrade to what the platform did before</strong> rather than refusing —
            a search that cannot be interpreted is still a search.
          </p>
          <p>
            Neither names a feature key. §29 sells no tier of either, so a key would refuse every
            account at <span className="font-mono">can()</span>&rsquo;s{' '}
            <span className="font-mono">plan</span> step; what replaces it is a session and a bucket
            sized for the bill, on the route where a reviewer sees it. What that costs is on{' '}
            <EditorLink href={AI_RULE_EDITORS.usage}>AI ▸ Usage/Cost</EditorLink>, sliced by prompt.
          </p>
          <p className="text-xs">
            One privacy note worth keeping visible: the suggestion aggregate carries no account id,
            so its floor counts <strong>searches, not searchers</strong>. It is not k-anonymity and
            cannot be without attributing a query to somebody — the scrubber is the half no count
            can do.
          </p>
        </div>
      </Panel>

      <AiConsoleRules
        console="search"
        settings={settings}
        flags={flags}
        canEdit={can(session, 'permission.config.edit')}
      />
    </>
  );
}
