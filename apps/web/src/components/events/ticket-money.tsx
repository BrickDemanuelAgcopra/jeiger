'use client';

/**
 * The organizer Money page's ticket half (`RSVP-4`; P86c · TASK-086c; feature
 * map §28 row 4; ADR-104 §7).
 *
 * ## A figure nobody has measured is a dash, never `0`
 *
 * `payoutMinor` is `null` until there is something to pay out, and it is
 * rendered as a dash with the reason beside it — "£0.00 is owed to you" and
 * "nothing has been worked out yet" are different facts, and only one of them
 * is true before an event ends (the P85d/P85e rule).
 *
 * ## There is no ticket commission, and the page says so
 *
 * Feature map §39 prices exactly one stream here — the buyer-side
 * `ticket_fee` — so the organizer is paid the face value after discounts and
 * refunds, and JEIGER keeps only what the buyer paid on top (PRD §12 q646).
 * That sentence is on the page because an organizer reading "taken £500,
 * payout £500" would otherwise wonder what the service fee line was for.
 *
 * ## A refund is a decision, not a figure
 *
 * The button is drawn from `canTransitionTicketOrder`, the same table
 * `TicketOrderService` asks under its row lock, so it appears exactly where
 * the service would take it; the refusal, if the row moved underneath, is the
 * API's.
 */

import { useActionState, useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { Badge, Button, formatMoney } from '@jeiger/ui';
import type { TicketSalesSummary } from '@jeiger/contracts';

import { glassPanel } from '@/components/events/panels';
import type { ActionResult } from '@/actions/action-result';
import { refundTicketOrder } from '@/actions/ticket.actions';
import { EventFields } from '@/components/events/event-fields';
import { FormError } from '@/components/forms/form-parts';
import { isKnownRefusal } from '@/lib/refusal-copy';
import { orderIsRefundable, TICKET_REFUSALS } from '@/lib/ticket-view';

export function TicketMoney({
  csrf,
  sales,
  locale,
}: {
  readonly csrf: string;
  readonly sales: TicketSalesSummary;
  readonly locale: string;
}): React.JSX.Element {
  const t = useTranslations('settlements.event.tickets');
  const money = (minor: number): string => formatMoney(minor, sales.currency, locale);
  const date = (iso: string): string =>
    new Intl.DateTimeFormat(locale, { dateStyle: 'medium' }).format(new Date(iso));

  return (
    <section aria-labelledby="ticket-money" className={glassPanel({ className: 'gap-4' })}>
      <h2 id="ticket-money" className="type-h3">
        {t('ticketsHeading')}
      </h2>

      <dl
        className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-1 text-sm"
        data-testid="ticket-money-figures"
      >
        <dt>{t('ticketsSold')}</dt>
        <dd className="tabular-nums" data-testid="tickets-sold">
          {sales.ticketsSold}
        </dd>
        <dt>{t('ticketsGross')}</dt>
        <dd className="tabular-nums" data-testid="tickets-gross">
          {money(sales.grossMinor)}
        </dd>
        <dt>{t('ticketsFee')}</dt>
        <dd className="tabular-nums">{money(sales.serviceFeeMinor)}</dd>
        {sales.refundedMinor === 0 ? null : (
          <>
            <dt>{t('ticketsRefunded')}</dt>
            <dd className="tabular-nums">{money(sales.refundedMinor)}</dd>
          </>
        )}
        <dt>{t('payout')}</dt>
        <dd className="tabular-nums" data-testid="ticket-payout">
          {sales.payoutMinor === null ? (
            <>
              {/*
               * A dash, and then why. `payoutBlockedReason` is the API's, and
               * a page that showed £0.00 here would be claiming a figure
               * nobody has worked out.
               */}
              <span aria-hidden="true">—</span>
              <span className="ml-2 text-foreground-muted">
                {sales.payoutBlockedReason === null
                  ? t('payoutBlocked.nothing_owed')
                  : t(`payoutBlocked.${sales.payoutBlockedReason}`)}
              </span>
            </>
          ) : (
            <>
              {money(sales.payoutMinor)}
              <span className="ml-2 text-foreground-muted">
                {sales.paidOutAt === null
                  ? sales.payoutDueAt === null
                    ? ''
                    : t('payoutDue', { date: date(sales.payoutDueAt) })
                  : t('payoutPaid', { date: date(sales.paidOutAt) })}
              </span>
            </>
          )}
        </dd>
      </dl>

      {sales.pendingOrders === 0 && sales.disputedOrders === 0 ? null : (
        <p className="text-sm text-foreground-muted" data-testid="ticket-open-orders">
          {sales.pendingOrders === 0 ? '' : t('ticketsPending', { n: sales.pendingOrders })}
          {sales.pendingOrders > 0 && sales.disputedOrders > 0 ? ' · ' : ''}
          {sales.disputedOrders === 0 ? '' : t('ticketsDisputed', { n: sales.disputedOrders })}
        </p>
      )}

      <p className="type-body-sm text-foreground-muted">{t('noCommission')}</p>

      <h3 className="type-label">{t('ordersHeading')}</h3>
      {sales.rows.length === 0 ? (
        <p className="text-sm text-foreground-muted" data-testid="ticket-orders-empty">
          {t('noOrders')}
        </p>
      ) : (
        <ul className="flex flex-col gap-2" data-testid="ticket-orders">
          {sales.rows.map((row) => (
            <li
              key={row.orderId}
              className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border p-3"
              data-testid="ticket-order-row"
            >
              <span className="flex flex-col">
                <span className="font-medium">{row.buyerName ?? t('someone')}</span>
                <span className="type-body-sm text-foreground-muted tabular-nums">
                  {row.quantity} · {money(row.subtotalMinor - row.discountMinor)}
                  {row.promoCode === null ? '' : ` · ${row.promoCode}`}
                  {row.refundedMinor > 0 ? ` · ${t('refunded')} ${money(row.refundedMinor)}` : ''}
                </span>
              </span>
              <Badge data-testid="ticket-order-status">{row.status}</Badge>
              {orderIsRefundable(row.status) ? (
                <RefundForm csrf={csrf} eventId={sales.eventId} orderId={row.orderId} />
              ) : null}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function RefundForm({
  csrf,
  eventId,
  orderId,
}: {
  readonly csrf: string;
  readonly eventId: string;
  readonly orderId: string;
}): React.JSX.Element {
  const t = useTranslations('settlements.event.tickets');
  const router = useRouter();
  const [result, formAction, pending] = useActionState(refundTicketOrder, undefined);

  useEffect(() => {
    if (result?.ok === true) router.refresh();
  }, [result, router]);

  return (
    <form action={formAction}>
      <EventFields csrf={csrf} eventId={eventId} />
      <input type="hidden" name="orderId" value={orderId} />
      <Button type="submit" variant="ghost" size="sm" loading={pending} data-testid="ticket-refund">
        {t('refund')}
      </Button>
      <Refusal result={result} />
    </form>
  );
}

function Refusal<T>({
  result,
}: {
  readonly result: ActionResult<T> | undefined;
}): React.JSX.Element | null {
  const t = useTranslations('events.buy.refused');
  if (result === undefined || result.ok) return null;
  if (!isKnownRefusal(TICKET_REFUSALS, result.code)) return <FormError result={result} />;
  return (
    <p role="alert" className="text-sm text-danger" data-testid="refund-refusal">
      {t(result.code ?? '')}
    </p>
  );
}
