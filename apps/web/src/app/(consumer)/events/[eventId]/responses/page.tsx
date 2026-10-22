/**
 * `/events/:eventId/responses` — the organizer response console (P53 · `CS-6`;
 * PDD §8.2; feature map §12 "Organizer notified of each response; Approve /
 * Reject counter-proposal").
 *
 * > "Organizer notified per response; can approve/reject counter-proposals;
 * > renegotiation loop bounded by `event.counter_proposal_max_rounds` and
 * > auto-expiry" — PRD CS-6
 *
 * One read, `GET /events/:id/responses` — the organizer's only; anybody else,
 * participants included, gets the API's 404 and this page's `notFound()`
 * (q257). The event view is read beside it for the title and the zone the
 * proposed times are shown in.
 *
 * - **Counts by status** head the page, then **one card per participant**:
 *   status, share, when they answered, whether their link is still unused, and
 *   the round counter against `maxRounds` — the number the loop is bounded by.
 * - **A pending round is a counter-proposal card** with what was proposed
 *   (share, time in the event's zone, venue), its own countdown — an undecided
 *   round lapses (q251) — and Approve / Reject. Decided and lapsed rounds are
 *   listed under it as history.
 * - **The invitations' own countdown** is `inviteExpiresAt`, which every step
 *   that asks somebody to act moves out (q252).
 * - **Re-send** (q312) only where the API would take it: somebody still
 *   `Invited` on an event taking answers.
 *
 * Nothing here decides a round limit or an expiry: `pendingRoundId`,
 * `roundsUsed` and `maxRounds` are the API's, and a decision the window has
 * closed on is refused there (410) whatever the countdown shows.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { getLocale, getTranslations } from 'next-intl/server';
import { Badge, Button } from '@jeiger/ui';
import {
  EVENT_PARTICIPANT_STATUSES,
  EVENT_STATE_LABELS,
  isOrganizerEvent,
  type ProposalRoundView,
} from '@jeiger/contracts';

import { glassPanel } from '@/components/events/panels';
import { glassNotice } from '@/lib/glass';
import { Countdown } from '@/components/invitations/countdown';
import { DecisionForm, ResendForm } from '@/components/invitations/console-forms';
import { eventHref, formatEventWhen, isTimeZone } from '@/lib/event-form';
import { canResend } from '@/lib/invitation-form';
import { csrfToken } from '@/lib/server/csrf';
import { eventView } from '@/lib/server/events';
import { eventResponses } from '@/lib/server/invitations';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('invitations.console');
  return { title: t('heading'), robots: { index: false, follow: false } };
}

const DECIDED = ['approved', 'rejected_new_round', 'rejected_final'] as const;
type Decided = (typeof DECIDED)[number];
const isDecided = (value: unknown): value is Decided =>
  typeof value === 'string' && (DECIDED as readonly string[]).includes(value);

export default async function ResponsesPage({
  params,
  searchParams,
}: {
  readonly params: Promise<{ eventId: string }>;
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const [{ eventId }, query] = await Promise.all([params, searchParams]);
  const [responses, event] = await Promise.all([eventResponses(eventId), eventView(eventId)]);
  if (responses === null || event === null || !isOrganizerEvent(event)) notFound();

  const [t, tEvents, locale, csrf] = await Promise.all([
    getTranslations('invitations.console'),
    getTranslations('events'),
    getLocale(),
    csrfToken(),
  ]);
  const now = new Date().getTime();
  const zone = event.timezone !== null && isTimeZone(event.timezone) ? event.timezone : 'UTC';
  const decided = query['decided'];
  const maxRounds = Math.max(1, responses.maxRounds ?? 1);

  const proposedWhen = (round: ProposalRoundView): string | undefined =>
    round.proposedStartsAt === null
      ? undefined
      : formatEventWhen(
          { startsAt: round.proposedStartsAt, durationMin: event.durationMin, timezone: zone },
          locale,
        );

  return (
    <article className="flex max-w-3xl flex-col gap-8" aria-labelledby="responses-title">
      <header className="flex flex-col gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <Badge size="sm">{tEvents(`new.type.${responses.eventType}`)}</Badge>
          <Badge state={responses.state} data-testid="event-state">
            {EVENT_STATE_LABELS[responses.state]}
          </Badge>
        </div>
        <h1 id="responses-title" className="type-h1">
          {t('heading')}
        </h1>
        <p className="text-sm text-foreground-muted">{event.title ?? tEvents('page.untitled')}</p>
        {responses.inviteExpiresAt === null ? null : (
          <p className="text-sm">
            {t('invitesExpire')}{' '}
            <Countdown
              expiresAt={responses.inviteExpiresAt}
              now={now}
              locale={locale}
              testId="invites-countdown"
            />
          </p>
        )}
        <p className="text-sm" data-testid="max-rounds">
          {t('maxRounds', { max: maxRounds })}
        </p>
      </header>

      {isDecided(decided) ? (
        <output className={glassNotice()} data-testid="decision-outcome">
          {t(`decided.${decided}`)}
        </output>
      ) : null}

      <section aria-labelledby="counts-heading" className={glassPanel({ className: 'gap-2' })}>
        <h2 id="counts-heading" className="type-h3">
          {t('countsHeading')}
        </h2>
        <dl className="grid grid-cols-2 gap-2 sm:grid-cols-4" data-testid="response-counts">
          {EVENT_PARTICIPANT_STATUSES.map((status) => (
            <div key={status} className="rounded-md border border-border p-3">
              <dt className="text-xs text-foreground-muted">
                {tEvents(`costShare.status.${status}`)}
              </dt>
              <dd className="type-h3 tabular-nums">{responses.counts[status]}</dd>
            </div>
          ))}
        </dl>
      </section>

      <section
        aria-labelledby="participants-heading"
        className={glassPanel({ className: 'gap-3' })}
      >
        <h2 id="participants-heading" className="type-h3">
          {tEvents('page.participants')}
        </h2>
        {responses.participants.length === 0 ? (
          <p className="text-sm text-foreground-muted">{t('empty')}</p>
        ) : (
          <ul className="flex flex-col gap-4">
            {responses.participants.map((participant) => {
              const pending = participant.rounds.find(
                (round) => round.id === participant.pendingRoundId,
              );
              const history = participant.rounds.filter((round) => round.status !== 'pending');
              return (
                <li
                  key={participant.participantId}
                  className="flex flex-col gap-3 rounded-lg border border-border p-4"
                  aria-labelledby={`participant-${participant.participantId}`}
                  data-testid="response-row"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h3
                      id={`participant-${participant.participantId}`}
                      className="text-base font-semibold"
                    >
                      {participant.name}
                    </h3>
                    <Badge size="sm" data-testid="participant-status">
                      {tEvents(`costShare.status.${participant.status}`)}
                    </Badge>
                  </div>
                  <dl className="grid gap-x-4 gap-y-1 text-sm sm:grid-cols-2">
                    <div className="flex gap-2">
                      <dt className="text-foreground-muted">{t('share')}</dt>
                      <dd>
                        {participant.sharePct === null
                          ? t('shareNone')
                          : `${participant.sharePct}%`}
                      </dd>
                    </div>
                    <div className="flex gap-2">
                      <dt className="text-foreground-muted">{t('rounds')}</dt>
                      <dd data-testid="rounds-used">
                        {t('roundCounter', { used: participant.roundsUsed, max: maxRounds })}
                      </dd>
                    </div>
                    <div className="flex gap-2">
                      <dt className="text-foreground-muted">{t('responded')}</dt>
                      <dd>
                        {participant.respondedAt === null
                          ? t('notYet')
                          : new Intl.DateTimeFormat(locale, {
                              dateStyle: 'medium',
                              timeStyle: 'short',
                              timeZone: zone,
                            }).format(new Date(participant.respondedAt))}
                      </dd>
                    </div>
                    <div className="flex gap-2">
                      <dt className="text-foreground-muted">{t('link')}</dt>
                      <dd>{participant.linkOpen ? t('linkOpen') : t('linkClosed')}</dd>
                    </div>
                  </dl>

                  {pending === undefined ? null : (
                    <div
                      className="flex flex-col gap-3 rounded-md border border-uv p-3"
                      data-testid="counter-card"
                    >
                      <p className="text-sm font-semibold">
                        {t('pendingHeading', { round: pending.roundNo, max: maxRounds })}
                      </p>
                      <ul className="flex flex-col gap-1 text-sm">
                        {pending.proposedPct === null ? null : (
                          <li>{t('proposedPct', { pct: pending.proposedPct })}</li>
                        )}
                        {proposedWhen(pending) === undefined ? null : (
                          <li>{t('proposedTime', { when: proposedWhen(pending) ?? '' })}</li>
                        )}
                        {pending.proposedVenue === null ? null : (
                          <li>{t('proposedVenue', { name: pending.proposedVenue.name })}</li>
                        )}
                      </ul>
                      <p className="text-xs">
                        {t('decideWithin')}{' '}
                        <Countdown expiresAt={pending.expiresAt} now={now} locale={locale} />
                      </p>
                      <DecisionForm
                        csrf={csrf}
                        eventId={responses.eventId}
                        eventType={responses.eventType}
                        roundId={pending.id}
                        participantName={participant.name}
                        idempotencyKey={crypto.randomUUID()}
                      />
                    </div>
                  )}

                  {history.length === 0 ? null : (
                    <details className="text-sm">
                      <summary className="cursor-pointer">
                        {t('history', { n: history.length })}
                      </summary>
                      <ol className="mt-2 flex flex-col gap-1" data-testid="round-history">
                        {history.map((round) => (
                          <li key={round.id}>
                            {t('historyRow', {
                              round: round.roundNo,
                              status: t(`roundStatus.${round.status}`),
                            })}
                            {round.proposedPct === null
                              ? ''
                              : ` · ${t('proposedPct', { pct: round.proposedPct })}`}
                            {proposedWhen(round) === undefined
                              ? ''
                              : ` · ${t('proposedTime', { when: proposedWhen(round) ?? '' })}`}
                            {round.proposedVenue === null
                              ? ''
                              : ` · ${t('proposedVenue', { name: round.proposedVenue.name })}`}
                          </li>
                        ))}
                      </ol>
                    </details>
                  )}

                  {canResend(
                    participant.status,
                    responses.state,
                    responses.inviteExpiresAt,
                    now,
                  ) ? (
                    <ResendForm
                      csrf={csrf}
                      eventId={responses.eventId}
                      eventType={responses.eventType}
                      participantId={participant.participantId}
                      participantName={participant.name}
                      idempotencyKey={crypto.randomUUID()}
                    />
                  ) : null}
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <Button asChild variant="secondary" className="self-start">
        <Link href={eventHref(responses.eventId)}>{t('toEvent')}</Link>
      </Button>
    </article>
  );
}
