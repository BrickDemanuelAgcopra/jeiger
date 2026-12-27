/**
 * To-go (P97d · `RST-2`; feature map §22 row 3 "to-go"; the API is P97b's,
 * ADR-131 §4).
 *
 * One local day's pickups in pickup order, and the form that takes an order.
 * An order is a ticket on the host stand — who, what, when — with **no price**:
 * menus and online ordering are `RST-3`'s, and a free-text order cannot keep
 * "every movement is a transaction" (PRD §12 q872). The page says so.
 *
 * ## Each order offers what its status allows
 *
 * `toGoActionsFor` is the contracts transition table the service asks, swept
 * per status in the unit test. Moving an order along is never gated — a lapsed
 * add-on still hands over the bag — and taking a new one is, so the form is
 * drawn and the API's refusal is the answer (P81b).
 *
 * ## The day is the listing's
 *
 * `?date=` is a local date in the listing's zone, read through the book's own
 * `dateFromParam`, and the default pickup the form offers is twenty minutes
 * from the **server's** now, written in that zone.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import type { Route } from 'next';
import { notFound } from 'next/navigation';
import { getFormatter, getTranslations } from 'next-intl/server';
import { Badge } from '@jeiger/ui';

import { CsrfField } from '@/components/csrf-field';
import { ToGoActions, ToGoForm } from '@/components/guest-manager/guest-manager-forms';
import { EmptyNotice, PageHeader, Panel, ReadNotice } from '@/components/panel';
import { PermissionRequired } from '@/components/section';
import { ReservationTabs } from '@/components/reservations/reservation-tabs';
import { localFromInstant } from '@/lib/business-page-form';
import { textThreadPath, toGoActionsFor } from '@/lib/guest-manager';
import { can } from '@/lib/membership';
import { dateFromParam, shiftDay, todayAt } from '@/lib/reservation-day';
import { reservationTabPath } from '@/lib/reservation-nav';
import { businessDetail } from '@/lib/server/business';
import { toGoOrders } from '@/lib/server/guest-manager';
import { membership } from '@/lib/server/memberships';

const MANAGE = 'permission.reservation.manage';

/** How far ahead the form's pickup starts. A default, not a rule — the host changes it. */
const DEFAULT_LEAD_MS = 20 * 60_000;

/** The wire ceiling on what was ordered (`ToGoOrderWriteSchema.items`). */
const ITEMS_MAX = 500;

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('reservations');
  return { title: t('tabs.toGo') };
}

export default async function ToGoPage({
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

  const detail = await businessDetail(businessId);
  const timezone = detail.ok ? detail.data.timezone : null;
  const zone = timezone ?? 'UTC';
  const now = new Date();
  const date = dateFromParam(
    typeof query['date'] === 'string' ? query['date'] : undefined,
    zone,
    now,
  );
  const isToday = date === todayAt(zone, now);
  const orders = await toGoOrders(businessId, date);

  const time = (iso: string): string =>
    format.dateTime(new Date(iso), { timeZone: zone, hour: 'numeric', minute: '2-digit' });
  const dayLabel = format.dateTime(new Date(`${date}T12:00:00Z`), {
    timeZone: 'UTC',
    weekday: 'long',
    day: 'numeric',
    month: 'long',
  });
  const here = reservationTabPath(businessId, 'to-go');

  return (
    <>
      <PageHeader title={t('tabs.toGo')} description={t('toGo.subtitle')} />
      <ReservationTabs businessId={businessId} active="to-go" />

      <Panel
        title={t('toGo.dayTitle', { day: dayLabel })}
        description={t('toGo.dayHint')}
        actions={
          <nav aria-label={t('changeDay')} className="flex flex-wrap gap-2 text-sm">
            <Link
              href={`${here}?date=${shiftDay(date, -1)}` as Route}
              className="text-link underline underline-offset-2"
            >
              {t('previousDay')}
            </Link>
            <Link href={here as Route} className="text-link underline underline-offset-2">
              {t('today')}
            </Link>
            <Link
              href={`${here}?date=${shiftDay(date, 1)}` as Route}
              className="text-link underline underline-offset-2"
            >
              {t('nextDay')}
            </Link>
          </nav>
        }
      >
        {!orders.ok ? (
          <ReadNotice reason={orders.reason} />
        ) : orders.data.length === 0 ? (
          <EmptyNotice>{t('toGo.empty')}</EmptyNotice>
        ) : (
          <ul className="divide-y divide-border" data-testid="to-go-orders">
            {orders.data.map((order) => (
              <li
                key={order.id}
                className="space-y-2 py-4 first:pt-0 last:pb-0"
                data-testid={`to-go-order-${order.id}`}
              >
                <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                  <span className="font-medium">{order.guestName ?? t('toGo.noName')}</span>
                  <span className="text-sm text-foreground-muted">
                    {t('toGo.pickup', { time: time(order.pickupAt) })}
                  </span>
                  <Badge size="sm" data-testid="to-go-status">
                    {t(`toGo.statuses.${order.status}`)}
                  </Badge>
                </div>
                {order.items === null ? null : (
                  <p className="whitespace-pre-line text-sm">{order.items}</p>
                )}
                <p className="text-sm text-foreground-muted">
                  {order.guestPhone === null ? (
                    t('toGo.noPhone')
                  ) : (
                    <>
                      {order.guestPhone}{' '}
                      <Link
                        href={
                          textThreadPath(businessId, {
                            subjectType: 'to_go',
                            subjectId: order.id,
                          }) as Route
                        }
                        className="text-link underline underline-offset-2"
                        aria-label={t('toGo.textLabel', {
                          name: order.guestName ?? t('toGo.noName'),
                        })}
                      >
                        {t('texts.open')}
                      </Link>
                    </>
                  )}
                </p>
                <ToGoActions
                  businessId={businessId}
                  orderId={order.id}
                  offered={toGoActionsFor(order.status)}
                  csrfField={<CsrfField />}
                />
              </li>
            ))}
          </ul>
        )}
      </Panel>

      <Panel title={t('toGo.takeTitle')} description={t('toGo.takeHint')}>
        <ToGoForm
          businessId={businessId}
          defaultPickup={
            isToday
              ? localFromInstant(new Date(now.getTime() + DEFAULT_LEAD_MS).toISOString(), timezone)
              : `${date}T12:00`
          }
          itemsMax={ITEMS_MAX}
          csrfField={<CsrfField />}
        />
      </Panel>
    </>
  );
}
