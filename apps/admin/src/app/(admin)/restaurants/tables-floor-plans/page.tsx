/**
 * Restaurants ▸ Tables/Floor Plans (`RST-2`; feature map §22 row 3 "Full FOH
 * console: table mgmt, floor plans, assignment, statuses, course status,
 * server sections"; P97d · TASK-097d over P97a's API, ADR-130).
 *
 * The floor — rooms drawn to scale, sections, tables, who is sitting where — is
 * each restaurant's own, drawn and worked on its Floor tab under its lock. No
 * document names an operator decision over any of it, and no admin read of a
 * restaurant's floor exists (PRD §12 q879), so this node explains what decides
 * who may draw one and edits the one platform row the floor reads: the courses
 * a seated table moves through.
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

export const metadata: Metadata = { title: 'Tables/Floor Plans' };

export default async function TablesFloorPlansPage(): Promise<React.JSX.Element> {
  const [session, rules, settings] = await Promise.all([
    currentSession(),
    restaurantRules(),
    listConfig(),
  ]);

  return (
    <>
      <PageHeader
        title="Tables/Floor Plans"
        description="Rooms, sections and tables a restaurant draws for its floor, and the courses a seated table moves through. Rules only — every floor belongs to its restaurant."
      />

      <Panel title="Who may draw a floor">
        {rules.ok ? (
          <p className="text-sm text-foreground-muted" data-testid="floor-entitlement">
            Drawing a room, a section or a table and setting tables aside for a booking need{' '}
            <Key>{rules.data.featureKeys[2]}</Key> on the owner&rsquo;s plan (
            <EditorLink href="/subscriptions/entitlements">Subscriptions ▸ Entitlements</EditorLink>
            ). Seating a party, clearing a table, moving its course along, blocking a table and
            releasing one never do: a restaurant whose add-on lapsed finishes tonight with the floor
            it has. Kiosks count a table as free unless it is set aside for a booking starting
            within {rules.data.kiosk.freeTableHorizonMinutes} minutes (
            <EditorLink href="/restaurants/kiosks">Restaurants ▸ Kiosks</EditorLink>).
          </p>
        ) : (
          <ReadNotice reason={rules.reason} />
        )}
      </Panel>

      <Panel title="Courses in force" description="Global; empty means the floor tracks no course.">
        {rules.ok ? (
          <Facts
            items={[
              [
                'In order',
                rules.data.guestManager.courseStatuses.join(' → ') || 'none — no course is tracked',
              ],
            ]}
          />
        ) : (
          <ReadNotice reason={rules.reason} />
        )}
        <p className="pt-3 text-sm text-foreground-muted">
          Keys, so a host reads them in their own language. A key the restaurant app has no words
          for is shown as the key itself. No admin read of any restaurant&rsquo;s rooms, tables or
          seatings exists (PRD §12 q879).
        </p>
      </Panel>

      <SettingsScreen
        settings={settings}
        canEdit={can(session, 'permission.config.edit')}
        keys={RESTAURANT_CONSOLES['tables-floor-plans'].keys}
        emptyMessage="The course row is not in the catalogue this API serves."
      />
    </>
  );
}
