/**
 * One segment under `/users` — a §40 cohort, or an account.
 *
 * ## Why both live on one route
 *
 * `/users/consumers` is a cohort from feature map §40 and
 * `/users/11111111-…` is an account. Next resolves a static segment before a
 * dynamic one, so seven cohort directories would also have worked — at the cost
 * of seven near-identical files whose only content is a sentence about which
 * task will build them. The cohort list is already data
 * (`USER_COHORTS`), so this route asks the catalogue first and falls through to
 * an account lookup.
 *
 * A segment that is neither is a 404, which is the right answer for a
 * mistyped id.
 *
 * ## The account view is the support console's subject
 *
 * Status, sessions, roles, enforcement and impersonation — with the dossier a
 * click away rather than inline, because
 * `/admin/support/users/:id/conversations` is gated at
 * `permission.user.impersonate` and reading somebody's message threads should
 * be a thing an agent chose to do.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import type { Route } from 'next';
import { notFound } from 'next/navigation';
import { Badge } from '@jeiger/ui';

import { CsrfField } from '@/components/csrf-field';
import { EmptyNotice, PageHeader, Panel, ReadNotice } from '@/components/panel';
import { GrantForm } from '@/components/roles/grant-form';
import { ImpersonateForm } from '@/components/users/impersonate-form';
import { StatusForm } from '@/components/users/status-form';
import { can } from '@/lib/operator';
import { assignmentsOf, currentSession, roleCatalogue } from '@/lib/server/roles';
import { cohortBySlug, userById } from '@/lib/server/users';

export async function generateMetadata({
  params,
}: {
  readonly params: Promise<{ readonly entry: string }>;
}): Promise<Metadata> {
  const { entry } = await params;
  return { title: cohortBySlug(entry)?.label ?? 'Account' };
}

export default async function UserEntryPage({
  params,
}: {
  readonly params: Promise<{ readonly entry: string }>;
}): Promise<React.JSX.Element> {
  const { entry } = await params;

  const cohort = cohortBySlug(entry);
  if (cohort !== undefined) {
    return (
      <>
        <PageHeader title={cohort.label} description="Feature map §40 ▸ Users." />
        <Panel
          title={
            cohort.plannedIn.startsWith('TASK-')
              ? `Planned in ${cohort.plannedIn}`
              : `Not built — ${cohort.plannedIn}`
          }
        >
          <div className="space-y-3 text-sm text-foreground-muted">
            <p>
              <strong className="text-foreground">What this cohort is:</strong> {cohort.criterion}
            </p>
            <p>
              No endpoint answers that query yet, so there is no list to show. An empty table here
              would read as &ldquo;nobody is in this group&rdquo;, which is a different and wrong
              statement —{' '}
              {cohort.plannedIn.startsWith('TASK-') ? (
                <>
                  <span className="font-mono">{cohort.plannedIn}</span> builds the read model behind
                  it.
                </>
              ) : (
                <>
                  no task owns the list yet, and{' '}
                  <span className="font-mono">{cohort.plannedIn}</span> records why: a cohort is a
                  list of people, and the analytics read models deliberately name nobody.
                </>
              )}
            </p>
            <p>
              Meanwhile an individual account is reachable by id, address or number from{' '}
              <Link className="text-link underline underline-offset-2" href="/users">
                Users
              </Link>
              . The identifier columns are encrypted and searchable only through an exact-match
              blind index, which is why there is no browse in the first place.
            </p>
          </div>
        </Panel>
      </>
    );
  }

  const [session, account, catalogue, assignments] = await Promise.all([
    currentSession(),
    userById(entry),
    roleCatalogue(),
    assignmentsOf(entry),
  ]);

  if (session === undefined) notFound();
  // A segment that is neither a cohort nor an account the API knows.
  if (!account.ok && account.reason === 'not_found') notFound();

  return (
    <>
      <PageHeader
        title="Account"
        description={entry}
        actions={
          can(session, 'permission.user.read') ? (
            <Link
              className="text-sm text-link underline underline-offset-2"
              href={`/system/support-console?userId=${encodeURIComponent(entry)}` as Route}
            >
              Open the support dossier
            </Link>
          ) : undefined
        }
      />

      <Panel title="Profile">
        {account.ok ? (
          <dl className="grid grid-cols-[10rem_1fr] gap-x-4 gap-y-1 text-sm">
            <dt className="text-foreground-muted">Id</dt>
            <dd className="font-mono break-all">{account.data.id}</dd>
            <dt className="text-foreground-muted">Display name</dt>
            <dd>{account.data.displayName ?? '—'}</dd>
            <dt className="text-foreground-muted">Type</dt>
            <dd className="font-mono">{account.data.userType}</dd>
            <dt className="text-foreground-muted">Status</dt>
            <dd>
              <Badge mono size="sm" tone={account.data.status === 'active' ? 'success' : 'danger'}>
                {account.data.status}
              </Badge>
            </dd>
            <dt className="text-foreground-muted">Country / locale</dt>
            <dd className="font-mono">
              {account.data.country ?? '—'} / {account.data.locale ?? '—'}
            </dd>
            <dt className="text-foreground-muted">Identifiers</dt>
            {/*
             * Whether they hold one, never the value. The addresses are
             * AES-256-GCM columns and nothing on this surface decrypts them:
             * a support agent verifies against what the customer already told
             * them, which is the workflow the blind index supports.
             */}
            <dd>
              {account.data.hasEmail ? 'email' : 'no email'}
              {account.data.emailVerified ? ' (verified)' : ''} ·{' '}
              {account.data.hasPhone ? 'phone' : 'no phone'}
              {account.data.phoneVerified ? ' (verified)' : ''}
            </dd>
            <dt className="text-foreground-muted">Created</dt>
            <dd className="font-mono">{account.data.createdAt}</dd>
            <dt className="text-foreground-muted">Deleted</dt>
            <dd className="font-mono">
              {account.data.deletedAt === null
                ? '—'
                : `${account.data.deletedAt} · restorable until ${account.data.restoreUntil ?? 'unknown'}`}
            </dd>
            <dt className="text-foreground-muted">Live sessions</dt>
            <dd className="font-mono tabular-nums">{account.data.activeSessions}</dd>
          </dl>
        ) : (
          <ReadNotice reason={account.reason} />
        )}
      </Panel>

      <Panel
        title="Roles"
        description="Grants take effect on this account's next request — roles are read per request and never stamped into a token."
      >
        {!catalogue.ok ? (
          <ReadNotice reason={catalogue.reason} />
        ) : !assignments.ok ? (
          <ReadNotice reason={assignments.reason} />
        ) : can(session, 'permission.role.assign') ? (
          <GrantForm
            userId={entry}
            roles={catalogue.data.roles}
            assignments={assignments.data}
            csrfField={<CsrfField />}
          />
        ) : assignments.data.length === 0 ? (
          <EmptyNotice>This account holds no role.</EmptyNotice>
        ) : (
          <ul className="space-y-1 text-sm">
            {assignments.data.map((assignment) => (
              <li key={assignment.id} className="font-mono">
                {assignment.role} · {assignment.scopeId ?? 'platform-wide'}
              </li>
            ))}
          </ul>
        )}
      </Panel>

      {can(session, 'permission.user.suspend') ? (
        <Panel
          title="Enforcement"
          description="Suspend, ban, unban or reinstate. Each writes an append-only audit row with the reason."
        >
          <StatusForm userId={entry} csrfField={<CsrfField />} />
        </Panel>
      ) : null}

      {can(session, 'permission.user.impersonate') ? (
        <Panel title="Impersonate" description="AUTH-7. Recorded against you, and time-bounded.">
          <ImpersonateForm userId={entry} csrfField={<CsrfField />} />
        </Panel>
      ) : null}

      <Panel
        title="History"
        description="Every change made to this account through an admin route."
      >
        <Link
          className="text-sm text-link underline underline-offset-2"
          href={`/system/audit-logs?entityType=user&entityId=${encodeURIComponent(entry)}` as Route}
        >
          Open the audit log filtered to this account
        </Link>
        <p className="mt-2 text-xs text-foreground-muted">
          Device, login and location history are support-dossier panels rather than audit rows —
          they are the account&rsquo;s own activity (<span className="font-mono">AUTH-8</span>),
          which lives in Cassandra and is written best-effort so a history failure never fails the
          thing it records.
        </p>
      </Panel>
    </>
  );
}
