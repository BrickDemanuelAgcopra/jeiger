/**
 * Advertising ▸ Placements (`ADS-1`; feature map §26 row "Placements": "Ad
 * inventory manager, premium ad-free entitlement"; P95 · TASK-095).
 *
 * Where an ad may appear is `ads.inventory`, **closed by default** (PRD §12
 * q504): a fresh deployment serves no ad anywhere until an operator opens a
 * placement. "Mobile" is not a placement but the `platforms` targeting
 * dimension (q505). Which subjects each placement takes is `PLACEMENT_SUBJECTS`
 * — data the ad server reads, drawn here rather than restated.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import type { Route } from 'next';
import { AD_PLACEMENTS, PLACEMENT_SUBJECTS } from '@jeiger/contracts';

import { SettingsScreen } from '@/components/config/settings-screen';
import { EditorLink, Key } from '@/components/dating/rule-panels';
import { PageHeader, Panel, ReadNotice } from '@/components/panel';
import { DataTable } from '@/components/table';
import { AD_CONSOLES } from '@/lib/ad-consoles';
import { EMAIL_ADS_PATH, SYNDICATION_PATH } from '@/lib/ad-inventory-consoles';
import { can } from '@/lib/operator';
import { adRules } from '@/lib/server/advertising';
import { listConfig } from '@/lib/server/config';
import { currentSession } from '@/lib/server/roles';

export const metadata: Metadata = { title: 'Placements' };

export default async function PlacementsPage(): Promise<React.JSX.Element> {
  const [session, rules, settings] = await Promise.all([currentSession(), adRules(), listConfig()]);
  const inventory = rules.ok
    ? rules.data.keys.find((row) => row.key === 'ads.inventory')
    : undefined;

  return (
    <>
      <PageHeader
        title="Placements"
        description="Where an ad may appear, what each place may promote, and how long a served ad is cached."
      />
      <Panel
        title="The placements"
        description="Each placement takes the subjects listed; the inventory row decides whether it is open at all."
      >
        <DataTable
          caption="Ad placements and the subjects each may promote"
          empty="No placements are catalogued."
          columns={[
            { key: 'placement', header: 'Placement', mono: true },
            { key: 'subjects', header: 'May promote', mono: true },
          ]}
          rows={AD_PLACEMENTS.map((placement) => ({
            key: placement,
            cells: {
              placement,
              subjects: PLACEMENT_SUBJECTS[placement].join(', '),
            },
          }))}
        />
        <div className="pt-3 text-sm text-foreground-muted">
          {rules.ok ? (
            inventory === undefined || inventory.unset ? (
              <p className="text-warning">
                <Key>ads.inventory</Key> resolves to its closed default: no placement is open, so no
                ad is served anywhere (PRD §12 q504).
              </p>
            ) : (
              <p>
                <Key>ads.inventory</Key> is written:{' '}
                <span className="font-mono text-xs">{JSON.stringify(inventory.value)}</span>
              </p>
            )
          ) : (
            <ReadNotice reason={rules.reason} />
          )}
          <p className="pt-2">
            Somebody whose plan grants <Key>ads.free</Key> is served no ad at all (
            <EditorLink href="/subscriptions/entitlements">Entitlements</EditorLink>);{' '}
            <Key>ads.upgrade_prompt_hours</Key> is how often the Remove ads prompt may appear
            instead. Mobile is a targeting dimension, not a placement (q505).
          </p>
        </div>
      </Panel>
      {/*
       * P106n · §40 gives off-platform and email inventory no node, so they are
       * pages of this one — the inventory manager §26 names (the P55 rule).
       */}
      <Panel
        title="Beyond JEIGER’s own pages"
        description="Two more kinds of inventory, each with its own switch, price and report."
      >
        <ul className="space-y-2 text-sm">
          <li>
            <Link
              className="text-link underline underline-offset-2"
              href={SYNDICATION_PATH as Route}
            >
              Syndication
            </Link>{' '}
            <span className="text-foreground-muted">
              — third-party ad networks carrying opted-in campaigns, and their report.
            </span>
          </li>
          <li>
            <Link className="text-link underline underline-offset-2" href={EMAIL_ADS_PATH as Route}>
              Email ads
            </Link>{' '}
            <span className="text-foreground-muted">
              — newsletter slots, the booking review queue, the frequency cap and the per-slot
              report.
            </span>
          </li>
        </ul>
      </Panel>
      <SettingsScreen
        settings={settings}
        canEdit={can(session, 'permission.config.edit')}
        keys={AD_CONSOLES.placements.keys}
        emptyMessage="The placement rows are not in the catalogue this API serves."
      />
    </>
  );
}
