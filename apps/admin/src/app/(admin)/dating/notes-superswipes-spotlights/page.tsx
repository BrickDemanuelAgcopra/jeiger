/**
 * Dating ▸ Notes/SuperSwipes/Spotlights (`DATE-5`; feature map §15 rows 7–9;
 * P74).
 *
 * The three paid signals: their weekly grants (plan cells), the keys they read
 * (a Note's length, Spotlight's window and multiplier — both of which ship
 * unset and refuse a Spotlight until written, PRD §12 q390), and the wallet
 * sweep. The packs and their regional prices are Subscriptions ▸ Consumables,
 * which P68 built; this page links there rather than restating it.
 */

import type { Metadata } from 'next';

import { PageHeader, Panel, ReadNotice } from '@/components/panel';
import { EditorLink, Facts, GrantList, Key, RuleSettings } from '@/components/dating/rule-panels';
import { DATING_CONSOLES, RULE_EDITORS } from '@/lib/dating-consoles';
import { can } from '@/lib/operator';
import { listConfig } from '@/lib/server/config';
import { consumableRules } from '@/lib/server/dating';
import { currentSession } from '@/lib/server/roles';

export const metadata: Metadata = { title: 'Notes/SuperSwipes/Spotlights' };

export default async function PaidSignalsPage(): Promise<React.JSX.Element> {
  const [session, rules, settings] = await Promise.all([
    currentSession(),
    consumableRules(),
    listConfig(),
  ]);

  return (
    <>
      <PageHeader
        title="Notes/SuperSwipes/Spotlights"
        description="The three signals a dater spends credits on. A weekly allowance comes from the plan; more comes in packs; both land in one wallet, and the allowance is spent first."
      />

      <Panel title="As the wallet resolves it" description="GET /admin/dating/consumable-rules.">
        {rules.ok ? (
          <div className="space-y-3">
            <Facts
              items={[
                ['A Note holds at most (characters)', String(rules.data.notes.maxLength)],
                [
                  'A Spotlight lasts (minutes)',
                  rules.data.spotlight.minutes === null
                    ? 'unset'
                    : String(rules.data.spotlight.minutes),
                ],
                [
                  'A Spotlight multiplies ranking by',
                  rules.data.spotlight.multiplier === null
                    ? 'unset'
                    : String(rules.data.spotlight.multiplier),
                ],
              ]}
            />
            {rules.data.spotlight.configured ? null : (
              <output className="block text-sm text-warning">
                Spotlight is not configured: both <Key>dating.spotlight_minutes</Key> and{' '}
                <Key>dating.spotlight_multiplier</Key> need a row, and until then every Spotlight is
                refused before a credit is spent (PRD §12 q390).
              </output>
            )}
            <p className="text-xs text-foreground-muted">
              A SuperSwipe <em>is</em> the like — it spends a SuperSwipe and no daily like, and
              tells the other person someone did without naming them. A Note is a like carrying
              words, reviewed before it is written when Review Before You Send is on.
            </p>
          </div>
        ) : (
          <ReadNotice reason={rules.reason} />
        )}
      </Panel>

      <GrantList grants={DATING_CONSOLES['notes-superswipes-spotlights'].grants}>
        Each is a weekly <Key>quota</Key> cell: the week&rsquo;s allowance becomes an expiring
        wallet lot at the first touch of the period.
      </GrantList>

      <Panel title="Packs and prices">
        <p className="text-sm text-foreground-muted">
          The packs people can buy and their regional prices are{' '}
          <EditorLink href={RULE_EDITORS.consumables}>Subscriptions ▸ Consumables</EditorLink>. Both
          lists ship empty, so nothing is for sale until somebody creates, prices and switches a
          pack on.
        </p>
      </Panel>

      <RuleSettings
        console="notes-superswipes-spotlights"
        settings={settings}
        canEdit={can(session, 'permission.config.edit')}
      />
    </>
  );
}
