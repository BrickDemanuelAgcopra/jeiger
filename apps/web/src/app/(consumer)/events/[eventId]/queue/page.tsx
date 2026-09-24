/**
 * `/events/:eventId/queue` — the organizer's waitlist (`RSVP-2`; P86c ·
 * TASK-086c; feature map §14 row 2, Business/Organizer column).
 *
 * ## Why an organizer console lives in the consumer app
 *
 * An event **need not belong to a group**. `EventAccess.canEdit` is
 * "`organizerUserId` is you, **or** you hold `permission.event.edit` at the
 * event's group", and a Date Event and a standalone Meetup have no group at
 * all — so a console under `apps/business`'s `/g/:groupId` could not reach
 * most of the events this one is for. The response console (`CS-6`, P53) and
 * the Money page (`CS-8`, P77b) are here for the same reason, and the queue
 * and the door join them.
 *
 * ## The API decides who may see it
 *
 * `GET …/waitlist/line` is a 404 for anybody who is not an editor, so `null`
 * is `notFound()` and this page has no idea what an editor is. That is the
 * point: a page that worked out who may organize an event would be a second
 * answer to a question `RbacService` and `EventAccess` already answer.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { getLocale, getTranslations } from 'next-intl/server';
import { Button } from '@jeiger/ui';
import { IdSchema } from '@jeiger/contracts';

import { QueueConsole } from '@/components/events/queue-console';
import { eventDoorHref } from '@/lib/attendance-view';
import { eventHref } from '@/lib/event-form';
import { csrfToken } from '@/lib/server/csrf';
import { eventView, waitlistLine } from '@/lib/server/events';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('events.queue');
  return { title: t('title'), robots: { index: false, follow: false } };
}

export default async function EventQueuePage({
  params,
}: {
  readonly params: Promise<{ readonly eventId: string }>;
}): Promise<React.JSX.Element> {
  const { eventId } = await params;
  if (!IdSchema.safeParse(eventId).success) notFound();

  const [t, locale, line, event, csrf] = await Promise.all([
    getTranslations('events.queue'),
    getLocale(),
    waitlistLine(eventId),
    eventView(eventId),
    csrfToken(),
  ]);
  if (line === null) notFound();

  return (
    <article className="flex max-w-3xl flex-col gap-6" aria-labelledby="queue-title">
      <header className="flex flex-col gap-1">
        <h1 id="queue-title" className="type-h1">
          {t('title')}
        </h1>
        <p className="text-sm text-foreground-muted">{event?.title ?? t('untitledEvent')}</p>
      </header>

      <QueueConsole csrf={csrf} eventId={eventId} line={line} locale={locale} />

      <div className="flex flex-wrap gap-2">
        <Button asChild variant="secondary">
          <Link href={eventDoorHref(eventId)}>{t('toDoor')}</Link>
        </Button>
        <Button asChild variant="ghost">
          <Link href={eventHref(eventId)}>{t('toEvent')}</Link>
        </Button>
      </div>
    </article>
  );
}
