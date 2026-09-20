/**
 * Enterprise & Networks ▸ Sponsors (`PAGE-1`, feature map §25 row 5, §40;
 * P82b).
 *
 * ## One built child under a planned section
 *
 * §40 files Sponsors here and the rest of Enterprise & Networks is `NET-1`'s
 * (TASK-101). The sidebar draws every child with its own permission, so a
 * planned section is no obstacle to a working queue underneath it.
 *
 * ## The read and the decision are two permissions, deliberately
 *
 * `permission.community.read` to see this queue and `permission.community.manage`
 * to decide — the API's own split, and what makes the **Read-only Auditor**
 * (derived as every internal permission whose `mutating` flag is false) able to
 * open this console and change nothing on it. A viewer holding only the read
 * gets a sentence naming the permission where the buttons would be, rather than
 * a control that 403s.
 *
 * ## Why a sponsor needs a queue at all, when a business post does not
 *
 * A sponsor is a logo and a link on a page **other people's members** read. So
 * it ships `pending` and shows nobody until it is approved here, and an edit to
 * an approved row's name, logo or link sends it back — otherwise anybody
 * running a group could swap an approved logo for an unapproved one. A business
 * post appears on its author's own page and needs none of that.
 *
 * `network` and `global` are catalogued scopes with nothing creating them:
 * `NET-1` is P2 and a platform sponsor is an administrator's own act, neither
 * of which exists yet. Rows of both would be listed here if they did.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import type { Route } from 'next';
import { SPONSOR_STATUSES } from '@jeiger/contracts';
import { Badge } from '@jeiger/ui';

import { CsrfField } from '@/components/csrf-field';
import { SponsorDecisionForm } from '@/components/page-moderation/decision-forms';
import { EmptyNotice, PageHeader, Panel, ReadNotice } from '@/components/panel';
import { pageSummary } from '@/components/table';
import { can } from '@/lib/operator';
import {
  PAGE_QUEUE_PAGE_SIZE,
  SPONSOR_QUEUES,
  SPONSOR_QUEUE_IDS,
  offsetOf,
  sponsorQueueOf,
} from '@/lib/page-queues';
import { listSponsors } from '@/lib/server/page-moderation';
import { currentSession } from '@/lib/server/roles';

export const metadata: Metadata = { title: 'Sponsors' };

const PATH = '/enterprise-networks/sponsors';

function href(params: Record<string, string | number | undefined>): Route {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === '' || value === 0) continue;
    search.set(key, String(value));
  }
  const query = search.toString();
  return (query === '' ? PATH : `${PATH}?${query}`) as Route;
}

export default async function SponsorsPage({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const params = await searchParams;
  const pick = (name: string): string | undefined =>
    typeof params[name] === 'string' ? params[name] : undefined;

  const queue = sponsorQueueOf(pick('queue'));
  const offset = offsetOf(pick('offset'));
  const screen = SPONSOR_QUEUES[queue];

  const [session, page] = await Promise.all([
    currentSession(),
    listSponsors({ status: screen.status, offset }),
  ]);

  const canDecide = session !== undefined && can(session, 'permission.community.manage');
  const decidedParam = pick('decided');
  const decided = SPONSOR_STATUSES.find((value) => value === decidedParam);

  return (
    <>
      <PageHeader
        title="Sponsors"
        description="Logos organizers put on their group pages. Seeing this queue needs permission.community.read and deciding needs permission.community.manage. A sponsor ships pending and shows nobody until it is approved; editing an approved one's name, logo or link sends it back here."
      />

      {decided === undefined ? null : (
        <output className="block text-sm text-success">
          Decided: {decided}. The organizer sees the note, and the decision is in the audit log.
        </output>
      )}

      <Panel title="Queue">
        <nav aria-label="Sponsor state" className="mb-4 flex flex-wrap gap-4 text-sm">
          {SPONSOR_QUEUE_IDS.map((id) => (
            <Link
              key={id}
              href={href({ queue: id })}
              aria-current={id === queue ? 'page' : undefined}
              className={
                id === queue
                  ? 'font-medium text-foreground'
                  : 'text-link underline underline-offset-2'
              }
            >
              {SPONSOR_QUEUES[id].label}
            </Link>
          ))}
        </nav>

        {!page.ok ? (
          <ReadNotice reason={page.reason} />
        ) : page.data.items.length === 0 ? (
          <EmptyNotice>Nothing is in this state.</EmptyNotice>
        ) : (
          <>
            <ul className="space-y-4">
              {page.data.items.map((sponsor) => (
                <li key={sponsor.id} className="space-y-2 rounded-md border border-border p-4">
                  <div className="flex flex-wrap items-center gap-2">
                    <h3 className="type-title-sm flex-1">{sponsor.name}</h3>
                    <Badge tone="neutral">{sponsor.scope}</Badge>
                    <Badge
                      tone={
                        sponsor.status === 'approved'
                          ? 'success'
                          : sponsor.status === 'rejected'
                            ? 'danger'
                            : 'neutral'
                      }
                    >
                      {sponsor.status}
                    </Badge>
                  </div>

                  {sponsor.description === null ? null : (
                    <p className="text-sm">{sponsor.description}</p>
                  )}

                  {/* The link as text, not as an anchor. A moderator deciding
                      whether a destination is acceptable should read it before
                      a click can take them there — and `sponsor.url_policy`
                      has already refused anything outside the allowed schemes
                      at the write. */}
                  <p className="text-sm break-all text-foreground-muted">
                    {sponsor.url ?? 'No link'} · logo {sponsor.logoMediaId} · group{' '}
                    {sponsor.scopeId ?? '—'}
                  </p>

                  {sponsor.decisionNote === null ? null : (
                    <p className="text-sm">Previous note: {sponsor.decisionNote}</p>
                  )}

                  <SponsorDecisionForm
                    sponsorId={sponsor.id}
                    from={sponsor.status}
                    csrfField={<CsrfField />}
                    canDecide={canDecide}
                  />
                </li>
              ))}
            </ul>

            <p className="mt-3 text-xs text-foreground-muted">
              {pageSummary(page.data.items.length, page.data.total, 'sponsors')}
            </p>

            <div className="mt-2 flex gap-4 text-sm">
              {offset > 0 ? (
                <Link
                  href={href({ queue, offset: Math.max(0, offset - PAGE_QUEUE_PAGE_SIZE) })}
                  className="text-link underline underline-offset-2"
                >
                  Previous
                </Link>
              ) : null}
              {offset + page.data.items.length < page.data.total ? (
                <Link
                  href={href({ queue, offset: offset + PAGE_QUEUE_PAGE_SIZE })}
                  className="text-link underline underline-offset-2"
                >
                  Next
                </Link>
              ) : null}
            </div>
          </>
        )}
      </Panel>
    </>
  );
}
