/**
 * Dating ▸ People Feed (`DATE-1`; feature map §15 "Feed config, quota
 * manager, reset scheduler, entitlements, interaction rules"; P74).
 *
 * `GET /admin/dating/feed-rules` explains what the feed runs on — the like
 * quota's stored rows (none means likes are refused), the reset boundary, the
 * two grants and the candidate engine's keys — and the same keys follow
 * through the one config editor. "Interaction rules" names nothing any
 * document defines (PRD §12 q376), so there is no block for it.
 */

import type { Metadata } from 'next';

import { PageHeader, Panel, ReadNotice } from '@/components/panel';
import {
  Facts,
  GrantList,
  Key,
  RuleSettings,
  StoredRows,
  json,
} from '@/components/dating/rule-panels';
import { DATING_CONSOLES } from '@/lib/dating-consoles';
import { can } from '@/lib/operator';
import { listConfig } from '@/lib/server/config';
import { feedRules } from '@/lib/server/dating';
import { currentSession } from '@/lib/server/roles';

export const metadata: Metadata = { title: 'People Feed' };

export default async function PeopleFeedPage(): Promise<React.JSX.Element> {
  const [session, rules, settings] = await Promise.all([
    currentSession(),
    feedRules(),
    listConfig(),
  ]);
  const canEdit = can(session, 'permission.config.edit');

  return (
    <>
      <PageHeader
        title="People Feed"
        description="Who a dater is shown and how many likes they get a day: the like quota and when it resets, the grants that lift it, and the candidate engine's weights, pool and cache."
      />

      <Panel title="As the feed resolves it" description="GET /admin/dating/feed-rules.">
        {rules.ok ? (
          <div className="space-y-4">
            <section className="space-y-1.5" aria-labelledby="like-quota">
              <h3 id="like-quota" className="text-sm font-medium">
                Daily like quota — <Key>{rules.data.likeQuota.key}</Key>
              </h3>
              <StoredRows
                rows={rules.data.likeQuota.rows}
                none="No row at any scope — every like is refused (503 unconfigured) until one is written. The key has no default on purpose."
              />
              <p className="text-xs text-foreground-muted">
                Counted as <Key>{rules.data.likeQuota.counterKey}</Key>; a plan-scoped row wins over
                the global one for that plan&rsquo;s subscribers.
              </p>
            </section>
            <Facts
              items={[
                ['Resets at midnight in', rules.data.reset.timeZone],
                ['Reset job', rules.data.reset.resetCron],
                ['Reconcile job', rules.data.reset.reconcileCron],
                ['Ranking weights', json(rules.data.engine.weights)],
                ['Candidate pool', String(rules.data.engine.poolSize)],
                ['Page cache (seconds)', String(rules.data.engine.cacheSeconds)],
                [
                  'Hidden when Date Mode is off',
                  rules.data.engine.hiddenWhenModeOff ? 'yes' : 'no',
                ],
              ]}
            />
            <p className="text-xs text-foreground-muted">
              &ldquo;Interaction rules&rdquo; in feature map §15 names nothing a document defines
              (PRD §12 q376), so none are shown.
            </p>
          </div>
        ) : (
          <ReadNotice reason={rules.reason} />
        )}
      </Panel>

      <GrantList grants={DATING_CONSOLES['people-feed'].grants}>
        <Key>dating.likes.unlimited</Key> bypasses the quota; <Key>dating.backtrack</Key> undoes the
        last live pass.
      </GrantList>

      <RuleSettings console="people-feed" settings={settings} canEdit={canEdit} />
    </>
  );
}
