/**
 * System ▸ Support Console (feature map §38 "Customer support console", §40).
 *
 * ## It is a registry, not a service that reads nine tables
 *
 * §38 lists nine kinds of thing an agent needs — account, verification,
 * subscription and entitlement status, device, login and location history,
 * moderation history, appeals, refunds, data requests, and a restricted
 * conversation viewer. Each is owned by whichever module holds the rows, and
 * each registers itself; `GET /admin/support/users/:id` assembles the dossier
 * from whatever registered.
 *
 * The consequence worth stating on this page: **a panel missing here means the
 * owning module is not loaded, not that the customer has no history.** The
 * dossier says which of the two it is, per panel, and the console renders that
 * distinction rather than flattening it — see `components/support/dossier-
 * panels.tsx`.
 *
 * ## Conversations are deliberately not fetched
 *
 * `/admin/support/users/:id/conversations` is gated at
 * `permission.user.impersonate` rather than `permission.user.read`, because
 * reading somebody's private messages is the same order of intrusion as acting
 * as them. Fetching it with the dossier would read every subject's threads on
 * every page view, and "was it opened?" is exactly the question an audit of a
 * privacy complaint asks.
 *
 * ## The support queue (TASK-092i)
 *
 * Above the dossier, the requests members filed (`GET /admin/support/requests`,
 * TASK-092g; feature map §39 "support-tier routing (priority queue SLA)") in
 * the order the API sorts them — priority first, then the earliest deadline,
 * then the oldest (`compareSupportQueue`). The queue is read on this page's own
 * permission; its moves are `permission.support.manage`, so an operator holding
 * only the read sees the rows and a sentence instead of controls. "Overdue" is
 * the API's verdict at the server's `now`, which the page prints beside it:
 * judging a deadline by the operator's clock would make one row overdue on one
 * screen and not on another. A request with no deadline says so — no SLA is
 * configured for its tier (`support.response_sla_hours` ships unset, PRD §12
 * q820) — rather than showing a dash that reads as "missing".
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import type { Route } from 'next';

import { notFound } from 'next/navigation';
import { Badge } from '@jeiger/ui';
import { SUPPORT_REQUEST_STATUSES, type SupportRequestStatus } from '@jeiger/contracts';

import { CsrfField } from '@/components/csrf-field';
import { EmptyNotice, PageHeader, Panel, ReadNotice } from '@/components/panel';
import { DossierPanels } from '@/components/support/dossier-panels';
import { SupportMoveForm } from '@/components/support/support-move-form';
import { DataTable } from '@/components/table';
import { UserSearch } from '@/components/users/user-search';
import { can } from '@/lib/operator';
import { currentSession } from '@/lib/server/roles';
import { findUser } from '@/lib/server/users';
import { supportDossier, supportQueue } from '@/lib/server/support';
import {
  SUPPORT_CONSOLE_PATH,
  SUPPORT_OUTCOMES,
  supportMoves,
  supportOutcomeOf,
  supportStatusFilterOf,
} from '@/lib/value-driver-consoles';

export const metadata: Metadata = { title: 'Support Console' };

export default async function SupportConsolePage({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const params = await searchParams;
  const userId = single(params['userId']);
  const term = single(params['q']);

  /*
   * Two ways in: a `userId` from a link (the account page sends one) or a
   * search term typed here. The lookup resolves the term to an id first,
   * because the dossier route takes an id and the blind index is the only way
   * an address becomes one.
   */
  const found = term === undefined ? undefined : await findUser(term);
  const resolved = userId ?? (found?.ok === true ? found.data.id : undefined);
  const dossier = resolved === undefined ? undefined : await supportDossier(resolved);
  const filter = supportStatusFilterOf(params['status']);
  const moved = supportOutcomeOf(params['moved']);
  const [session, queue] = await Promise.all([currentSession(), supportQueue(filter)]);
  if (session === undefined) notFound();
  const canMove = can(session, 'permission.support.manage');

  return (
    <>
      <PageHeader
        title="Support Console"
        description="Everything §38 lists about one account, assembled from the modules that own the rows."
      />

      {moved === undefined ? null : (
        <output className="block text-sm text-success" data-testid="support-moved">
          {SUPPORT_OUTCOMES[moved]}
        </output>
      )}

      <Panel
        title="Support requests"
        description="What members filed from their settings, priority tier first, then the earliest deadline, then the oldest. The tier was decided by the member's plan when they filed and does not change."
        actions={<QueueFilter filter={filter} />}
      >
        {queue.ok ? (
          <div className="space-y-3">
            <p className="text-sm text-foreground-muted" data-testid="support-queue-now">
              {`${queue.data.total} ${queue.data.total === 1 ? 'request' : 'requests'} · overdue judged at ${utcMinute(queue.data.now)} UTC, the server's clock.`}
              {canMove
                ? null
                : ' You can read this queue; taking, returning and closing a request needs permission.support.manage.'}
            </p>
            <DataTable
              caption="Support requests in the order an agent should answer them."
              empty={
                filter === undefined
                  ? 'Nobody is waiting — no open or in-progress request.'
                  : `No ${filter.replace('_', ' ')} request.`
              }
              columns={[
                { key: 'tier', header: 'Tier' },
                { key: 'subject', header: 'Request' },
                { key: 'status', header: 'Status' },
                { key: 'due', header: 'Due (UTC)', mono: true },
                { key: 'filed', header: 'Filed (UTC)', mono: true },
                { key: 'member', header: 'Member' },
                { key: 'moves', header: '' },
              ]}
              rows={queue.data.items.map((request) => ({
                key: request.id,
                cells: {
                  tier: (
                    <Badge
                      mono
                      size="sm"
                      tone={request.tier === 'priority' ? 'warning' : 'neutral'}
                    >
                      {request.tier}
                    </Badge>
                  ),
                  subject: (
                    <details>
                      <summary className="cursor-pointer text-sm">{request.subject}</summary>
                      <p className="mt-1 max-w-prose text-sm whitespace-pre-wrap">{request.body}</p>
                    </details>
                  ),
                  status: (
                    <span className="flex flex-wrap items-center gap-1">
                      <Badge mono size="sm">
                        {request.status.replace('_', ' ')}
                      </Badge>
                      {request.overdue ? (
                        <Badge mono size="sm" tone="danger">
                          overdue
                        </Badge>
                      ) : null}
                    </span>
                  ),
                  due:
                    request.dueAt === null ? (
                      <span className="text-xs text-foreground-subtle">no SLA for this tier</span>
                    ) : (
                      utcMinute(request.dueAt)
                    ),
                  filed: utcMinute(request.createdAt),
                  member: (
                    <Link
                      className="text-link underline underline-offset-2"
                      href={`${SUPPORT_CONSOLE_PATH}?userId=${request.userId}` as Route}
                    >
                      Open dossier
                    </Link>
                  ),
                  moves: canMove ? (
                    <span className="flex flex-wrap gap-2">
                      {supportMoves(request.status).map((to) => (
                        <SupportMoveForm
                          key={to}
                          csrfField={<CsrfField />}
                          requestId={request.id}
                          subject={request.subject}
                          to={to}
                          filter={filter}
                        />
                      ))}
                    </span>
                  ) : null,
                },
              }))}
            />
          </div>
        ) : (
          <ReadNotice reason={queue.reason} />
        )}
      </Panel>

      <Panel title="Subject">
        <UserSearch term={term} />
        {term !== undefined && resolved === undefined ? (
          <div className="mt-4">
            <EmptyNotice>
              No account matches that. An address or number has to match exactly — the lookup goes
              through a blind index.
            </EmptyNotice>
          </div>
        ) : null}
        {resolved === undefined ? null : (
          <p className="mt-4 text-sm">
            <Link
              className="text-link underline underline-offset-2"
              href={`/users/${resolved}` as Route}
            >
              Open this account&rsquo;s page
            </Link>{' '}
            <span className="font-mono text-xs text-foreground-muted">{resolved}</span>
          </p>
        )}
      </Panel>

      {dossier === undefined ? (
        <Panel title="Dossier">
          <EmptyNotice>Find an account to see its dossier.</EmptyNotice>
        </Panel>
      ) : (
        <Panel
          title="Dossier"
          description="A panel marked unavailable says why. The three reasons are different facts and an agent must not confuse them."
        >
          {dossier.ok ? (
            <DossierPanels dossier={dossier.data} />
          ) : (
            <ReadNotice reason={dossier.reason} />
          )}
        </Panel>
      )}
    </>
  );
}

/** The queue's status filter: plain links, so the filter is the address bar. */
function QueueFilter({
  filter,
}: {
  readonly filter: SupportRequestStatus | undefined;
}): React.JSX.Element {
  const options = [
    { href: SUPPORT_CONSOLE_PATH, label: 'Waiting', current: filter === undefined },
    ...SUPPORT_REQUEST_STATUSES.map((status) => ({
      href: `${SUPPORT_CONSOLE_PATH}?status=${status}`,
      label: status.replace('_', ' '),
      current: filter === status,
    })),
  ];
  return (
    <nav aria-label="Filter support requests" className="flex flex-wrap gap-3 text-sm">
      {options.map((option) => (
        <Link
          key={option.href}
          href={option.href as Route}
          aria-current={option.current ? 'page' : undefined}
          className={option.current ? 'font-medium' : 'text-link underline underline-offset-2'}
        >
          {option.label}
        </Link>
      ))}
    </nav>
  );
}

/** `2026-09-26T14:05:00.000Z` as `2026-09-26 14:05`. */
function utcMinute(iso: string): string {
  return iso.slice(0, 16).replace('T', ' ');
}

function single(value: string | string[] | undefined): string | undefined {
  if (typeof value !== 'string') return undefined;
  return value.length === 0 ? undefined : value;
}
