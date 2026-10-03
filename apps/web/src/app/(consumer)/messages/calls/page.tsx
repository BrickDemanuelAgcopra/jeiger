/**
 * `/messages/calls` — the viewer's call history (`SOC-3`, feature map §19
 * "Call"; TASK-104b over `GET /me/calls`).
 *
 * Newest first, thirty a page, `?cursor=` for the next. Each row reads from
 * the viewer's side (`callHistoryEntryOf`): outgoing or incoming, voice or
 * video, how it went — a missed call is the callee's, "No answer" the
 * caller's — the duration of an answered one, when, and the thread it
 * belongs to. This page **is** the missed-call notice for now: nothing pushes
 * one (q1058).
 *
 * Erased accounts read as "Someone", as everywhere in messaging. Answered
 * whether or not calling is open here today — a past call is still the
 * person's own record.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { getFormatter, getTranslations } from 'next-intl/server';
import { callHistoryEntryOf, formatCallDuration } from '@jeiger/contracts';
import { Button, Icon } from '@jeiger/ui';

import { callHistory } from '@/lib/server/calls';
import { profilesById } from '@/lib/server/messaging';
import { myProfile } from '@/lib/server/profile';
import { hasSessionCookie } from '@/lib/server/session';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('calls.history');
  return { title: t('heading'), robots: { index: false, follow: false } };
}

export default async function CallHistoryPage({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const [t, tCalls, format, signedIn, params] = await Promise.all([
    getTranslations('calls.history'),
    getTranslations('calls'),
    getFormatter(),
    hasSessionCookie(),
    searchParams,
  ]);
  if (!signedIn) redirect(`/login?next=${encodeURIComponent('/messages/calls')}`);

  const cursor = typeof params['cursor'] === 'string' ? params['cursor'] : undefined;
  const [page, me] = await Promise.all([callHistory(cursor), myProfile()]);
  const viewerId = me?.userId ?? '';
  const rows = (page?.items ?? []).flatMap((call) => {
    const entry = callHistoryEntryOf(call, viewerId);
    return entry === null ? [] : [{ call, entry }];
  });
  const people = await profilesById([
    ...new Set(
      rows.flatMap(({ entry }) => (entry.counterpartId === null ? [] : [entry.counterpartId])),
    ),
  ]);

  return (
    <div className="flex max-w-2xl flex-col gap-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="type-h1">{t('heading')}</h1>
        <Button asChild variant="secondary" size="sm">
          <Link href="/messages">{t('back')}</Link>
        </Button>
      </div>

      {page === null ? <p role="alert">{t('stale')}</p> : null}

      {rows.length === 0 ? (
        <p className="type-body-sm text-foreground-muted">{t('empty')}</p>
      ) : (
        <ul aria-label={t('listLabel')} className="flex flex-col gap-2">
          {rows.map(({ call, entry }) => {
            const name =
              (entry.counterpartId === null
                ? undefined
                : people.get(entry.counterpartId)?.displayName) ?? tCalls('someone');
            const missed = entry.outcome === 'missed';
            return (
              <li
                key={call.id}
                className="flex items-center gap-3 rounded-card border border-border p-3"
              >
                <Icon
                  name={call.media === 'video' ? 'video' : 'phone'}
                  className={missed ? 'size-5 text-danger' : 'size-5 text-foreground-muted'}
                  aria-hidden
                />
                <div className="flex min-w-0 flex-1 flex-col">
                  <span className="type-label truncate">{name}</span>
                  <span className={missed ? 'type-caption text-danger' : 'type-caption'}>
                    {t(`kind.${entry.direction}.${call.media}`)} ·{' '}
                    {entry.outcome === 'answered' && call.durationSeconds !== null
                      ? t('duration', { duration: formatCallDuration(call.durationSeconds) })
                      : tCalls(`outcome.${entry.outcome}`)}
                  </span>
                  <time dateTime={call.startedAt} className="type-caption text-foreground-muted">
                    {format.dateTime(new Date(call.startedAt), {
                      dateStyle: 'medium',
                      timeStyle: 'short',
                    })}
                  </time>
                </div>
                <Link
                  href={`/messages/${encodeURIComponent(call.conversationId)}`}
                  className="type-caption underline-offset-4 hover:underline"
                  aria-label={t('openThreadLabel', { name })}
                >
                  {t('openThread')}
                </Link>
              </li>
            );
          })}
        </ul>
      )}

      {page?.nextCursor == null ? null : (
        <Button asChild variant="secondary" className="self-start">
          <Link href={`/messages/calls?cursor=${encodeURIComponent(page.nextCursor)}`}>
            {t('more')}
          </Link>
        </Button>
      )}
    </div>
  );
}
