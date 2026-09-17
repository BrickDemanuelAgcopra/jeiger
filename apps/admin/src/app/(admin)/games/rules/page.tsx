/**
 * Games ▸ Rules (`RPS-3`, `RPS-7`; feature map §13 "Gamification config",
 * §40; P64).
 *
 * Every `rps.*` row, through the one editor the console has for a config
 * row — the `trust-safety/rules` arrangement. Explained here, decided by
 * `permission.config.edit`; nothing on this page is a second editor.
 */

import type { Metadata } from 'next';

import { SettingsScreen } from '@/components/config/settings-screen';
import { PageHeader, Panel } from '@/components/panel';
import { can } from '@/lib/operator';
import { listConfig } from '@/lib/server/config';
import { currentSession } from '@/lib/server/roles';

export const metadata: Metadata = { title: 'Rules' };

export default async function GameRulesPage(): Promise<React.JSX.Element> {
  const [session, settings] = await Promise.all([currentSession(), listConfig()]);
  const canEdit = session !== undefined && can(session, 'permission.config.edit');

  return (
    <>
      <PageHeader
        title="Rules"
        description="How long a pick window is, how many cycles a match takes, when the reminders go, what an outage falls back to — and, since P64, how a player is ranked, which badges the figures earn, and what the cheat scan looks for. Configuration rather than code."
      />

      <Panel title="What changing these does">
        <p className="text-sm text-foreground-muted">
          <span className="font-mono">rps.best_of</span> and{' '}
          <span className="font-mono">rps.cycle_minutes</span> are copied onto a game when it is
          created, so a change applies to the next challenge and never to a match two people are
          already playing. <span className="font-mono">rps.leaderboard</span> and{' '}
          <span className="font-mono">rps.badge_thresholds</span> are read by the nightly job (
          <span className="font-mono">rps.stats_cron</span>) and by a rebuild from the Leaderboards
          screen; a raised badge threshold revokes what it no longer earns, except where an
          administrator granted the badge by hand.{' '}
          <span className="font-mono">rps.cheat_rules</span> is what the scan calls a timing
          anomaly; a finding is a Trust &amp; Safety case, never an action.
        </p>
      </Panel>

      <SettingsScreen
        settings={settings}
        canEdit={canEdit}
        prefixes={['rps.']}
        emptyMessage="No RPS settings are catalogued, which means the config seed has not been run against this database."
      />
    </>
  );
}
