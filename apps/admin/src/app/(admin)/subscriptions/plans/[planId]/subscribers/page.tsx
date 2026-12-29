/**
 * Subscriptions ▸ Plans ▸ one plan's subscribers (`PLAN-4`; TASK-329).
 *
 * `GET /admin/plans/:id/subscribers` (`permission.plan.read`): who holds the
 * plan now — its entitling subscriptions and the ones in dunning, newest
 * first. For an add-on each row names the listing it was bought or granted
 * for. Two writes under `permission.plan.edit`, which until this task had
 * routes and no screen: **grant** (a comp, a partner arrangement, a manual
 * fix) and **end**. The API audits both and announces the change, so the
 * account's next request sees it.
 *
 * Ending a **purchased** subscription here stops what it entitles and nothing
 * else: its billing is the provider's, and a subscriber who is still being
 * charged must be cancelled or refunded on the finance desk. The row says where
 * each subscription came from so that is never a surprise.
 *
 * ## The account is found, not pasted
 *
 * The grant form's account box starts with whatever the lookup above it found
 * (`?q=`, the Users console's own `UserSearch` over the same
 * `GET /admin/users` read — an id, an address or a number, matched exactly).
 * It is a GET form, so it works without script and the found account is a
 * link. **Not by name:** no read lists accounts by name, the address and the
 * number are reachable only through an exact-match blind index, and who may
 * browse people is PRD §12 q722's to answer. The lookup needs
 * `permission.user.read`; without it the box still takes a pasted id.
 *
 * §40 gives this page no node: it is a child of Plans, linked from each row.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import type { Route } from 'next';
import { notFound } from 'next/navigation';
import { Badge } from '@jeiger/ui';

import { CsrfField } from '@/components/csrf-field';
import { EmptyNotice, PageHeader, Panel, ReadNotice } from '@/components/panel';
import { Pager, one } from '@/components/pager';
import { EndSubscriptionForm, GrantPlanForm } from '@/components/subscriptions/subscriber-forms';
import { UserSearch } from '@/components/users/user-search';
import { DataTable, Dash, pageSummary } from '@/components/table';
import { can } from '@/lib/operator';
import { offsetOf } from '@/lib/page-queues';
import { planSubscribersPath, subscriberOutcomeOf } from '@/lib/plan-form';
import { currentSession } from '@/lib/server/roles';
import {
  PLAN_SUBSCRIBERS_PAGE_SIZE,
  planSubscribers,
  planWithMatrix,
} from '@/lib/server/subscriptions';
import { findUser } from '@/lib/server/users';

export const metadata: Metadata = { title: 'Plan subscribers' };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;

/** Where a subscription came from, in words. */
const STORE_LABELS: Readonly<Record<string, string>> = {
  admin: 'Granted here',
  web: 'Bought on the web',
  apple: 'Bought in the App Store',
  google: 'Bought on Google Play',
};

export default async function PlanSubscribersPage({
  params,
  searchParams,
}: {
  readonly params: Promise<{ planId: string }>;
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const [{ planId }, query] = await Promise.all([params, searchParams]);
  if (!UUID.test(planId)) notFound();
  const offset = offsetOf(one(query['offset']));
  const outcome = subscriberOutcomeOf(one(query['done']));
  const typed = one(query['q'])?.trim();
  const term = typed === undefined || typed.length === 0 ? undefined : typed;

  const [session, plan, subscribers] = await Promise.all([
    currentSession(),
    planWithMatrix(planId),
    planSubscribers(planId, offset),
  ]);
  if (!plan.ok && plan.reason === 'not_found') notFound();
  const canEdit = session !== undefined && can(session, 'permission.plan.edit');
  const csrf = <CsrfField />;
  // Asked only of an operator who could grant, and only when something was typed.
  const found = canEdit && term !== undefined ? await findUser(term) : undefined;
  const name = plan.ok ? plan.data.plan.name : 'this plan';
  const perListing = plan.ok && plan.data.plan.audience === 'business';
  const path = planSubscribersPath(planId);

  return (
    <>
      <PageHeader
        title={`Subscribers of ${name}`}
        description="Who holds this plan now. For an add-on, each row names the listing it was bought or granted for."
        actions={
          <Link
            className="text-sm text-link underline underline-offset-2"
            href={'/subscriptions/plans' as Route}
          >
            All plans
          </Link>
        }
      />
      {outcome === undefined ? null : (
        <output className="block text-sm text-success" data-testid="subscriber-outcome">
          {outcome}
        </output>
      )}

      <Panel
        title="Subscribers"
        description={
          subscribers.ok
            ? pageSummary(subscribers.data.items.length, subscribers.data.total, 'subscribers')
            : undefined
        }
      >
        {subscribers.ok ? (
          <>
            <DataTable
              caption={`Subscriptions to ${name} that have not ended`}
              empty="Nobody holds this plan."
              columns={[
                { key: 'since', header: 'Since', mono: true },
                { key: 'account', header: 'Account' },
                { key: 'listing', header: 'Listing' },
                { key: 'status', header: 'Status' },
                { key: 'from', header: 'From' },
                { key: 'ends', header: 'Ends', mono: true },
                { key: 'end', header: '' },
              ]}
              rows={subscribers.data.items.map((row) => ({
                key: row.id,
                cells: {
                  since: row.createdAt.slice(0, 10),
                  account: (
                    <Link
                      className="font-mono text-xs text-link underline underline-offset-2"
                      href={`/users/${row.userId}` as Route}
                    >
                      {row.userId.slice(0, 8)}
                    </Link>
                  ),
                  listing:
                    row.businessId === null ? (
                      <span className="text-foreground-muted">the account’s own</span>
                    ) : (
                      <Link
                        className="font-mono text-xs text-link underline underline-offset-2"
                        href={`/businesses/all-pending-claimed/${row.businessId}` as Route}
                      >
                        {row.businessId.slice(0, 8)}
                      </Link>
                    ),
                  status: (
                    <Badge mono size="sm" tone={row.status === 'active' ? 'success' : 'neutral'}>
                      {row.status}
                    </Badge>
                  ),
                  from: STORE_LABELS[row.store] ?? row.store,
                  ends: (row.endsAt ?? row.renewsAt)?.slice(0, 10) ?? <Dash />,
                  end: canEdit ? (
                    <EndSubscriptionForm
                      csrfField={csrf}
                      subscriptionId={row.id}
                      planId={planId}
                      label={`End the subscription of account ${row.userId.slice(0, 8)}`}
                    />
                  ) : null,
                },
              }))}
            />
            <Pager
              path={path}
              params={{}}
              offset={offset}
              shown={subscribers.data.items.length}
              total={subscribers.data.total}
              pageSize={PLAN_SUBSCRIBERS_PAGE_SIZE}
            />
            <p className="pt-3 text-sm text-foreground-muted">
              Ending a subscription that was bought stops what it entitles and nothing else. Its
              billing is the provider’s: cancel or refund it on the finance desk as well.
            </p>
          </>
        ) : (
          <ReadNotice reason={subscribers.reason} />
        )}
      </Panel>

      {canEdit ? (
        <Panel
          title="Grant this plan"
          description="A comp, a partner arrangement or a manual fix. Nothing is charged. It is recorded in the audit log under your name."
        >
          <UserSearch term={term} />
          {found === undefined ? null : found.ok ? (
            <p className="mt-3 text-sm" data-testid="grant-account-found">
              <Link
                className="font-mono text-xs text-link underline underline-offset-2"
                href={`/users/${found.data.id}` as Route}
              >
                {found.data.id}
              </Link>{' '}
              · {found.data.displayName ?? 'no display name'} · {found.data.userType} ·{' '}
              {found.data.status}. Its id is in the form below.
            </p>
          ) : found.reason === 'not_found' ? (
            <div className="mt-3">
              <EmptyNotice>
                No account matches that. An address or number has to match exactly; there is no
                search by name.
              </EmptyNotice>
            </div>
          ) : (
            <div className="mt-3">
              <ReadNotice reason={found.reason} />
            </div>
          )}
          <div className="mt-4">
            {/* Keyed by the found account, so a new lookup starts the box again. */}
            <GrantPlanForm
              key={found?.ok === true ? found.data.id : 'none'}
              csrfField={csrf}
              planId={planId}
              perListing={perListing}
              accountId={found?.ok === true ? found.data.id : undefined}
            />
          </div>
        </Panel>
      ) : (
        <output className="block text-sm text-foreground-muted">
          You hold <span className="font-mono">permission.plan.read</span> and not{' '}
          <span className="font-mono">permission.plan.edit</span>, so the subscribers are listed and
          nothing can be granted or ended.
        </output>
      )}
    </>
  );
}
