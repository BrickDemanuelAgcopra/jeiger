/**
 * `/events/:eventId/broadcasts` — the organizer's broadcasts about an event
 * (`NOT-1`, `SOC-4`; P88d · TASK-088d over P88a's API; feature map §32).
 *
 * ## Here, beside the queue and the door
 *
 * An event need not belong to a group, so its organizer consoles live in this
 * app (PRD §12 q657, the P86c arrangement). Who may address an event is
 * `EVENT_RSVPS.roleOf` — an editor **or a host** — asked by the API on every
 * read here: `GET /broadcasts` answers 403 for anybody else, which this page
 * turns into `notFound()` without knowing what either role is. A Community
 * Manager reaches an official event's composer the same way, as its editor
 * (PRD §12 q700).
 *
 * ## What is drawn when the switch is off
 *
 * `organizer_broadcasts` ships off. With it off here the composer and the
 * downloads are replaced by a sentence, and the history stays — switching the
 * feature off stops new broadcasts, it does not hide the ones that went.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { getLocale, getTranslations } from 'next-intl/server';
import { Button } from '@jeiger/ui';
import { IdSchema } from '@jeiger/contracts';

import { glassPanel } from '@/components/events/panels';
import { glassNotice } from '@/lib/glass';
import { BroadcastComposer } from '@/components/broadcasts/broadcast-composer';
import { CampaignList } from '@/components/broadcasts/campaign-list';
import {
  BROADCAST_SENT_PARAM,
  broadcastExportHref,
  eventPickablePeople,
  ruleAudiencesOf,
} from '@/lib/broadcast-view';
import { eventHref } from '@/lib/event-form';
import { audienceCount, broadcastHistory, broadcastRules } from '@/lib/server/broadcasts';
import { csrfToken } from '@/lib/server/csrf';
import { attendanceList, eventView, waitlistLine } from '@/lib/server/events';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('broadcasts.event');
  return { title: t('title'), robots: { index: false, follow: false } };
}

export default async function EventBroadcastsPage({
  params,
  searchParams,
}: {
  readonly params: Promise<{ readonly eventId: string }>;
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const [{ eventId }, query, t, locale] = await Promise.all([
    params,
    searchParams,
    getTranslations('broadcasts.event'),
    getLocale(),
  ]);
  if (!IdSchema.safeParse(eventId).success) notFound();

  const [history, rules, event] = await Promise.all([
    broadcastHistory('event', eventId),
    broadcastRules(),
    eventView(eventId),
  ]);
  if (history === null) notFound();

  const open = rules?.open === true;
  // TASK-174 (q1281): Can't Go and Invited are a Meetup's guest list; other events have neither.
  const kinds = ruleAudiencesOf('event').filter(
    (kind) => event?.type === 'meetup' || (kind !== 'declined' && kind !== 'invited'),
  );
  const [counts, attendance, queue, csrf] = open
    ? await Promise.all([
        Promise.all(kinds.map(async (kind) => audienceCount('event', eventId, kind))),
        attendanceList(eventId),
        waitlistLine(eventId),
        csrfToken(),
      ])
    : [[], null, null, ''];

  const sentRaw = query[BROADCAST_SENT_PARAM];
  const sent =
    typeof sentRaw === 'string' && IdSchema.safeParse(sentRaw).success ? sentRaw : undefined;

  return (
    <article className="flex max-w-3xl flex-col gap-8" aria-labelledby="broadcasts-title">
      <header className="flex flex-col gap-1">
        <h1 id="broadcasts-title" className="type-h1">
          {t('title')}
        </h1>
        <p className="text-sm text-foreground-muted">{event?.title ?? t('untitledEvent')}</p>
      </header>

      {sent === undefined ? null : (
        <output className={glassNotice()} data-testid="broadcast-sent">
          {t('sent')}
        </output>
      )}

      <section className={glassPanel({ className: 'gap-4' })} aria-labelledby="compose-heading">
        <h2 id="compose-heading" className="type-h2">
          {t('compose')}
        </h2>
        {open && rules !== null ? (
          <BroadcastComposer
            csrf={csrf}
            eventId={eventId}
            rules={rules}
            audiences={kinds.map((kind, index) => ({ kind, count: counts[index] ?? null }))}
            people={eventPickablePeople(attendance?.rows ?? [], queue?.entries ?? [])}
          />
        ) : (
          <p className="text-sm text-foreground-muted" data-testid="broadcasts-off">
            {t('off')}
          </p>
        )}
      </section>

      <section className={glassPanel({ className: 'gap-4' })} aria-labelledby="history-heading">
        <h2 id="history-heading" className="type-h2">
          {t('history')}
        </h2>
        <CampaignList items={history.items} locale={locale} highlight={sent} />
      </section>

      {open ? (
        <section className={glassPanel({ className: 'gap-3' })} aria-labelledby="export-heading">
          <h2 id="export-heading" className="type-h2">
            {t('export')}
          </h2>
          <p className="text-sm text-foreground-muted">{t('exportHint')}</p>
          <ul className="flex flex-wrap gap-2">
            {kinds.map((kind) => (
              <li key={kind}>
                <Button asChild variant="secondary" size="sm">
                  {/* A plain anchor: a download is a GET the browser saves, not a navigation. */}
                  <a
                    href={broadcastExportHref('event', eventId, kind)}
                    download
                    data-testid={`broadcast-export-${kind}`}
                  >
                    {t(`exportAudience.${kind}`)}
                  </a>
                </Button>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      <div>
        <Button asChild variant="ghost">
          <Link href={eventHref(eventId)}>{t('toEvent')}</Link>
        </Button>
      </div>
    </article>
  );
}
