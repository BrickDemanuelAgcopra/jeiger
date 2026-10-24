/**
 * One case (`TS-1`, `TS-2`, feature map §38, §40).
 *
 * Everything a moderator decides from: who reported it and why, what evidence
 * came with it, what has already been done, what the notes say, and the actions
 * this operator may take.
 *
 * ## Reports are rendered as text, and there is no way around that
 *
 * A report's reason and note are written by one stranger about another and read
 * by somebody with enforcement powers. React escapes them; nothing on this page
 * interprets markup, and the evidence bag is printed as JSON rather than
 * rendered as whatever it claims to be.
 *
 * ## The action history is the audit trail's readable half
 *
 * `admin_audit` has the authoritative record; `actions` on the case is the same
 * events in the shape a moderator reads. Both exist because an auditor and a
 * moderator want different things from the same facts — and neither can be
 * edited.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import type { Route } from 'next';
import { notFound } from 'next/navigation';
import { Badge } from '@jeiger/ui';

import { CsrfField } from '@/components/csrf-field';
import { EmptyNotice, PageHeader, Panel, ReadNotice } from '@/components/panel';
import { DataTable } from '@/components/table';
import {
  CaseAssignment,
  CaseEnforcement,
  CaseEscalation,
  CaseNoteForm,
  CaseReopen,
} from '@/components/trust/case-actions';
import { can } from '@/lib/operator';
import { currentSession } from '@/lib/server/roles';
import { adminProductComment } from '@/lib/server/product-comments';
import { caseDetail } from '@/lib/server/trust';

export async function generateMetadata({
  params,
}: {
  readonly params: Promise<{ readonly caseId: string }>;
}): Promise<Metadata> {
  return { title: `Case ${(await params).caseId.slice(0, 8)}` };
}

export default async function CaseDetailPage({
  params,
}: {
  readonly params: Promise<{ readonly caseId: string }>;
}): Promise<React.JSX.Element> {
  const { caseId } = await params;
  const [session, detail] = await Promise.all([currentSession(), caseDetail(caseId)]);

  if (session === undefined) notFound();
  const canWork = can(session, 'permission.case.work');

  if (!detail.ok) {
    return (
      <>
        <PageHeader title="Case" description="From the moderation queue." />
        <Panel title="This case">
          <ReadNotice reason={detail.reason} />
          {detail.reason === 'not_found' ? (
            <p className="pt-2 text-sm text-foreground-muted">
              Either no case has that id, or it is on a desk you may not work — the API answers the
              same way for both, so that a moderator cannot enumerate the cases on another desk by
              their ids.
            </p>
          ) : null}
        </Panel>
      </>
    );
  }

  const row = detail.data;
  // TASK-132c · a `comment` case may be a product comment (event comments share
  // the type, q1235): read it so the moderator sees the words and the product.
  const productComment =
    row.entityType === 'comment' ? await adminProductComment(row.entityId) : null;

  return (
    <>
      <PageHeader
        title={`${row.entityType} case`}
        description={
          <>
            <span className="font-mono">{row.id}</span> ·{' '}
            <Link
              className="text-link underline underline-offset-2"
              href={'/trust-safety/moderation-queue' as Route}
            >
              back to the queue
            </Link>
          </>
        }
        actions={
          <div className="flex flex-wrap items-center gap-1.5">
            <Badge mono size="sm" tone={row.priority === 'urgent' ? 'danger' : 'neutral'}>
              {row.priority}
            </Badge>
            <Badge mono size="sm">
              {row.status}
            </Badge>
            <Badge mono size="sm">
              {row.queue}
            </Badge>
            <Badge mono size="sm">{`tier ${row.tier}`}</Badge>
            {row.appealStatus === 'none' ? null : (
              <Badge mono size="sm" tone="warning">
                {`appeal ${row.appealStatus}`}
              </Badge>
            )}
          </div>
        }
      />

      <Panel title="Subject">
        <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
          <dt className="text-foreground-muted">Entity</dt>
          <dd className="font-mono break-all">
            {row.entityType} {row.entityId}
            {/* TASK-104c: a call has facts but no content — its page shows them. */}
            {row.entityType === 'call' ? (
              <>
                {' '}
                <Link
                  href={`/social/calls/${encodeURIComponent(row.entityId)}` as Route}
                  className="font-sans underline-offset-4 hover:underline"
                >
                  Open the call
                </Link>
              </>
            ) : null}
          </dd>
          {productComment === null ? null : <ProductCommentFacts read={productComment} />}
          <dt className="text-foreground-muted">Opened</dt>
          <dd className="font-mono">{row.createdAt}</dd>
          <dt className="text-foreground-muted">Resolved</dt>
          <dd className="font-mono">{row.resolvedAt ?? 'open'}</dd>
          <dt className="text-foreground-muted">Assignee</dt>
          <dd className="font-mono">{row.assigneeId ?? 'unassigned'}</dd>
        </dl>
      </Panel>

      <Panel
        title="Reports"
        description={`${row.reportCount} report${row.reportCount === 1 ? '' : 's'}. Reason and note are the reporter's own words.`}
      >
        <DataTable
          caption="Everybody who reported this subject, with their stated reason and note."
          empty="No individual reports are attached — this case was opened by the platform rather than by a person."
          columns={[
            { key: 'reason', header: 'Reason', mono: true },
            { key: 'note', header: 'Note' },
            { key: 'reporter', header: 'Reporter', mono: true },
            { key: 'state', header: 'State', mono: true },
            { key: 'at', header: 'Filed', mono: true },
          ]}
          rows={[...row.reports].map((report) => ({
            key: report.id,
            cells: {
              reason: report.reason,
              note:
                report.note === null ? (
                  <span className="text-foreground-subtle">—</span>
                ) : (
                  <span className="whitespace-pre-wrap">{report.note}</span>
                ),
              reporter: report.reporterId ?? 'anonymous',
              state: report.state,
              at: report.createdAt.slice(0, 16).replace('T', ' '),
            },
          }))}
        />
      </Panel>

      <Panel
        title="Evidence"
        description="Printed as data. Nothing here is rendered as what it claims to be."
      >
        {row.evidence.length === 0 ? (
          <EmptyNotice>No evidence was attached.</EmptyNotice>
        ) : (
          <pre className="overflow-x-auto font-mono text-xs whitespace-pre-wrap">
            {JSON.stringify(row.evidence, null, 2)}
          </pre>
        )}
      </Panel>

      <Panel title="What has been done">
        <DataTable
          caption="Every enforcement action taken on this case, in order, with the reason recorded at the time."
          empty="Nothing has been done yet."
          columns={[
            { key: 'action', header: 'Action', mono: true },
            { key: 'reason', header: 'Reason' },
            { key: 'target', header: 'Target', mono: true },
            { key: 'expires', header: 'Expires', mono: true },
            { key: 'delivered', header: 'Told' },
            { key: 'actor', header: 'By', mono: true },
            { key: 'at', header: 'When', mono: true },
          ]}
          rows={[...row.actions].map((entry) => ({
            key: `${entry.at}-${entry.action}`,
            cells: {
              action: entry.action,
              reason: entry.reason,
              target: entry.targetId ?? 'the subject',
              expires: entry.expiresAt ?? 'never',
              delivered: entry.delivered ? (
                <Badge mono size="sm" tone="success">
                  notified
                </Badge>
              ) : (
                <Badge mono size="sm" tone="warning">
                  not notified
                </Badge>
              ),
              actor: entry.actorId ?? 'system',
              at: entry.at.slice(0, 16).replace('T', ' '),
            },
          }))}
        />
      </Panel>

      <Panel
        title="Notes"
        description="Internal. Never shown to a reporter or to the subject, and never included in a data export."
      >
        {row.notes.length === 0 ? (
          <EmptyNotice>No notes.</EmptyNotice>
        ) : (
          <ul className="space-y-2 text-sm">
            {row.notes.map((note) => (
              <li
                key={`${note.at}-${note.authorId ?? 'system'}`}
                className="border-t border-border pt-2"
              >
                <p className="whitespace-pre-wrap">{note.body}</p>
                <p className="font-mono text-xs text-foreground-subtle">
                  {note.authorId ?? 'system'} · {note.at}
                </p>
              </li>
            ))}
          </ul>
        )}
        {canWork ? (
          <div className="pt-3">
            <CaseNoteForm caseId={row.id} csrfField={<CsrfField />} />
          </div>
        ) : null}
      </Panel>

      {canWork ? (
        <>
          <Panel title="Assignment">
            <CaseAssignment
              caseId={row.id}
              assigneeId={row.assigneeId}
              operatorId={session.userId}
              csrfField={<CsrfField />}
            />
          </Panel>

          <Panel
            title="Act"
            description="Taking an action without closing keeps the case on the desk — a warning you want to follow up, or one photo of five."
          >
            <CaseEnforcement
              caseId={row.id}
              allowed={row.allowedActions}
              csrfField={<CsrfField />}
            />
          </Panel>

          <Panel title="Escalate or reopen">
            <div className="space-y-4">
              <CaseEscalation caseId={row.id} tier={row.tier} csrfField={<CsrfField />} />
              <div className="border-t border-border pt-4">
                <CaseReopen caseId={row.id} csrfField={<CsrfField />} />
              </div>
            </div>
          </Panel>
        </>
      ) : (
        <output className="block text-sm text-foreground-muted">
          You hold <span className="font-mono">permission.case.read</span> and not{' '}
          <span className="font-mono">permission.case.work</span>, so this case is shown and offers
          no controls.
        </output>
      )}
    </>
  );
}

/**
 * The product comment a `comment` case names (TASK-132c), as rows of the
 * Subject list: what kind of comment, its words while published, its standing.
 * A 404 is an event comment or one that no longer exists, said as such.
 */
function ProductCommentFacts({
  read,
}: {
  readonly read: Awaited<ReturnType<typeof adminProductComment>>;
}): React.JSX.Element {
  if (!read.ok) {
    return (
      <>
        <dt className="text-foreground-muted">Comment</dt>
        <dd data-slot="case-comment">
          {read.reason === 'not_found'
            ? 'Not a product comment: an event comment, or one that no longer exists.'
            : 'The product comment could not be read just now.'}
        </dd>
      </>
    );
  }
  const comment = read.data;
  return (
    <>
      <dt className="text-foreground-muted">Comment</dt>
      <dd data-slot="case-comment">
        {comment.body === null ? (
          <span className="text-foreground-muted">
            {comment.status === 'removed'
              ? `Removed (${comment.removalReason ?? 'no reason recorded'}); its words are gone.`
              : 'Deleted by its author; its words are gone.'}
          </span>
        ) : (
          <q className="whitespace-pre-line">{comment.body}</q>
        )}
      </dd>
      <dt className="text-foreground-muted">On product</dt>
      <dd className="font-mono break-all">
        {comment.productId}{' '}
        <span className="font-sans text-foreground-muted">
          (/products/{comment.productId} on the consumer site)
        </span>
      </dd>
      <dt className="text-foreground-muted">Standing</dt>
      <dd>
        {comment.status}
        {comment.parentId === null ? ', top-level' : ', a reply'}
        {comment.byOwner ? ', written by the business' : ''}
        {`, ${comment.likeCount} likes, ${comment.replyCount} replies`}
      </dd>
      <dt className="text-foreground-muted">Author</dt>
      <dd className="font-mono">{comment.authorId ?? 'erased'}</dd>
    </>
  );
}
