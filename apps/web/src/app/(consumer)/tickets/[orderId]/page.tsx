/**
 * `/tickets/:orderId` — one order (`RSVP-4`; P86c · TASK-086c).
 *
 * `GET /me/tickets/:orderId` **settles a pending payment on the way** (ADR-104
 * §5), so opening this page is one of the three doors that finishes a checkout
 * Stripe has already taken — the other two being the delayed job and the
 * sweep. That is why nothing here polls and why a buyer who closed the tab
 * mid-payment finds the order settled when they come back.
 *
 * It shows the lines, the discount, the fee and what was refunded, and
 * nothing else: there is no card, no address and no buyer name, because the
 * only person who reads it is the buyer.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound, redirect } from 'next/navigation';
import { getLocale, getTranslations } from 'next-intl/server';
import { Badge, Button, formatMoney } from '@jeiger/ui';
import { IdSchema } from '@jeiger/contracts';

import { glassPanel } from '@/lib/glass';
import { myTicketHref } from '@/lib/attendance-view';
import { eventHref } from '@/lib/event-form';
import { hasSessionCookie } from '@/lib/server/session';
import { isRefused, myTicketOrder } from '@/lib/server/tickets';
import { WALLET_PATH } from '@/lib/ticket-view';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('tickets.order');
  return { title: t('title'), robots: { index: false, follow: false } };
}

export default async function TicketOrderPage({
  params,
}: {
  readonly params: Promise<{ readonly orderId: string }>;
}): Promise<React.JSX.Element> {
  const { orderId } = await params;
  if (!IdSchema.safeParse(orderId).success) notFound();
  if (!(await hasSessionCookie())) {
    redirect(`/login?next=${encodeURIComponent(`/tickets/${orderId}`)}`);
  }

  const [t, locale, order] = await Promise.all([
    getTranslations('tickets.order'),
    getLocale(),
    myTicketOrder(orderId),
  ]);
  if (order === null) notFound();
  if (isRefused(order)) {
    return (
      <div className="flex max-w-2xl flex-col gap-4">
        <h1 className="type-h1">{t('title')}</h1>
        <p className="text-sm" data-testid="order-refused">
          {order.message}
        </p>
      </div>
    );
  }

  const money = (minor: number): string => formatMoney(minor, order.currency, locale);

  return (
    <article className="flex max-w-2xl flex-col gap-6" aria-labelledby="order-title">
      <header className="flex flex-wrap items-center gap-2">
        <h1 id="order-title" className="type-h1 flex-1">
          {t('title')}
        </h1>
        <Badge data-testid="order-status">{t(`status.${order.status}`)}</Badge>
      </header>

      <p className="type-body">
        <Link
          href={eventHref(order.eventId)}
          className="text-link underline-offset-2 hover:underline"
        >
          {order.eventTitle ?? t('untitledEvent')}
        </Link>
      </p>

      <dl
        className={glassPanel('grid grid-cols-[1fr_auto] gap-x-6 gap-y-1 p-5 text-sm')}
        data-testid="order-lines"
      >
        {order.lines.map((line) => (
          <div key={line.tierId} className="contents">
            <dt>
              {line.tierName} × {line.quantity}
              {line.earlyBird ? ` · ${t('earlyBird')}` : ''}
            </dt>
            <dd className="text-right tabular-nums">{money(line.lineMinor)}</dd>
          </div>
        ))}
        {order.discountMinor === 0 ? null : (
          <>
            <dt>{t('discount', { code: order.promoCode ?? '' })}</dt>
            <dd className="text-right tabular-nums">−{money(order.discountMinor)}</dd>
          </>
        )}
        {/* An exempt buyer's fee was never resolved, so there is no line (q651). */}
        {order.feeExempt ? null : (
          <>
            <dt>{t('serviceFee')}</dt>
            <dd className="text-right tabular-nums">{money(order.serviceFeeMinor)}</dd>
          </>
        )}
        <dt className="font-semibold">{t('total')}</dt>
        <dd className="text-right font-semibold tabular-nums" data-testid="order-total">
          {money(order.totalMinor)}
        </dd>
        {order.refundedMinor === 0 ? null : (
          <>
            <dt>{t('refunded')}</dt>
            <dd className="text-right tabular-nums" data-testid="order-refunded">
              {money(order.refundedMinor)}
            </dd>
          </>
        )}
      </dl>

      <div className="flex flex-wrap gap-2">
        {order.status === 'paid' ? (
          <Button asChild>
            <Link href={myTicketHref(order.eventId)}>{t('showCode')}</Link>
          </Button>
        ) : null}
        <Button asChild variant="secondary">
          <Link href={WALLET_PATH}>{t('toWallet')}</Link>
        </Button>
      </div>
    </article>
  );
}
