/**
 * The Events section landing — and §11's Super Admin column, which has no §40
 * node of its own (feature map §11, §40; `EVT-1`, `EVT-3`).
 *
 * > "Enable each type, entitlement per type" · "Character limits, editor rules,
 * > … max topics"
 *
 * Those are two panels, and they belong on a real destination rather than on an
 * invented nav child: `lib/nav.ts` is compared against §40 line for line by a
 * test, and adding *Events ▸ Rules* to hang them off would break the one thing
 * keeping the catalogue honest. A section landing is already a page the sidebar
 * links, so it is where they go — with the section index beneath them.
 *
 * ## Both panels are read-only, and say where the switch is
 *
 * A kind is creatable when its **feature key** is entitled and its **flag** is
 * on. Neither of those is edited here: the matrix is Subscriptions ▸
 * Entitlements and the flag is System ▸ Feature Flags, each with its own
 * permission and its own audit trail. What this screen adds is the *pairing* —
 * which nothing else shows, because nothing else knows both halves belong to
 * one question.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import { Badge } from '@jeiger/ui';

import { PageHeader, Panel, ReadNotice } from '@/components/panel';
import { SectionIndex } from '@/components/shell/section-index';
import { DataTable } from '@/components/table';
import { navSectionOf } from '@/lib/nav';
import { eventRules } from '@/lib/server/community';
import { currentSession } from '@/lib/server/roles';

export const metadata: Metadata = { title: 'Events' };

export default async function EventsSectionPage(): Promise<React.JSX.Element> {
  const [session, rules] = await Promise.all([currentSession(), eventRules()]);
  const section = navSectionOf('/events');

  return (
    <>
      <PageHeader
        title="Events"
        description="Every event on the platform, the cost-share negotiations they carry and the venue bookings they produce — plus the two rules §11 gives the Super Admin: which kinds exist, and what the editor allows."
      />

      <Panel
        title="Event types"
        description="A kind is creatable when its capability is entitled and its flag is on. Both halves are shown because both have to hold; neither is changed here."
      >
        {rules.ok ? (
          <DataTable
            caption="Event kinds, the capability each is created under, and the flag gating it"
            columns={[
              { key: 'type', header: 'Kind' },
              { key: 'feature', header: 'Capability', mono: true },
              { key: 'flag', header: 'Flag' },
              { key: 'notes', header: 'Rules' },
            ]}
            rows={rules.data.types.map((rule) => ({
              key: rule.type,
              cells: {
                type: <span className="font-medium">{rule.type}</span>,
                feature: rule.featureKey,
                flag:
                  rule.flagKey === null ? (
                    // Nothing gates it, so nothing can turn it off — which is a
                    // different fact from "the flag is on" and worth saying.
                    <span className="text-foreground-muted">ungated</span>
                  ) : (
                    <span className="flex flex-wrap items-center gap-1">
                      <span className="font-mono text-xs">{rule.flagKey}</span>
                      <Badge tone={rule.flagOn ? 'success' : 'neutral'}>
                        {rule.flagOn ? 'on' : 'off'}
                      </Badge>
                    </span>
                  ),
                notes: (
                  <span className="flex flex-wrap gap-1">
                    {rule.standaloneOnly ? <Badge tone="neutral">standalone only</Badge> : null}
                    {rule.unindexed ? <Badge tone="neutral">never indexed</Badge> : null}
                  </span>
                ),
              },
            }))}
            empty="No event kind is catalogued, which would be a build problem rather than an empty console."
          />
        ) : (
          <ReadNotice reason={rules.reason} />
        )}

        <p className="mt-4 text-sm text-foreground-muted">
          The flag column is resolved <strong>globally</strong>, with no country and no plan: a
          flag’s targeting is per request, so “is it on” has one answer per audience and the only
          one this screen can state is whether the switch is thrown at all. The per-audience rules
          are on{' '}
          <Link href="/system/feature-flags" className="underline underline-offset-2">
            System ▸ Feature Flags
          </Link>
          , and which plans carry a capability is{' '}
          <Link href="/subscriptions/entitlements" className="underline underline-offset-2">
            Subscriptions ▸ Entitlements
          </Link>
          .
        </p>
      </Panel>

      <Panel
        title="Editor and character limits"
        description="The numbers the consumer event form states and the API enforces on save. Read through the same helper the form reads, so this screen cannot state a limit the form does not apply."
      >
        {rules.ok ? (
          <>
            <DataTable
              caption="The limits the event form states"
              columns={[
                { key: 'rule', header: 'Rule' },
                { key: 'value', header: 'Value', numeric: true },
              ]}
              rows={[
                { key: 'title', label: 'Title length', value: rules.data.limits.titleMaxLength },
                {
                  key: 'description',
                  label: 'Description length',
                  value: rules.data.limits.descriptionMaxLength,
                },
                { key: 'topics', label: 'Topics per event', value: rules.data.limits.maxTopics },
                {
                  key: 'theme',
                  label: 'Theme products',
                  value: rules.data.limits.maxThemeProducts,
                },
                {
                  key: 'participants',
                  label: 'Participants',
                  value: rules.data.limits.maxParticipants,
                },
              ].map((row) => ({
                key: row.key,
                cells: { rule: row.label, value: row.value },
              }))}
              empty="Nothing."
            />

            <p className="mt-4 text-sm text-foreground-muted">
              An online, hybrid or paid event needs a capability{' '}
              <em>on top of</em> its kind’s:{' '}
              <span className="font-mono">{rules.data.attributeFeatureKeys.online}</span>,{' '}
              <span className="font-mono">{rules.data.attributeFeatureKeys.hybrid}</span> and{' '}
              <span className="font-mono">{rules.data.attributeFeatureKeys.paid}</span>. Each of
              these limits is a <span className="font-mono">config</span> row, edited on{' '}
              <Link href="/system/global-settings" className="underline underline-offset-2">
                System ▸ Global Settings
              </Link>{' '}
              and resolvable per brand, plan or region.
            </p>
          </>
        ) : (
          <ReadNotice reason={rules.reason} />
        )}
      </Panel>

      {section === undefined || session === undefined ? null : (
        <Panel title="Sections">
          <SectionIndex section={section} session={session} />
        </Panel>
      )}
    </>
  );
}
