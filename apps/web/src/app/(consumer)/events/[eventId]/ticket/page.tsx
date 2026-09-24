/**
 * `/events/:eventId/ticket` — the code to show at the door (`RSVP-3`; P86c ·
 * TASK-086c; feature map §14 row 4, Consumer column).
 *
 * A page of its own rather than a panel on the event page, for two reasons.
 * Minting **replaces** the last code, so it must be an act somebody chooses
 * and not something a busy page does on every render; and what you hold up at
 * a door wants the whole screen, at the brightness a full-page white square
 * gets.
 *
 * `noindex` and `no-referrer`: a code is a bearer credential, and although it
 * is never in the URL, this is not a page a crawler should hold and not a path
 * to hand to whatever the person opens next.
 *
 * It is drawn for anybody the API will mint one for — `checkin_not_attending`
 * is the refusal for somebody who is not coming, and it is *shown* rather than
 * predicted here, because "are you on the list" is a read under the API's own
 * rules and a page that guessed would sometimes hide a code from somebody who
 * has one.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound, redirect } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { Button } from '@jeiger/ui';
import { IdSchema } from '@jeiger/contracts';

import { AttendeeCode } from '@/components/events/attendee-code';
import { eventHref } from '@/lib/event-form';
import { csrfToken } from '@/lib/server/csrf';
import { eventView, myAttendance } from '@/lib/server/events';
import { hasSessionCookie } from '@/lib/server/session';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('events.ticket');
  return {
    title: t('title'),
    robots: { index: false, follow: false },
    referrer: 'no-referrer',
  };
}

export default async function AttendeeTicketPage({
  params,
}: {
  readonly params: Promise<{ readonly eventId: string }>;
}): Promise<React.JSX.Element> {
  const { eventId } = await params;
  if (!IdSchema.safeParse(eventId).success) notFound();
  if (!(await hasSessionCookie()))
    redirect(`/login?next=${encodeURIComponent(`/events/${eventId}/ticket`)}`);

  const [t, event, csrf, history] = await Promise.all([
    getTranslations('events.ticket'),
    eventView(eventId),
    csrfToken(),
    myAttendance(5),
  ]);
  if (event === null) notFound();

  const already = history.items.find((row) => row.eventId === eventId);

  return (
    <article className="flex max-w-lg flex-col gap-6" aria-labelledby="ticket-title">
      <header className="flex flex-col gap-1">
        <h1 id="ticket-title" className="type-h1">
          {t('title')}
        </h1>
        <p className="text-sm text-foreground-muted">{event.title ?? t('untitledEvent')}</p>
      </header>

      {already === undefined ? null : (
        <p
          className="rounded-md border border-border bg-surface-muted px-3 py-2 text-sm"
          data-testid="already-recorded"
        >
          {t(`already.${already.attendance}`)}
        </p>
      )}

      <AttendeeCode csrf={csrf} eventId={eventId} />

      <Button asChild variant="secondary" className="self-start">
        <Link href={eventHref(eventId)}>{t('toEvent')}</Link>
      </Button>
    </article>
  );
}
