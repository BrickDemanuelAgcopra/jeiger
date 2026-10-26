/**
 * Restaurants ▸ Guest Manager (`RST-2`; feature map §22 row 3, Super Admin
 * column "Entitlement, POS integrations"; P97d · TASK-097d over P97a/P97b's
 * API, ADR-130, ADR-131).
 *
 * ## Explained, then edited through the editors that own it
 *
 * The Guest Manager is an add-on: the `guest_manager` entitlement on the
 * **owner's** plan (edited at Subscriptions ▸ Entitlements), inside the
 * `restaurant` flag. What an operator decides is the platform's rules — how
 * long a party's number may be texted, how many texts a day, which POS
 * adapters a restaurant may choose — and those are the two `guest_manager.*`
 * rows below, through the one config editor. Every figure on the page is the
 * effective answer from `GET /admin/restaurant/rules`, never a restated default.
 *
 * ## Read-only over the restaurants' own rows
 *
 * A guest's profile, an address they gave, a text thread and a to-go order each
 * belong to one restaurant, and no admin read of any of them exists — rightly:
 * a guestbook is a restaurant's list of people and their numbers, and an
 * operator console that browsed it would be a second place that knows who ate
 * where. Which restaurant chose which POS, and who turned auto-remove on, are
 * rows with no admin read either; the page says so and names the question
 * (PRD §12 q879) rather than drawing an empty table.
 */

import type { Metadata } from 'next';

import { SettingsScreen } from '@/components/config/settings-screen';
import { EditorLink, Facts, Key } from '@/components/dating/rule-panels';
import { PageHeader, Panel, ReadNotice } from '@/components/panel';
import { can } from '@/lib/operator';
import { RESTAURANT_CONSOLES } from '@/lib/restaurant-consoles';
import { listConfig } from '@/lib/server/config';
import { restaurantRules } from '@/lib/server/restaurant';
import { currentSession } from '@/lib/server/roles';

export const metadata: Metadata = { title: 'Guest Manager' };

export default async function GuestManagerPage(): Promise<React.JSX.Element> {
  const [session, rules, settings] = await Promise.all([
    currentSession(),
    restaurantRules(),
    listConfig(),
  ]);

  return (
    <>
      <PageHeader
        title="Guest Manager"
        description="The front-of-house add-on: guestbook, visit notes, email capture, two-way texting, to-go tickets, the daily report, auto-remove of a no-show and the POS a restaurant's floor tells. Rules only — every guest, text and order belongs to its restaurant."
      />

      <Panel title="Who has it">
        {rules.ok ? (
          <p className="text-sm text-foreground-muted" data-testid="gm-entitlement">
            A restaurant has the Guest Manager while its <strong>owner&rsquo;s</strong> plan grants{' '}
            <Key>{rules.data.featureKeys[2]}</Key> (
            <EditorLink href="/subscriptions/entitlements">Subscriptions ▸ Entitlements</EditorLink>
            ), inside the <Key>{rules.data.flagKey}</Key> flag (
            <EditorLink href="/system/feature-flags">Feature Flags</EditorLink>). Its team works it
            with <Key>{rules.data.permission}</Key>. The add-on is asked when something is{' '}
            <em>added</em> — a guest&rsquo;s tags or note, an address, a visit note, a text, a to-go
            order, the settings, a floor plan — and never when something is read or finished:
            forgetting an address, moving a to-go order along, seating and clearing all work after a
            plan lapses, so nobody is left holding a bag on the counter or an address they may not
            delete.
          </p>
        ) : (
          <ReadNotice reason={rules.reason} />
        )}
      </Panel>

      <Panel
        title="Two-way texting in force"
        description="One platform-wide row, with no regional override."
      >
        {rules.ok ? (
          <>
            <Facts
              items={[
                [
                  'Texting stays open',
                  `${rules.data.guestManager.texting.windowHours} hours after a booking, party or order closes`,
                ],
                [
                  'A reply joins a thread',
                  `sent to its number within ${rules.data.guestManager.texting.replyWindowHours} hours`,
                ],
                ['Texts per restaurant per day', String(rules.data.guestManager.texting.dailyCap)],
              ]}
            />
            <p className="pt-3 text-sm text-foreground-muted">
              One platform number texts every restaurant&rsquo;s guests, so a reply is matched to
              the most recent text sent to its number. Replies arrive only where Telnyx&rsquo;s
              public key is deployed and its Messaging Profile posts to the inbound webhook (PRD §12
              q869, q1221).
            </p>
          </>
        ) : (
          <ReadNotice reason={rules.reason} />
        )}
      </Panel>

      <Panel title="POS integrations" description="Which tills a restaurant may choose.">
        {rules.ok ? (
          <>
            <Facts
              items={[
                ['Configured adapters', rules.data.guestManager.posProviders.join(', ') || '—'],
                ['Auto-remove, never sooner than', `${rules.data.noShowGraceMinutes} minutes`],
              ]}
            />
            <p className="pt-3 text-sm text-foreground-muted">
              A restaurant chooses among the configured adapters that are also registered in code;{' '}
              <Key>none</Key> is the only one that ships and tells no till anything (PRD §12 q871).
              The no-show grace is edited on{' '}
              <EditorLink href="/restaurants/reservations">Restaurants ▸ Reservations</EditorLink>.
              Which restaurant chose which till, and which turned auto-remove on, have no admin read
              (PRD §12 q879).
            </p>
          </>
        ) : (
          <ReadNotice reason={rules.reason} />
        )}
      </Panel>

      <SettingsScreen
        settings={settings}
        canEdit={can(session, 'permission.config.edit')}
        keys={RESTAURANT_CONSOLES['guest-manager'].keys}
        emptyMessage="The Guest Manager rows are not in the catalogue this API serves."
      />
    </>
  );
}
