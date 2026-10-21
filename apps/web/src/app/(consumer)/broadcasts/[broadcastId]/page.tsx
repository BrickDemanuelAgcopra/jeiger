/**
 * `/broadcasts/:broadcastId` — a broadcast somebody was sent (`NOT-1`; P88d ·
 * TASK-088d over P88a's `GET /me/broadcasts/:id`).
 *
 * This path **is** the notification's deep link: the seeded copy writes
 * `BROADCAST_DEEP_LINK_TEMPLATE` (`/broadcasts/{{broadcastId}}`) and
 * `broadcastPath` builds the same string, so the copy, this route and the
 * phone's link are one contract (PRD §12 q541's lesson) — held by
 * `test/unit/broadcast-routes.test.ts`, which fails if this file moves.
 *
 * Signed-in only (the proxy's default): a broadcast is addressed to accounts.
 * The API answers the same 404 for "does not exist" and "was not sent to
 * you", so this page cannot tell them apart either and says neither — it is
 * `notFound()`. Reading it is what the campaign's `opened` figure counts.
 *
 * The body is plain text an organizer typed, rendered through React (escaped)
 * with its line breaks kept; nothing here is HTML.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { getLocale, getTranslations } from 'next-intl/server';
import { IdSchema, broadcastSubjectPath } from '@jeiger/contracts';

import { glassPanel } from '@/lib/glass';
import { receivedBroadcast } from '@/lib/server/broadcasts';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('broadcasts.received');
  return { title: t('title'), robots: { index: false, follow: false } };
}

export default async function ReceivedBroadcastPage({
  params,
}: {
  readonly params: Promise<{ readonly broadcastId: string }>;
}): Promise<React.JSX.Element> {
  const { broadcastId } = await params;
  if (!IdSchema.safeParse(broadcastId).success) notFound();

  const [broadcast, t, locale] = await Promise.all([
    receivedBroadcast(broadcastId),
    getTranslations('broadcasts.received'),
    getLocale(),
  ]);
  if (broadcast === null) notFound();

  const sentAt = new Intl.DateTimeFormat(locale, {
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(new Date(broadcast.sentAt));

  const subjectPath = broadcastSubjectPath(broadcast);

  return (
    <article className="flex max-w-2xl flex-col gap-4" aria-labelledby="broadcast-title">
      <p className="text-sm text-foreground-muted" data-testid="broadcast-about">
        {t(broadcast.subjectType === 'event' ? 'aboutEvent' : 'aboutGroup', {
          name: broadcast.subjectName,
        })}
      </p>
      <h1 id="broadcast-title" className="type-h1" data-testid="broadcast-heading">
        {broadcast.title}
      </h1>
      <p className="text-sm text-foreground-muted">
        {t('from', { sender: broadcast.senderName, when: sentAt })}
      </p>
      <div
        className={glassPanel('whitespace-pre-wrap break-words p-5 text-base')}
        data-testid="broadcast-text"
      >
        {broadcast.body}
      </div>
      {subjectPath === null ? null : (
        <p>
          <Link
            href={subjectPath}
            className="text-sm underline"
            data-testid="broadcast-subject-link"
          >
            {t(broadcast.subjectType === 'event' ? 'toEvent' : 'toGroup', {
              name: broadcast.subjectName,
            })}
          </Link>
        </p>
      )}
      <p className="text-xs text-foreground-muted">{t('why')}</p>
    </article>
  );
}
