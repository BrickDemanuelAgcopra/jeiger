/**
 * `/share/date?t=` — a Share Date link (P69 · `DATE-6`; feature map §15).
 *
 * A dater with a confirmed Date Event sent this link to somebody they trust.
 * The page shows where and when, and who with, **as the date is now**: it is
 * read from the event on every request (`cache: no-store` in the API client),
 * which is what makes the link "updatable". Nothing here writes.
 *
 * - The read is made **without the viewer's session**: the link is the
 *   identity, and a signed-in friend is not the sharer.
 * - Each refusal — not found, turned off, expired — is a sentence rather than
 *   `notFound()`, the P53 rule for a page opened from a message.
 * - `noindex` and `referrer: no-referrer`, so the token in the address bar
 *   reaches neither a search engine nor another site's logs.
 * - Times are drawn in the **date's own zone**, with the zone named, because
 *   the friend may be somewhere else.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import { getLocale, getTranslations } from 'next-intl/server';
import { Button } from '@jeiger/ui';

import { isTimeZone } from '@/lib/event-form';
import { sharedDateByLink } from '@/lib/server/share-date';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('shareDate');
  return {
    title: t('heading'),
    robots: { index: false, follow: false },
    referrer: 'no-referrer',
  };
}

export default async function SharedDatePage({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const [query, t, locale] = await Promise.all([
    searchParams,
    getTranslations('shareDate'),
    getLocale(),
  ]);
  const token = typeof query['t'] === 'string' ? query['t'] : undefined;
  const found = await sharedDateByLink(token);

  if (found.kind !== 'ok') {
    const state = found.kind;
    return (
      <div className="flex max-w-xl flex-col gap-4" data-testid={`share-date-${state}`}>
        <h1 className="type-h1">{t(`states.${state}.heading`)}</h1>
        <p className="text-sm">{t(`states.${state}.body`)}</p>
        <Button asChild variant="secondary" className="self-start">
          <Link href="/">{t('home')}</Link>
        </Button>
      </div>
    );
  }

  const { view } = found;
  const zone = view.timezone !== null && isTimeZone(view.timezone) ? view.timezone : 'UTC';
  const when = new Intl.DateTimeFormat(locale, {
    dateStyle: 'full',
    timeStyle: 'short',
    timeZone: zone,
    timeZoneName: 'short',
  }).format(new Date(view.startsAt));
  const until = new Intl.DateTimeFormat(locale, {
    dateStyle: 'medium',
    timeStyle: 'short',
    timeZone: zone,
    timeZoneName: 'short',
  }).format(new Date(view.expiresAt));
  const sharer = view.sharerName ?? t('someone');
  const match = view.matchName ?? t('theirMatch');

  return (
    <article
      className="flex max-w-xl flex-col gap-6"
      aria-labelledby="share-date-title"
      data-testid="share-date"
    >
      <header className="flex flex-col gap-2">
        <h1 id="share-date-title" className="type-h1">
          {t('title', { sharer })}
        </h1>
        {view.status === 'cancelled' ? (
          <p className="text-sm font-semibold" data-testid="share-date-cancelled">
            {t('cancelled')}
          </p>
        ) : null}
      </header>

      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-3 text-sm">
        <dt className="font-semibold">{t('with')}</dt>
        <dd>{match}</dd>

        <dt className="font-semibold">{t('when')}</dt>
        <dd>
          <time dateTime={view.startsAt}>{when}</time>
          {view.durationMin !== null ? (
            <span className="text-foreground-muted">
              {' '}
              · {t('duration', { minutes: view.durationMin })}
            </span>
          ) : null}
        </dd>

        <dt className="font-semibold">{t('where')}</dt>
        <dd data-testid="share-date-where">
          {view.venue !== null ? (
            <>
              <span className="block">{view.venue.name}</span>
              {view.venue.address !== null ? (
                <span className="block text-foreground-muted">{view.venue.address}</span>
              ) : null}
            </>
          ) : null}
          {view.address !== null ? <span className="block">{view.address}</span> : null}
          {view.venue === null && view.address === null
            ? view.online
              ? t('online')
              : t('noPlace')
            : null}
        </dd>

        {view.title !== null ? (
          <>
            <dt className="font-semibold">{t('what')}</dt>
            <dd>{view.title}</dd>
          </>
        ) : null}
      </dl>

      <p className="text-xs text-foreground-muted">{t('live', { until })}</p>
    </article>
  );
}
