/**
 * Businesses ▸ Duplicates & Edits (`BIZ-2`, `BIZ-7`, feature map §8, §40).
 *
 * Two queues that answer the same question from opposite directions: is this
 * listing the same as that one, and is this change to a listing right?
 *
 * ## The submission queue is where listings come from
 *
 * An `add` reaches a human only when the duplicate engine's verdict was
 * `review` or nothing — a `duplicate` verdict is refused at intake, with the
 * listing it matched named in the refusal. So every row here is either not a
 * duplicate or a judgement call, and the detail screen shows the engine's
 * working.
 *
 * ## The report queue is edits and accusations, on two desks
 *
 * `reportQueueOf` splits them: a `suggested_edit` is somebody improving a
 * listing they do not own, and goes to edit review; a `duplicate` or `fraud`
 * report is an accusation and goes to investigation.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import type { Route } from 'next';
import { Badge, Button, Select } from '@jeiger/ui';
import {
  BUSINESS_REPORT_KINDS,
  BUSINESS_SUBMISSION_KINDS,
  SUBMISSION_STATUSES,
  type SubmissionStatus,
} from '@jeiger/contracts';

import { CsrfField } from '@/components/csrf-field';
import { ReportRow } from '@/components/businesses/report-row';
import { PageHeader, Panel, ReadNotice } from '@/components/panel';
import { DataTable, pageSummary } from '@/components/table';
import { can } from '@/lib/operator';
import { listBusinessReports, listSubmissions } from '@/lib/server/businesses';
import { currentSession } from '@/lib/server/roles';

export const metadata: Metadata = { title: 'Duplicates & Edits' };

export default async function DuplicatesEditsPage({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const params = await searchParams;
  const status = SUBMISSION_STATUSES.find((value) => value === one(params['status'])) ?? 'pending';
  const kind = BUSINESS_SUBMISSION_KINDS.find((value) => value === one(params['kind']));
  const reportKind = BUSINESS_REPORT_KINDS.find((value) => value === one(params['reportKind']));

  const [session, submissions, reports] = await Promise.all([
    currentSession(),
    listSubmissions({
      status: status as SubmissionStatus,
      ...(kind === undefined ? {} : { kind }),
    }),
    listBusinessReports({
      status: 'open',
      ...(reportKind === undefined ? {} : { kind: reportKind }),
    }),
  ]);

  const canVerify = session !== undefined && can(session, 'permission.business.verify');

  return (
    <>
      <PageHeader
        title="Duplicates & Edits"
        description="The submission queue — add, claim, transfer, rename, rebrand, relocate — and the reports filed against existing listings."
      />

      {canVerify ? null : (
        <output className="block text-sm text-foreground-muted">
          You hold <span className="font-mono">permission.business.read</span> and not{' '}
          <span className="font-mono">permission.business.verify</span>, so both queues are shown
          and no decisions are offered.
        </output>
      )}

      <Panel
        title="Submissions"
        description={
          submissions.ok
            ? pageSummary(
                submissions.data.items.length,
                submissions.data.total,
                'submissions',
                'submission',
              )
            : undefined
        }
        actions={
          <form className="flex items-end gap-2">
            <Select
              name="status"
              label="Status"
              defaultValue={status}
              options={SUBMISSION_STATUSES.map((value) => ({ value, label: value }))}
            />
            <Select
              name="kind"
              label="Kind"
              defaultValue={kind ?? ''}
              options={[
                { value: '', label: '— any —' },
                ...BUSINESS_SUBMISSION_KINDS.map((value) => ({ value, label: value })),
              ]}
            />
            <Button type="submit" size="sm" variant="secondary">
              Filter
            </Button>
          </form>
        }
      >
        {submissions.ok ? (
          <DataTable
            caption="Business submissions in the selected state, with what the duplicate engine recorded at intake."
            empty={
              status === 'pending'
                ? 'Nothing is waiting. A submission the duplicate engine calls an outright duplicate is refused at intake and never reaches this queue.'
                : `No ${status} submissions.`
            }
            columns={[
              { key: 'kind', header: 'Kind' },
              { key: 'subject', header: 'Listing', mono: true },
              { key: 'duplicate', header: 'Duplicate finding' },
              { key: 'email', header: 'Address' },
              { key: 'status', header: 'Status' },
              { key: 'created', header: 'Submitted', mono: true },
            ]}
            rows={submissions.data.items.map((row) => ({
              key: row.id,
              cells: {
                kind: (
                  <Link
                    className="text-link underline underline-offset-2 font-mono text-xs"
                    href={`/businesses/duplicates-edits/${row.id}` as Route}
                  >
                    {row.kind}
                  </Link>
                ),
                // The name the submission carries (an add, a rename), so two rows
                // are not told apart by an id alone (prod walk, 2026-11-22).
                subject: [submittedNameOf(row.payload), row.businessId?.slice(0, 8) ?? 'new']
                  .filter((part) => part !== undefined)
                  .join(' · '),
                duplicate:
                  row.duplicateOfId === null ? (
                    <span className="text-xs text-foreground-subtle">none at intake</span>
                  ) : (
                    <Badge mono size="sm" tone="warning">
                      {`${row.duplicateScore === null ? '?' : row.duplicateScore.toFixed(2)} · ${row.duplicateOfId.slice(0, 8)}`}
                    </Badge>
                  ),
                email:
                  row.emailVerifiedAt === null ? (
                    <Badge mono size="sm" tone="warning">
                      {(row.approvalHeldAt ?? null) === null ? 'unverified' : 'approved · awaiting'}
                    </Badge>
                  ) : (
                    <Badge mono size="sm" tone="success">
                      verified
                    </Badge>
                  ),
                status: (
                  <Badge mono size="sm" tone={row.status === 'approved' ? 'success' : 'neutral'}>
                    {row.status}
                  </Badge>
                ),
                created: row.createdAt.slice(0, 16).replace('T', ' '),
              },
            }))}
          />
        ) : (
          <ReadNotice reason={submissions.reason} />
        )}
      </Panel>

      <Panel
        title="Reports on listings"
        description="Suggested edits go to the edit-review desk; duplicate and fraud reports to investigation. Applying an edit runs it through the owner's own validator."
        actions={
          <form className="flex items-end gap-2">
            <Select
              name="reportKind"
              label="Kind"
              defaultValue={reportKind ?? ''}
              options={[
                { value: '', label: '— any —' },
                ...BUSINESS_REPORT_KINDS.map((value) => ({ value, label: value })),
              ]}
            />
            <Button type="submit" size="sm" variant="secondary">
              Filter
            </Button>
          </form>
        }
      >
        {reports.ok ? (
          reports.data.items.length === 0 ? (
            <p className="text-sm text-foreground-muted">
              Nothing open. A report that became a Trust &amp; Safety case carries a{' '}
              <span className="font-mono">caseId</span> and is worked from the moderation queue
              instead.
            </p>
          ) : (
            <div>
              {reports.data.items.map((report) => (
                <ReportRow
                  key={report.id}
                  report={report}
                  canDecide={canVerify}
                  csrfField={<CsrfField />}
                />
              ))}
            </div>
          )
        ) : (
          <ReadNotice reason={reports.reason} />
        )}
      </Panel>
    </>
  );
}

function one(value: string | string[] | undefined): string | undefined {
  const first = Array.isArray(value) ? value[0] : value;
  return first === undefined || first.length === 0 ? undefined : first;
}

function submittedNameOf(payload: unknown): string | undefined {
  if (typeof payload !== 'object' || payload === null) return undefined;
  const name = (payload as { name?: unknown }).name;
  return typeof name === 'string' && name.trim().length > 0 ? name.trim() : undefined;
}
