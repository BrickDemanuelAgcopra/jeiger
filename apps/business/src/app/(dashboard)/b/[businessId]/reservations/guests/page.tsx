/**
 * The guestbook (P97d · `RST-2`; feature map §22 row 3 "guest profiles /
 * guestbook"; the API is P97b's, ADR-131 §1).
 *
 * Everybody the book has seen, most recent first, each with P81's record
 * (visits, no-shows, late cancellations) and what the host added. A guest is
 * who the book already knows — keyed by account, else by the number they gave
 * — and the wire carries a per-business digest, never the number's index, so
 * the link to a profile is that digest.
 *
 * Reading is never gated: a restaurant whose add-on lapsed still looks up who
 * is at the stand. The search is a plain GET form, so it works with no script
 * and the result is an address somebody can come back to.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import type { Route } from 'next';
import { notFound } from 'next/navigation';
import { getFormatter, getTranslations } from 'next-intl/server';
import { Badge, Button, Input } from '@jeiger/ui';

import { EmptyNotice, PageHeader, Panel, ReadNotice } from '@/components/panel';
import { PermissionRequired } from '@/components/section';
import { ReservationTabs } from '@/components/reservations/reservation-tabs';
import { GUESTBOOK_PAGE_SIZE, guestbookQueryOf } from '@/lib/guest-manager';
import { can } from '@/lib/membership';
import { reservationTabPath } from '@/lib/reservation-nav';
import { businessDetail } from '@/lib/server/business';
import { guestbook } from '@/lib/server/guest-manager';
import { membership } from '@/lib/server/memberships';

const MANAGE = 'permission.reservation.manage';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('reservations');
  return { title: t('tabs.guests') };
}

export default async function GuestbookPage({
  params,
  searchParams,
}: {
  readonly params: Promise<{ businessId: string }>;
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const [{ businessId }, query, t, format] = await Promise.all([
    params,
    searchParams,
    getTranslations('reservations'),
    getFormatter(),
  ]);

  const mine = await membership(businessId);
  if (mine === undefined) notFound();
  if (!can(mine, MANAGE)) return <PermissionRequired permission={MANAGE} />;

  const filter = guestbookQueryOf(query);
  const [page, detail] = await Promise.all([
    guestbook(businessId, filter),
    businessDetail(businessId),
  ]);
  const zone = (detail.ok ? detail.data.timezone : null) ?? 'UTC';
  const here = reservationTabPath(businessId, 'guests');

  const pageHref = (offset: number): Route => {
    const search = new URLSearchParams();
    if (filter.search !== undefined) search.set('q', filter.search);
    if (offset > 0) search.set('offset', String(offset));
    const text = search.toString();
    return `${here}${text.length === 0 ? '' : `?${text}`}` as Route;
  };

  return (
    <>
      <PageHeader title={t('tabs.guests')} description={t('guests.subtitle')} />
      <ReservationTabs businessId={businessId} active="guests" />

      <Panel title={t('guests.title')} description={t('guests.hint')}>
        <search className="mb-4 block">
          <form method="get" action={here} className="flex flex-wrap items-end gap-3">
            <Input
              name="q"
              type="search"
              label={t('guests.search')}
              defaultValue={filter.search ?? ''}
              maxLength={80}
              containerClassName="max-w-72"
              data-testid="guests-search"
            />
            <Button type="submit" variant="secondary" data-testid="guests-search-submit">
              {t('guests.searchSubmit')}
            </Button>
          </form>
        </search>

        {!page.ok ? (
          <ReadNotice reason={page.reason} />
        ) : page.data.items.length === 0 ? (
          <EmptyNotice>
            {filter.search === undefined ? t('guests.empty') : t('guests.noMatch')}
          </EmptyNotice>
        ) : (
          <>
            <p className="mb-2 text-sm text-foreground-muted">
              {t('guests.count', {
                from: filter.offset + 1,
                to: filter.offset + page.data.items.length,
                total: page.data.total,
              })}
            </p>
            <ul className="divide-y divide-border" data-testid="guests-list">
              {page.data.items.map((guest) => (
                <li key={guest.guestId} className="space-y-1 py-3 first:pt-0 last:pb-0">
                  <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                    <Link
                      href={`${here}/${guest.guestId}` as Route}
                      className="font-medium text-link underline underline-offset-2"
                      data-testid={`guest-${guest.guestId}`}
                    >
                      {guest.name ?? t('guests.noName')}
                    </Link>
                    <span className="text-sm text-foreground-muted">
                      {t('guests.lastSeen', {
                        day: format.dateTime(new Date(guest.lastSeenAt), {
                          timeZone: zone,
                          day: 'numeric',
                          month: 'short',
                          year: 'numeric',
                        }),
                      })}
                    </span>
                    {guest.hasAccount ? <Badge size="sm">{t('guests.account')}</Badge> : null}
                    {guest.emailCaptured ? (
                      <Badge size="sm">{t('guests.emailCaptured')}</Badge>
                    ) : null}
                    {guest.hasNote ? <Badge size="sm">{t('guests.hasNote')}</Badge> : null}
                  </div>
                  <p className="text-sm text-foreground-muted">
                    {t('card.history', {
                      visits: guest.history.visits,
                      noShows: guest.history.noShows,
                      lateCancels: guest.history.lateCancels,
                    })}
                  </p>
                  {guest.tags.length === 0 ? null : (
                    <p className="text-sm">
                      {t('guests.tagList', { list: format.list(guest.tags) })}
                    </p>
                  )}
                </li>
              ))}
            </ul>
            <nav aria-label={t('guests.pages')} className="mt-4 flex flex-wrap gap-3 text-sm">
              {filter.offset > 0 ? (
                <Link
                  href={pageHref(Math.max(0, filter.offset - GUESTBOOK_PAGE_SIZE))}
                  className="text-link underline underline-offset-2"
                >
                  {t('guests.previous')}
                </Link>
              ) : null}
              {filter.offset + page.data.items.length < page.data.total ? (
                <Link
                  href={pageHref(filter.offset + GUESTBOOK_PAGE_SIZE)}
                  className="text-link underline underline-offset-2"
                >
                  {t('guests.next')}
                </Link>
              ) : null}
            </nav>
          </>
        )}
      </Panel>
    </>
  );
}
