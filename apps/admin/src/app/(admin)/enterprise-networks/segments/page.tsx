/**
 * Enterprise & Networks ▸ Segments (`NET-1`, feature map §27 row 3, §32, §40 ·
 * P100g).
 *
 * §32's Super Admin column for organizer broadcasts is "Permissions, segment
 * builder, email provider, throttling", and it names the segment builder as
 * `NET-1`'s. Its Super Admin side is **what the builder may say**, not any one
 * segment: the closed rule vocabulary (contracts `SEGMENT_RULE_KINDS`, ANDed,
 * one rule per kind — q931), the `broadcast_segments` flag and
 * `broadcast.segments_max_per_subject`. So this page explains the vocabulary,
 * shows the switches, edits the cap, and lists what organizers have saved.
 *
 * **Read-only on the segments themselves.** A segment is its group's or
 * network's list, kept by the people who broadcast to it; deleting one here
 * would be a decision on their behalf no document gives the platform. The list
 * shows what each segment *says* — rule kinds and their bounds — and counts
 * rather than ids for the groups and events a rule picks; nothing here says who
 * is in a segment, because the count is the organizer's to ask.
 *
 * The form builder's half of §27 row 3 is on RSVPs & Attendance ▸ RSVPs, beside
 * the answers it governs.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import type { Route } from 'next';
import { SEGMENT_SUBJECT_TYPES, segmentRuleAllowed } from '@jeiger/contracts';

import { SettingsScreen } from '@/components/config/settings-screen';
import { EmptyNotice, PageHeader, Panel, ReadNotice } from '@/components/panel';
import { DataTable } from '@/components/table';
import {
  SEGMENT_FLAGS,
  SEGMENT_KEYS,
  SEGMENT_RULE_LABELS,
  SEGMENT_RULE_ORDER,
  SEGMENT_SUBJECT_LABELS,
  segmentRuleSummary,
  segmentSubjectOf,
  segmentSubjectPath,
  segmentsHref,
} from '@/lib/network-consoles';
import { can } from '@/lib/operator';
import { listConfig } from '@/lib/server/config';
import { listFlags } from '@/lib/server/flags';
import { listSegments } from '@/lib/server/networks';
import { currentSession } from '@/lib/server/roles';

export const metadata: Metadata = { title: 'Segments' };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

export default async function SegmentsPage({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const params = await searchParams;
  const pick = (name: string): string | undefined =>
    typeof params[name] === 'string' ? params[name] : undefined;

  const subject = segmentSubjectOf(pick('subject'));
  // A hand-edited id that is not one narrows to nothing rather than a 400 notice.
  const rawId = pick('subjectId');
  const subjectId = rawId !== undefined && UUID.test(rawId) ? rawId : undefined;
  const cursor = pick('cursor');

  const [session, page, settings, flags] = await Promise.all([
    currentSession(),
    listSegments({ subjectType: subject, subjectId, cursor }),
    listConfig(),
    listFlags(),
  ]);
  const canEdit = session !== undefined && can(session, 'permission.config.edit');

  return (
    <>
      <PageHeader
        title="Segments"
        description="Saved lists of a group’s or a Pro Network’s members, described by rules, that organizers send campaigns to. This console explains what a segment may say and lists what has been saved; the segments are their organizers’ to change."
      />

      <Panel
        title="What a segment may say"
        description="A closed vocabulary: one rule of each kind at most, and a person must match every rule (AND, no negation)."
      >
        <DataTable
          caption="Segment rules, and which subject answers each"
          columns={[
            { key: 'rule', header: 'Rule' },
            { key: 'kind', header: 'Kind', mono: true },
            { key: 'group', header: SEGMENT_SUBJECT_LABELS.group },
            { key: 'network', header: SEGMENT_SUBJECT_LABELS.network },
          ]}
          rows={SEGMENT_RULE_ORDER.map((kind) => ({
            key: kind,
            cells: {
              rule: SEGMENT_RULE_LABELS[kind],
              kind,
              group: segmentRuleAllowed('group', kind) ? 'Yes' : 'No',
              network: segmentRuleAllowed('network', kind) ? 'Yes' : 'No',
            },
          }))}
          empty={<EmptyNotice>No rule is catalogued.</EmptyNotice>}
        />
        <p className="mt-3 text-sm text-foreground-muted">
          Each rule is answered by the module that owns its rows — memberships, check-ins, RSVPs,
          public interests — and a campaign freezes the rules it was sent with, so editing or
          deleting a segment later never changes who a sent campaign reached.
        </p>
      </Panel>

      <Panel
        title="Whether segments may be used"
        description="Two flags, asked inside the service."
      >
        <ul className="space-y-2 text-sm text-foreground-muted">
          {SEGMENT_FLAGS.map((entry) => {
            const flag = flags.ok ? flags.data.find((row) => row.key === entry.key) : undefined;
            return (
              <li key={entry.key}>
                Flag <span className="font-mono">{entry.key}</span> is{' '}
                <strong>
                  {!flags.ok
                    ? 'unreadable here'
                    : flag === undefined
                      ? 'not catalogued in this database'
                      : flag.state}
                </strong>
                . {entry.decides}
              </li>
            );
          })}
        </ul>
        <p className="mt-3 text-sm text-foreground-muted">
          There is no plan tier for segmentation — §29 sells none — so nothing here is a plan cell.
          Flags are edited at{' '}
          <Link
            className="text-link underline underline-offset-2"
            href={'/system/feature-flags' as Route}
          >
            System ▸ Feature Flags
          </Link>
          ; the broadcast throttles at{' '}
          <Link
            className="text-link underline underline-offset-2"
            href={'/system/global-settings' as Route}
          >
            System ▸ Global Settings
          </Link>
          .
        </p>
      </Panel>

      <Panel title="Saved segments">
        <nav aria-label="Segment subject" className="mb-4 flex flex-wrap gap-4 text-sm">
          {[undefined, ...SEGMENT_SUBJECT_TYPES].map((type) => {
            const current = type === subject && subjectId === undefined;
            return (
              <Link
                key={type ?? 'all'}
                href={segmentsHref({ subject: type }) as Route}
                aria-current={current ? 'page' : undefined}
                className={
                  current ? 'font-medium text-foreground' : 'text-link underline underline-offset-2'
                }
              >
                {type === undefined ? 'Every subject' : `${SEGMENT_SUBJECT_LABELS[type]}s`}
              </Link>
            );
          })}
        </nav>
        {subjectId === undefined ? null : (
          <p className="mb-3 text-sm text-foreground-muted">
            One subject only: <span className="font-mono">{subjectId}</span>.{' '}
            <Link
              className="text-link underline underline-offset-2"
              href={segmentsHref({}) as Route}
            >
              Show every subject
            </Link>
          </p>
        )}

        {!page.ok ? (
          <ReadNotice reason={page.reason} />
        ) : (
          <>
            <DataTable
              caption="Saved segments, newest first"
              columns={[
                { key: 'name', header: 'Segment' },
                { key: 'subject', header: 'Subject' },
                { key: 'rules', header: 'Rules' },
                { key: 'updated', header: 'Last changed' },
              ]}
              rows={page.data.items.map((segment) => ({
                key: segment.id,
                cells: {
                  name: segment.name,
                  subject: (
                    <Link
                      href={segmentSubjectPath(segment.subjectType, segment.subjectId) as Route}
                      className="text-link underline underline-offset-2"
                    >
                      {SEGMENT_SUBJECT_LABELS[segment.subjectType]}
                    </Link>
                  ),
                  rules: (
                    <ul>
                      {segment.rules.map((rule) => (
                        <li key={rule.kind}>{segmentRuleSummary(rule)}</li>
                      ))}
                    </ul>
                  ),
                  updated: segment.updatedAt.slice(0, 16).replace('T', ' '),
                },
              }))}
              empty={<EmptyNotice>No segment has been saved here.</EmptyNotice>}
            />
            <nav aria-label="Pages" className="flex gap-4 pt-3 text-sm">
              {cursor === undefined ? null : (
                <Link
                  href={segmentsHref({ subject, subjectId }) as Route}
                  className="text-link underline underline-offset-2"
                >
                  First page
                </Link>
              )}
              {page.data.nextCursor === null ? null : (
                <Link
                  href={segmentsHref({ subject, subjectId, cursor: page.data.nextCursor }) as Route}
                  className="text-link underline underline-offset-2"
                >
                  Next page
                </Link>
              )}
            </nav>
          </>
        )}
      </Panel>

      <SettingsScreen
        settings={settings}
        canEdit={canEdit}
        keys={[...SEGMENT_KEYS]}
        emptyMessage="No segment settings are catalogued, which means the config seed has not been run against this database."
      />
    </>
  );
}
