/**
 * `/events/:eventId/buy` — paid tickets (`RSVP-4`; P86c · TASK-086c; feature
 * map §14 row 5, Consumer column; ADR-104).
 *
 * The price list is `GET …/tickets/tiers`, which is `@Public()` — a sign-in
 * wall in front of "what does a ticket cost" is a wall in front of the reason
 * somebody followed the link — so a visitor sees the tiers and is asked to
 * sign in at the checkout, which is where an account is actually needed.
 *
 * The three answers the read can give are three different pages:
 *
 * - **A refusal** — `ticketing_unavailable` because the `event_ticketing` flag
 *   is off in this country, or `can()`'s own step. The page says so; it never
 *   draws an empty price list, which would read as "this event has no
 *   tickets".
 * - **`null`** — the event takes no money, or there is nothing on sale. A
 *   sentence and a link back.
 * - **Tiers** — the checkout.
 *
 * Signed-in only for the *act*, never for the page: `PUBLIC_PATTERNS` matches
 * the event page alone, so this path already needs a session at the edge. The
 * price list is read without one anyway, because the same component serves a
 * future public route and a read that depends on who is asking is a read that
 * will one day answer differently by accident.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { getLocale, getTranslations } from 'next-intl/server';
import { Button } from '@jeiger/ui';
import { IdSchema } from '@jeiger/contracts';

import { TicketCheckout } from '@/components/events/ticket-checkout';
import { eventHref } from '@/lib/event-form';
import { csrfToken } from '@/lib/server/csrf';
import { stripePublishableKey } from '@/lib/server/env';
import { eventView } from '@/lib/server/events';
import { isRefused, ticketTiers } from '@/lib/server/tickets';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('events.buy');
  return { title: t('title') };
}

export default async function BuyTicketsPage({
  params,
}: {
  readonly params: Promise<{ readonly eventId: string }>;
}): Promise<React.JSX.Element> {
  const { eventId } = await params;
  if (!IdSchema.safeParse(eventId).success) notFound();

  const [t, locale, event, tiers, csrf] = await Promise.all([
    getTranslations('events.buy'),
    getLocale(),
    eventView(eventId),
    ticketTiers(eventId),
    csrfToken(),
  ]);
  if (event === null) notFound();

  const back = (
    <Button asChild variant="secondary" className="self-start">
      <Link href={eventHref(eventId)}>{t('toEvent')}</Link>
    </Button>
  );

  return (
    <article className="flex max-w-2xl flex-col gap-6" aria-labelledby="buy-title">
      <header className="flex flex-col gap-1">
        <h1 id="buy-title" className="type-h1">
          {t('title')}
        </h1>
        <p className="text-sm text-foreground-muted">{event.title ?? t('untitledEvent')}</p>
      </header>

      {isRefused(tiers) ? (
        <p
          className="rounded-md border border-border bg-surface-muted px-3 py-2 text-sm"
          data-testid="tickets-refused"
        >
          {/*
           * The API's own sentence, kept: "ticketing is not available here" and
           * "your plan does not include this" are different facts, and only the
           * server knows which one this was.
           */}
          {tiers.message}
        </p>
      ) : tiers === null || tiers.length === 0 ? (
        <p className="text-sm text-foreground-muted" data-testid="tickets-none">
          {t('nothingOnSale')}
        </p>
      ) : (
        <TicketCheckout
          csrf={csrf}
          eventId={eventId}
          tiers={tiers}
          locale={locale}
          publishableKey={stripePublishableKey()}
          now={new Date().getTime()}
        />
      )}

      {back}
    </article>
  );
}
