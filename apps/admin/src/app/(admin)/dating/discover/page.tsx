/**
 * Dating ▸ Discover (`DATE-3`; feature map §15 "Feature flag, scheduler,
 * `discover.recommended_count`, model config"; P74).
 *
 * The `discover` block of `GET /admin/dating/consumable-rules`, the flag the
 * tab sits behind, and the `discover.*` rows through the one config editor.
 * The scheduler is `discover.refresh_time` (the Discover day's boundary) and
 * `discover.refresh_cron` (the warming job); the "model config" is
 * `discover.compatibility_weights`, which is inert until a model reads it
 * (PRD §12 q391).
 */

import type { Metadata } from 'next';

import { PageHeader, Panel, ReadNotice } from '@/components/panel';
import { Facts, FlagStates, Key, RuleSettings, json } from '@/components/dating/rule-panels';
import { DATING_CONSOLES } from '@/lib/dating-consoles';
import { can } from '@/lib/operator';
import { listConfig } from '@/lib/server/config';
import { consumableRules } from '@/lib/server/dating';
import { listFlags } from '@/lib/server/flags';
import { currentSession } from '@/lib/server/roles';

export const metadata: Metadata = { title: 'Discover' };

export default async function DiscoverPage(): Promise<React.JSX.Element> {
  const [session, rules, settings, flags] = await Promise.all([
    currentSession(),
    consumableRules(),
    listConfig(),
    listFlags(),
  ]);

  return (
    <>
      <PageHeader
        title="Discover"
        description="The daily Recommended for You set: how many people, when the day turns over, and how the set is drawn from the feed's own pool."
      />

      <Panel title="As Discover resolves it" description="GET /admin/dating/consumable-rules.">
        {rules.ok ? (
          <div className="space-y-3">
            <Facts
              items={[
                ['Recommended per day', String(rules.data.discover.recommendedCount)],
                ['A new day starts at', rules.data.discover.refreshTime],
                ['Warming job', rules.data.discover.refreshCron],
                ['Compatibility weights', json(rules.data.discover.weights)],
              ]}
            />
            <p className="text-xs text-foreground-muted">
              One stored set per Discover day, drawn by the first read; the job only warms it. A
              change to <Key>discover.recommended_count</Key> applies from the next day&rsquo;s set.
              The weights are inert until a model reads them (PRD §12 q391).
            </p>
          </div>
        ) : (
          <ReadNotice reason={rules.reason} />
        )}
      </Panel>

      <FlagStates flags={DATING_CONSOLES.discover.flags} result={flags} />
      <RuleSettings
        console="discover"
        settings={settings}
        canEdit={can(session, 'permission.config.edit')}
      />
    </>
  );
}
