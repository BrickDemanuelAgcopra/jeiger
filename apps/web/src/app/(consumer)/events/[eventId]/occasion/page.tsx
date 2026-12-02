/**
 * `/events/:id/occasion` — TASK-251 (PRD §12 q1479): change a party's or a
 * friendly game's details. The organizer's (and a co-host's) page, like
 * `/edit`; anybody else is answered as if it did not exist.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound, redirect } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { currencyDigits, isOrganizerEvent } from '@jeiger/contracts';

import { OccasionForm } from '@/components/events/occasion-form';
import { eventHref } from '@/lib/event-form';
import { csrfToken } from '@/lib/server/csrf';
import { eventOccasion, eventView } from '@/lib/server/events';
import { hasSessionCookie } from '@/lib/server/session';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('events.occasion');
  return { title: t('editHeading'), robots: { index: false, follow: false } };
}

export default async function EventOccasionPage({
  params,
}: {
  readonly params: Promise<{ eventId: string }>;
}): Promise<React.JSX.Element> {
  const { eventId } = await params;
  if (!(await hasSessionCookie())) {
    redirect(`/login?next=${encodeURIComponent(`/events/${eventId}/occasion`)}`);
  }
  const event = await eventView(eventId);
  if (event === null || !isOrganizerEvent(event)) notFound();
  const [occasion, csrf, t] = await Promise.all([
    eventOccasion(event.id),
    csrfToken(),
    getTranslations('events.occasion'),
  ]);
  if (occasion === null) notFound();

  return (
    <div className="mx-auto flex w-full max-w-2xl flex-col gap-6">
      <div className="flex flex-col gap-2">
        <h1 className="type-h1 text-pretty">{t(`${occasion.occasion}.summaryHeading`)}</h1>
        <Link
          href={eventHref(event.id)}
          className="self-start text-sm underline underline-offset-4"
        >
          {t('backToEvent', { title: event.title ?? '' })}
        </Link>
      </div>
      <OccasionForm
        mode="edit"
        csrf={csrf}
        eventId={event.id}
        initial={occasion}
        currency={event.currency}
        currencyDigits={currencyDigits(event.currency)}
      />
    </div>
  );
}
