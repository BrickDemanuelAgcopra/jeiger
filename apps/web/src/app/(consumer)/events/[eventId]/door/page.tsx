/**
 * `/events/:eventId/door` — the scanner and the door list (`RSVP-3`; P86c ·
 * TASK-086c; feature map §14 row 4, Business/Organizer column).
 *
 * Reachable by an editor **or a host** — `GET …/attendance` is the one read in
 * this family that admits both, because somebody on the door is not
 * necessarily somebody who may edit the event. This page does not work that
 * out: it reads, and a 404 is `notFound()`.
 *
 * The window the scanner works in is the API's, computed by `checkInWindow`
 * from the event's **end** (PRD §12 q637), and it is stated here as two
 * instants so that "not yet" and "that closed yesterday" are answerable at the
 * door rather than being a refusal nobody can explain to the person holding
 * the phone.
 *
 * `noindex`: a door list names people.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { getLocale, getTranslations } from 'next-intl/server';
import { Button } from '@jeiger/ui';
import { IdSchema } from '@jeiger/contracts';

import { DoorConsole } from '@/components/events/door-console';
import { eventWaitlistHref } from '@/lib/attendance-view';
import { eventHref } from '@/lib/event-form';
import { csrfToken } from '@/lib/server/csrf';
import { attendanceList, eventView } from '@/lib/server/events';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('events.door');
  return { title: t('title'), robots: { index: false, follow: false } };
}

export default async function EventDoorPage({
  params,
}: {
  readonly params: Promise<{ readonly eventId: string }>;
}): Promise<React.JSX.Element> {
  const { eventId } = await params;
  if (!IdSchema.safeParse(eventId).success) notFound();

  const [t, locale, list, event, csrf] = await Promise.all([
    getTranslations('events.door'),
    getLocale(),
    attendanceList(eventId),
    eventView(eventId),
    csrfToken(),
  ]);
  if (list === null) notFound();

  const when = (iso: string | null): string =>
    iso === null
      ? t('noStart')
      : new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' }).format(
          new Date(iso),
        );

  return (
    <article className="flex max-w-3xl flex-col gap-6" aria-labelledby="door-title">
      <header className="flex flex-col gap-1">
        <h1 id="door-title" className="type-h1">
          {t('title')}
        </h1>
        <p className="text-sm text-foreground-muted">{event?.title ?? t('untitledEvent')}</p>
        <p className="text-sm" data-testid="door-window">
          {t('window', { opens: when(list.opensAt), closes: when(list.closesAt) })}
        </p>
      </header>

      <DoorConsole csrf={csrf} eventId={eventId} list={list} locale={locale} />

      <div className="flex flex-wrap gap-2">
        <Button asChild variant="secondary">
          <Link href={eventWaitlistHref(eventId)}>{t('toQueue')}</Link>
        </Button>
        <Button asChild variant="ghost">
          <Link href={eventHref(eventId)}>{t('toEvent')}</Link>
        </Button>
      </div>
    </article>
  );
}
