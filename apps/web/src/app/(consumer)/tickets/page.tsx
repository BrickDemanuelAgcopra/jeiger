/**
 * `/tickets` — the wallet (`RSVP-4`; P86c · TASK-086c; feature map §14 row 5,
 * Consumer column; ADR-104 §1).
 *
 * **It lists orders, not tickets.** There is no per-attendee ticket row: a
 * settled order writes the buyer's `rsvps` row with `guests = quantity - 1`,
 * so two people on one order share one place and one code (PRD §12 q648). The
 * thing you show at the door is the event's own code, which is why every
 * settled row here links to `/events/:id/ticket` rather than drawing a code of
 * its own.
 *
 * `?bought=1` is where the checkout lands. It is a flag and nothing else —
 * **no order id in the query** — because a confirmation whose whole content
 * came from an editable value in the address bar is a page that can be made to
 * say anything (the P53 rule). Reading the list is what settles a payment
 * Stripe has already taken, so the notice and the row arrive together.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { getLocale, getTranslations } from 'next-intl/server';
import { Badge, Button, formatMoney } from '@jeiger/ui';

import { myTicketHref } from '@/lib/attendance-view';
import { eventHref } from '@/lib/event-form';
import { hasSessionCookie } from '@/lib/server/session';
import { isRefused, myTicketOrders } from '@/lib/server/tickets';
import { orderHoldIsLive, ticketOrderHref } from '@/lib/ticket-view';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('tickets');
  return { title: t('title'), robots: { index: false, follow: false } };
}

export default async function TicketsPage({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  if (!(await hasSessionCookie())) redirect('/login?next=/tickets');

  const [t, locale, orders, query] = await Promise.all([
    getTranslations('tickets'),
    getLocale(),
    myTicketOrders(),
    searchParams,
  ]);
  const bought = query['bought'] === '1';
  const now = new Date();

  return (
    <div className="flex max-w-3xl flex-col gap-6">
      <h1 className="type-h1">{t('title')}</h1>

      {bought ? (
        <output
          className="block rounded-md border border-border bg-surface-muted px-3 py-2 text-sm"
          data-testid="tickets-bought"
        >
          {t('bought')}
        </output>
      ) : null}

      {isRefused(orders) ? (
        <p className="text-sm" data-testid="tickets-refused">
          {orders.message}
        </p>
      ) : orders === null || orders.length === 0 ? (
        <p className="text-sm text-foreground-muted" data-testid="tickets-empty">
          {t('empty')}
        </p>
      ) : (
        <ul className="flex flex-col gap-3">
          {orders.map((order) => (
            <li
              key={order.id}
              className="flex flex-col gap-2 rounded-lg border border-border p-4"
              data-testid="ticket-order"
            >
              <div className="flex flex-wrap items-center gap-2">
                <Link
                  href={eventHref(order.eventId)}
                  className="flex-1 font-medium text-link underline-offset-2 hover:underline"
                >
                  {order.eventTitle ?? t('untitledEvent')}
                </Link>
                <Badge size="sm" data-testid="order-status">
                  {t(`status.${order.status}`)}
                </Badge>
              </div>
              <p className="text-sm tabular-nums">
                {t('quantity', { n: order.quantity })} ·{' '}
                {formatMoney(order.totalMinor, order.currency, locale)}
                {order.refundedMinor > 0
                  ? ` · ${t('refunded', {
                      amount: formatMoney(order.refundedMinor, order.currency, locale),
                    })}`
                  : ''}
              </p>
              {orderHoldIsLive(order, now) ? (
                <p className="text-xs text-foreground-muted" data-testid="order-hold">
                  {t('holding')}
                </p>
              ) : null}
              <div className="flex flex-wrap gap-2">
                <Button asChild size="sm" variant="secondary">
                  <Link href={ticketOrderHref(order.id)}>{t('details')}</Link>
                </Button>
                {order.status === 'paid' ? (
                  <Button asChild size="sm">
                    <Link href={myTicketHref(order.eventId)}>{t('showCode')}</Link>
                  </Button>
                ) : null}
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
