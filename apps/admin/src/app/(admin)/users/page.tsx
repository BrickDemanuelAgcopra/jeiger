/**
 * Users (feature map §40 ▸ Users, §38 "Customer support console").
 *
 * ## Search is the whole of the entry point, and that is the data model talking
 *
 * There is no "all users" table here because there cannot be one:
 * `AdminUserSearchSchema` takes exactly one of `id` or `identifier`, and email
 * and phone are column-encrypted with a keyed blind index as the only way to
 * look an account up. A console that could page through every account would
 * need a query the platform deliberately does not support.
 *
 * ## The seven §40 cohorts are listed and are not tables yet
 *
 * Consumers, Business Owners/Staff, Organizers, Plus/Premium,
 * Elite/Recognitions, Verification and Suspended/Banned are lists of people.
 * Elite/Recognitions is P85e's badge holders; the rest were once filed under
 * TASK-089's analytics, which P89c found cannot list anybody — its read models
 * name nobody by design — so they point at PRD §12 q722. Each cohort page says
 * what the cohort *is* and where it stands, rather than rendering an empty
 * table that reads as "there is nobody in this group".
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import type { Route } from 'next';
import { notFound } from 'next/navigation';

import { EmptyNotice, PageHeader, Panel, ReadNotice } from '@/components/panel';
import { SectionIndex } from '@/components/shell/section-index';
import { UserSearch } from '@/components/users/user-search';
import { navSectionOf } from '@/lib/nav';
import { currentSession } from '@/lib/server/roles';
import { findUser } from '@/lib/server/users';

export const metadata: Metadata = { title: 'Users' };

export default async function UsersPage({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const params = await searchParams;
  const raw = params['q'];
  const term = typeof raw === 'string' && raw.trim().length > 0 ? raw.trim() : undefined;

  const session = await currentSession();
  const section = navSectionOf('/users');
  if (session === undefined || section === undefined) notFound();

  const result = term === undefined ? undefined : await findUser(term);

  return (
    <>
      <PageHeader
        title="Users"
        description="Find one account by id, address or number. There is no browse — the identifier columns are encrypted and reachable only through an exact-match blind index."
      />

      <Panel title="Find an account">
        <UserSearch term={term} />

        {result === undefined ? null : result.ok ? (
          <div className="mt-4">
            <Link
              href={`/users/${result.data.id}` as Route}
              className="flex flex-col gap-1 rounded-card border border-border p-3 hover:bg-surface-muted"
            >
              <span className="font-mono text-sm">{result.data.id}</span>
              <span className="text-sm">
                {result.data.displayName ?? 'no display name'} · {result.data.userType} ·{' '}
                {result.data.status}
              </span>
            </Link>
          </div>
        ) : result.reason === 'not_found' ? (
          <div className="mt-4">
            <EmptyNotice>
              No account matches that. An address or number has to match exactly — the lookup goes
              through a blind index, so a partial one finds nothing rather than finding something
              close.
            </EmptyNotice>
          </div>
        ) : (
          <div className="mt-4">
            <ReadNotice reason={result.reason} />
          </div>
        )}
      </Panel>

      <Panel title="Cohorts" description="Feature map §40 ▸ Users.">
        <SectionIndex section={section} session={session} />
      </Panel>
    </>
  );
}
