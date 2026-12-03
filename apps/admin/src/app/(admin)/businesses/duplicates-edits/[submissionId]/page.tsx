/**
 * One submission, with the duplicate engine's working (`BIZ-2`, feature map §8).
 *
 * ## The suggestions are recomputed, and that is why both numbers are shown
 *
 * `duplicate_of_id` and `duplicate_score` were written once, at intake, at the
 * thresholds in force then. `GET :id/duplicates` scores every candidate **now**
 * — so an operator who tightened `business.duplicate_thresholds` this morning
 * sees what today's rule says, and the row's own finding beside it. When the
 * two disagree, it is a rule change rather than a data change, and telling them
 * apart is the whole reason for showing both.
 *
 * ## `distinct` candidates are listed too
 *
 * The intake check drops them, because it is deciding whether to refuse. This
 * is a human's queue, and "we looked at these eleven and none matched" is what
 * lets somebody approve with confidence. An empty list that might mean "nothing
 * similar exists" or might mean "the query found nothing" is the one shape a
 * review screen must not have.
 */

import { TERMINAL_SUBMISSION_STATUSES } from '@jeiger/contracts';
import type { Metadata } from 'next';
import Link from 'next/link';
import type { Route } from 'next';
import { Badge } from '@jeiger/ui';

import { CsrfField } from '@/components/csrf-field';
import { SubmissionDecision } from '@/components/businesses/submission-decision';
import { PageHeader, Panel, ReadNotice } from '@/components/panel';
import { DataTable } from '@/components/table';
import { can } from '@/lib/operator';
import { duplicateSuggestions, getSubmission } from '@/lib/server/businesses';
import { currentSession } from '@/lib/server/roles';

export async function generateMetadata({
  params,
}: {
  readonly params: Promise<{ readonly submissionId: string }>;
}): Promise<Metadata> {
  return { title: `Submission ${(await params).submissionId.slice(0, 8)}` };
}

export default async function SubmissionDetailPage({
  params,
}: {
  readonly params: Promise<{ readonly submissionId: string }>;
}): Promise<React.JSX.Element> {
  const { submissionId } = await params;

  const [session, submission, duplicates] = await Promise.all([
    currentSession(),
    getSubmission(submissionId),
    duplicateSuggestions(submissionId),
  ]);

  const canVerify = session !== undefined && can(session, 'permission.business.verify');

  if (!submission.ok) {
    return (
      <>
        <PageHeader title="Submission" description="From the §8 queue." />
        <Panel title="This submission">
          <ReadNotice reason={submission.reason} />
        </Panel>
      </>
    );
  }

  const row = submission.data;
  /*
   * Never the listing this submission is about: once an add is approved its
   * own new listing scored 1.00 against it (prod walk, 2026-11-22).
   */
  const candidates = duplicates.ok
    ? duplicates.data.items.filter((entry) => entry.businessId !== row.businessId)
    : [];
  const strongest = candidates.find((entry) => entry.verdict !== 'distinct');
  // A decided submission takes no further decision; the page says how it ended.
  const decided = TERMINAL_SUBMISSION_STATUSES.includes(row.status);

  return (
    <>
      <PageHeader
        title={`${row.kind} submission`}
        description={
          <>
            <span className="font-mono">{row.id}</span> ·{' '}
            <Link
              className="text-link underline underline-offset-2"
              href={'/businesses/duplicates-edits' as Route}
            >
              back to the queue
            </Link>
          </>
        }
        actions={
          <div className="flex flex-wrap items-center gap-1.5">
            <Badge mono size="sm" tone={row.status === 'approved' ? 'success' : 'neutral'}>
              {row.status}
            </Badge>
            <Badge mono size="sm" tone={row.emailVerifiedAt === null ? 'warning' : 'success'}>
              {row.emailVerifiedAt === null ? 'address unverified' : 'address verified'}
            </Badge>
            {(row.approvalHeldAt ?? null) !== null && row.status === 'pending' ? (
              <Badge mono size="sm" tone="success">
                approved · publishes on confirmation
              </Badge>
            ) : null}
          </div>
        }
      />

      <Panel
        title="What was submitted"
        description="Printed as data. Nothing here is rendered as what it claims to be."
      >
        <pre className="overflow-x-auto rounded-card bg-surface-muted p-3 font-mono text-xs whitespace-pre-wrap">
          {JSON.stringify(row.payload, null, 2)}
        </pre>
        <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 pt-3 text-sm">
          <dt className="text-foreground-muted">Subject listing</dt>
          <dd className="font-mono break-all">{row.businessId ?? 'a new listing'}</dd>
          <dt className="text-foreground-muted">Submitted</dt>
          <dd className="font-mono">{row.createdAt}</dd>
          <dt className="text-foreground-muted">Decided</dt>
          <dd className="font-mono">
            {row.decidedAt === null
              ? 'not yet'
              : `${row.decidedAt} by ${row.decidedBy ?? 'the system'}`}
          </dd>
          {row.decisionNote === null ? null : (
            <>
              <dt className="text-foreground-muted">Decision note</dt>
              <dd>{row.decisionNote}</dd>
            </>
          )}
        </dl>
      </Panel>

      <Panel
        title="Duplicate suggestions"
        description="Scored now, at the thresholds in force today. The finding recorded at intake is marked, so a rule change and a data change are distinguishable."
        actions={
          duplicates.ok && duplicates.data.recordedDuplicateOfId !== null ? (
            <Badge mono size="sm" tone="warning">
              {`at intake: ${duplicates.data.recordedScore?.toFixed(2) ?? '?'}`}
            </Badge>
          ) : undefined
        }
      >
        {duplicates.ok ? (
          <DataTable
            caption="Listings this submission may duplicate, strongest first, with the three signals behind each score."
            empty={
              row.kind === 'add'
                ? 'The candidate query found nothing similar — no name is close, no pin is near and no phone matches.'
                : 'Only an `add` has duplicate candidates. Every other kind names an existing listing, so the question has no content.'
            }
            columns={[
              { key: 'name', header: 'Listing' },
              { key: 'verdict', header: 'Verdict' },
              { key: 'score', header: 'Score', numeric: true },
              { key: 'name-similarity', header: 'Name', numeric: true },
              { key: 'distance', header: 'Distance', numeric: true },
              { key: 'phone', header: 'Phone' },
              { key: 'status', header: 'Listing status', mono: true },
            ]}
            rows={candidates.map((entry) => ({
              key: entry.businessId,
              cells: {
                name: (
                  <Link
                    className="text-link underline underline-offset-2"
                    href={`/businesses/all-pending-claimed/${entry.businessId}` as Route}
                  >
                    {entry.name}
                  </Link>
                ),
                verdict: (
                  <span className="flex flex-wrap items-center gap-1.5">
                    <Badge
                      mono
                      size="sm"
                      tone={
                        entry.verdict === 'duplicate'
                          ? 'danger'
                          : entry.verdict === 'review'
                            ? 'warning'
                            : 'neutral'
                      }
                    >
                      {entry.verdict}
                    </Badge>
                    {entry.recordedAtIntake ? (
                      <Badge mono size="sm">
                        recorded at intake
                      </Badge>
                    ) : null}
                  </span>
                ),
                score: entry.score.toFixed(2),
                'name-similarity': entry.nameSimilarity.toFixed(2),
                distance: entry.distanceM === null ? '—' : `${Math.round(entry.distanceM)} m`,
                phone: entry.phoneMatches ? (
                  <Badge mono size="sm" tone="danger">
                    matches
                  </Badge>
                ) : (
                  <span className="text-xs text-foreground-subtle">no</span>
                ),
                status: entry.status,
              },
            }))}
          />
        ) : (
          <ReadNotice reason={duplicates.reason} />
        )}
        <p className="pt-3 text-xs text-foreground-muted">
          A matching phone scores 1 on its own — two listings reachable on one number are one
          business or a hijack attempt, and either is a human&rsquo;s problem. Name and proximity
          are a conjunction rather than a sum: a common name in another city is not a duplicate, and
          neither is an unrelated shop next door.
        </p>
      </Panel>

      {canVerify ? (
        <Panel title="Decide">
          <SubmissionDecision
            submissionId={row.id}
            kind={row.kind}
            emailVerified={row.emailVerifiedAt !== null}
            approvalHeld={(row.approvalHeldAt ?? null) !== null}
            suggestedDuplicateId={strongest?.businessId}
            csrfField={<CsrfField />}
            decided={decided}
          />
        </Panel>
      ) : (
        <output className="block text-sm text-foreground-muted">
          You hold <span className="font-mono">permission.business.read</span> and not{' '}
          <span className="font-mono">permission.business.verify</span>, so this submission is shown
          and offers no decision.
        </output>
      )}
    </>
  );
}
