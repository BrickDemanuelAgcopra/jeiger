/**
 * Trust & Safety ▸ Rules (`TS-1`, `TS-2`, feature map §38, §40).
 *
 * Eight configuration rows that decide how the whole desk behaves: which queue
 * a report routes to, how far a case can be escalated, when reports
 * auto-escalate, how long somebody has to appeal and how many times, how long a
 * restriction lasts by default, how often one account may report, and how much
 * evidence one report may carry.
 *
 * They are `config` rows rather than constants for the reason CLAUDE.md gives:
 * a product rule that lives in code is a rule that needs a deploy to change,
 * and these are the ones a moderation team tunes in response to what is
 * actually happening.
 *
 * `SettingsScreen` is the console for a config family. Building a bespoke
 * editor here would be a second place for the scope field, the catalogue
 * validator and the audit call to be forgotten.
 */

import type { Metadata } from 'next';

import { SettingsScreen } from '@/components/config/settings-screen';
import { PageHeader, Panel } from '@/components/panel';
import { can } from '@/lib/operator';
import { listConfig } from '@/lib/server/config';
import { currentSession } from '@/lib/server/roles';

export const metadata: Metadata = { title: 'Rules' };

export default async function TrustRulesPage(): Promise<React.JSX.Element> {
  const [session, settings] = await Promise.all([currentSession(), listConfig()]);
  const canEdit = session !== undefined && can(session, 'permission.config.edit');

  return (
    <>
      <PageHeader
        title="Rules"
        description="How reports route, how far a case escalates, how long an appeal window is, and how long a restriction lasts. Configuration rather than code, so a moderation team can tune them against what is happening."
      />

      <Panel title="What changing these does">
        <p className="text-sm text-foreground-muted">
          <span className="font-mono">trust.routing_rules</span> decides which desk a report lands
          on and is read per report, so a change applies to the next one.{' '}
          <span className="font-mono">trust.case_max_tier</span> is what makes escalating at the top
          a refusal — without a ceiling a case can always be escalated and is therefore never
          decided. <span className="font-mono">trust.restriction_default_days</span> is the duration
          an enforcement gets when the moderator names none, and it is read at the moment of the
          action: changing it does not shorten a restriction already imposed.
        </p>
      </Panel>

      <SettingsScreen
        settings={settings}
        canEdit={canEdit}
        prefixes={['trust.']}
        emptyMessage="No trust settings are catalogued, which means the config seed has not been run against this database."
      />
    </>
  );
}
