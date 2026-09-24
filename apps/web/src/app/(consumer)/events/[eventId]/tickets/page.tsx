/**
 * `/events/:eventId/tickets` — the organizer's ticket catalogue (`RSVP-4`;
 * P86c · TASK-086c; feature map §14 row 5, Business/Organizer column).
 *
 * The buyer's page is `/events/:id/buy`; this is what decides what is on it.
 * Two paths rather than one screen with half its controls hidden, because they
 * ask two different questions of the API and are reached by two different
 * people (the P54 rule).
 *
 * ## Reading is not gated and writing is
 *
 * `GET …/tickets/manage/tiers` carries no `@Requires`, so an organizer whose
 * plan has lapsed can still *see* what they sold; every write carries
 * `@Requires('event.ticketing')`, and a refusal comes back on the form. That
 * is the "clearing what you already have is not gated" rule P81b wrote down —
 * and it is why this page does not read an entitlement to decide what to draw.
 *
 * A `null` read is the API's 404 for anybody who is not an editor.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { getLocale, getTranslations } from 'next-intl/server';
import { Button } from '@jeiger/ui';
import { IdSchema } from '@jeiger/contracts';

import { TicketCatalogue } from '@/components/events/ticket-catalogue';
import { eventHref } from '@/lib/event-form';
import { csrfToken } from '@/lib/server/csrf';
import { eventView } from '@/lib/server/events';
import { isRefused, manageTicketPromos, manageTicketTiers } from '@/lib/server/tickets';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('events.tickets');
  return { title: t('title'), robots: { index: false, follow: false } };
}

export default async function ManageTicketsPage({
  params,
}: {
  readonly params: Promise<{ readonly eventId: string }>;
}): Promise<React.JSX.Element> {
  const { eventId } = await params;
  if (!IdSchema.safeParse(eventId).success) notFound();

  const [t, locale, tiers, promos, event, csrf] = await Promise.all([
    getTranslations('events.tickets'),
    getLocale(),
    manageTicketTiers(eventId),
    manageTicketPromos(eventId),
    eventView(eventId),
    csrfToken(),
  ]);
  if (tiers === null) notFound();

  return (
    <article className="flex max-w-3xl flex-col gap-6" aria-labelledby="tickets-title">
      <header className="flex flex-col gap-1">
        <h1 id="tickets-title" className="type-h1">
          {t('title')}
        </h1>
        <p className="text-sm text-foreground-muted">{event?.title ?? t('untitledEvent')}</p>
      </header>

      {isRefused(tiers) ? (
        <p
          className="rounded-md border border-border bg-surface-muted px-3 py-2 text-sm"
          data-testid="catalogue-refused"
        >
          {tiers.message}
        </p>
      ) : (
        <TicketCatalogue
          csrf={csrf}
          eventId={eventId}
          tiers={tiers}
          promos={promos === null || isRefused(promos) ? [] : promos}
          locale={locale}
        />
      )}

      <Button asChild variant="secondary" className="self-start">
        <Link href={eventHref(eventId)}>{t('toEvent')}</Link>
      </Button>
    </article>
  );
}
