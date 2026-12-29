/**
 * The unified business inbox (`INB-1`, feature map §24).
 *
 * Messages, quote requests and — from P44 — venue and theme-product requests
 * all land here, which is what "unified" means: one list with one status
 * vocabulary, rather than a separate queue per source that somebody has to
 * remember to check.
 *
 * ## The subject filter is a filter, not a second inbox
 *
 * P54 added `?subjectType=`, so "just the venue requests" is a view of this
 * list rather than a screen of its own — which is the point of §24's "unified".
 * It is applied at the API: sifting a page here would return a page short by
 * however many rows did not match. Each row carries a badge naming what it is
 * about, so the unfiltered list still reads.
 *
 * The *decisions* on a venue request are not here. They are on the thread, and
 * on the Bookings section, both gated on `permission.reservation.manage` —
 * which a Customer Service account holding only the inbox permission does not
 * have (PRD §12 q231).
 *
 * The search is over the thread title and the AI lead summary. Message bodies
 * live in Cassandra and are not searched — that is the OpenSearch index's job,
 * and a `LIKE` over a time-series table would be the wrong query on the wrong
 * store.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import type { Route } from 'next';
import { notFound } from 'next/navigation';
import { getTranslations, getFormatter } from 'next-intl/server';
import { Badge, Button, Input } from '@jeiger/ui';
import { INBOX_SUBJECT_FILTERS, type InboxSubjectFilter } from '@jeiger/contracts';

import { EmptyNotice, PageHeader, Panel, ReadNotice } from '@/components/panel';
import { PermissionRequired } from '@/components/section';
import { can } from '@/lib/membership';
import { businessPath } from '@/lib/routes';
import { inbox } from '@/lib/server/inbox';
import { membership } from '@/lib/server/memberships';

const INBOX = 'permission.inbox.manage';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('inbox');
  return { title: t('title') };
}

export default async function InboxPage({
  params,
  searchParams,
}: {
  readonly params: Promise<{ businessId: string }>;
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const [{ businessId }, query, t, format] = await Promise.all([
    params,
    searchParams,
    getTranslations('inbox'),
    getFormatter(),
  ]);

  const mine = await membership(businessId);
  if (mine === undefined) notFound();
  if (!can(mine, INBOX)) return <PermissionRequired permission={INBOX} />;

  const status = typeof query['status'] === 'string' ? query['status'] : undefined;
  const search = typeof query['q'] === 'string' ? query['q'] : undefined;
  const subjectType = subjectFilterOf(query['subjectType']);
  const page = await inbox(businessId, { status, q: search, subjectType });

  return (
    <>
      <PageHeader title={t('title')} description={t('subtitle')} />
      <p className="mb-4 text-sm">
        <Link
          href={businessPath(businessId, 'inbox/automation') as Route}
          className="text-link underline underline-offset-2"
          data-testid="inbox-automation-link"
        >
          {t('automationLink')}
        </Link>
      </p>

      <Panel title={t('title')}>
        {/*
         * A plain GET form. The filters are in the URL, so a colleague can be
         * sent "the spam queue" as a link and a browser back button means what
         * it says.
         */}
        <form method="get" className="mb-4 flex flex-wrap items-end gap-3">
          <Input name="q" label={t('search')} defaultValue={search ?? ''} />
          <label className="space-y-1.5">
            <span className="type-label block">{t('statuses.new')}</span>
            <select
              name="status"
              defaultValue={status ?? ''}
              className="rounded-md border border-border bg-surface px-3 py-2 text-sm"
            >
              <option value="">{t('filterAll')}</option>
              {(['new', 'open', 'replied', 'archived', 'spam'] as const).map((value) => (
                <option key={value} value={value}>
                  {t(`statuses.${value}`)}
                </option>
              ))}
            </select>
          </label>
          <label className="space-y-1.5">
            <span className="type-label block">{t('subjects.label')}</span>
            <select
              name="subjectType"
              defaultValue={subjectType ?? ''}
              data-testid="inbox-subject-filter"
              className="rounded-md border border-border bg-surface px-3 py-2 text-sm"
            >
              <option value="">{t('filterAll')}</option>
              {INBOX_SUBJECT_FILTERS.map((value) => (
                <option key={value} value={value}>
                  {t(`subjects.${value}`)}
                </option>
              ))}
            </select>
          </label>
          <Button type="submit" variant="secondary">
            {t('search')}
          </Button>
        </form>

        {!page.ok ? (
          <ReadNotice reason={page.reason} />
        ) : page.data.items.length === 0 ? (
          <EmptyNotice>{t('empty')}</EmptyNotice>
        ) : (
          <ul className="divide-y divide-border">
            {page.data.items.map((thread) => (
              <li key={thread.id} className="flex items-center justify-between gap-3 py-3">
                <Link
                  href={businessPath(businessId, `inbox/${thread.id}`) as Route}
                  className="min-w-0 flex-1 truncate text-link underline underline-offset-2"
                >
                  {thread.title ?? thread.id.slice(0, 8)}
                </Link>
                <span className="flex shrink-0 items-center gap-2 text-xs text-foreground-muted">
                  {thread.lastMessageAt === null
                    ? null
                    : format.dateTime(new Date(thread.lastMessageAt), 'stamp')}
                  <Badge size="sm" data-testid="thread-subject">
                    {t(`subjects.${subjectOf(thread.subjectType)}`)}
                  </Badge>
                  <Badge size="sm">{t(`statuses.${thread.status ?? 'new'}`)}</Badge>
                </span>
              </li>
            ))}
          </ul>
        )}
      </Panel>
    </>
  );
}

/** A `?subjectType=` the catalogue knows, or nothing. A stray value is not an error. */
function subjectFilterOf(value: string | string[] | undefined): InboxSubjectFilter | undefined {
  if (typeof value !== 'string') return undefined;
  return (INBOX_SUBJECT_FILTERS as readonly string[]).includes(value)
    ? (value as InboxSubjectFilter)
    : undefined;
}

/**
 * Which badge a thread wears.
 *
 * A subject type the dashboard does not know — one a later prompt adds at the
 * API before this app is taught about it — reads as an ordinary message rather
 * than rendering a raw column value at somebody.
 */
function subjectOf(subjectType: string | null): InboxSubjectFilter {
  if (subjectType === null) return 'none';
  return (INBOX_SUBJECT_FILTERS as readonly string[]).includes(subjectType)
    ? (subjectType as InboxSubjectFilter)
    : 'none';
}
