/**
 * One tournament's request, as the course reads it (TASK-247c, `TRN-6`,
 * `RST-7`; PRD §12 q1412, q1416, q1417): what the organizer named it, the
 * window in the venue's own zone, how many players, how the round starts, and
 * — for a bowling round — each lane with the venue's unit it is.
 *
 * Drawn by the console and by the request's inbox thread; the decisions sit
 * beside it (`TournamentHoldActions`), or a sentence naming the permission
 * where the viewer lacks it.
 */

import { getFormatter, getTranslations } from 'next-intl/server';
import { Badge } from '@jeiger/ui';
import type { VenueBookingStatus, VenueTournamentHold } from '@jeiger/contracts';

/** Which badge tone each status reads as (the bookings card's table). */
const TONES: Readonly<Record<VenueBookingStatus, 'neutral' | 'success' | 'danger' | 'warning'>> = {
  requested: 'warning',
  proposed_time: 'warning',
  accepted: 'success',
  declined: 'danger',
  cancelled: 'neutral',
  held: 'warning',
  expired: 'neutral',
};

export async function TournamentHoldCard({
  hold,
  timezone,
  headingLevel = 'h3',
}: {
  readonly hold: VenueTournamentHold;
  /** The venue's IANA zone; null when the listing has none recorded. */
  readonly timezone: string | null;
  readonly headingLevel?: 'h2' | 'h3';
}): Promise<React.JSX.Element> {
  const [t, tb, format] = await Promise.all([
    getTranslations('bookings.tournaments'),
    getTranslations('bookings'),
    getFormatter(),
  ]);
  const zone = timezone ?? 'UTC';
  const Heading = headingLevel;
  const when = (iso: string): string =>
    format.dateTime(new Date(iso), {
      weekday: 'short',
      day: 'numeric',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
      timeZone: zone,
    });

  return (
    <article className="space-y-4" data-testid="tournament-hold-card" data-status={hold.status}>
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 space-y-1">
          <Heading className="type-h4">{hold.label}</Heading>
          <p className="text-sm text-foreground-muted" data-testid="tournament-hold-window">
            {tb('slot', { start: when(hold.startsAt), end: when(hold.endsAt) })}
            {timezone === null ? null : <span className="ml-2 text-xs">({timezone})</span>}
          </p>
        </div>
        <Badge tone={TONES[hold.status]} data-testid="tournament-hold-status">
          {tb(`statuses.${hold.status}`)}
        </Badge>
      </header>

      <dl className="grid grid-cols-2 gap-x-6 gap-y-2 text-sm sm:grid-cols-3">
        <div>
          <dt className="type-label text-foreground-muted">{t('start')}</dt>
          <dd data-testid="tournament-hold-start">{t(`starts.${hold.start}`)}</dd>
        </div>
        <div>
          <dt className="type-label text-foreground-muted">{t('players')}</dt>
          <dd data-testid="tournament-hold-players">
            {t('playersCount', { count: hold.players })}
          </dd>
        </div>
        <div>
          <dt className="type-label text-foreground-muted">{t('held')}</dt>
          <dd data-testid="tournament-hold-held">{hold.held ? t('heldYes') : t('heldNo')}</dd>
        </div>
      </dl>

      {hold.lanes === undefined || hold.lanes.length === 0 ? null : (
        <div className="space-y-1">
          <p className="type-label text-foreground-muted">{t('lanes')}</p>
          <ul className="flex flex-wrap gap-2 text-sm" data-testid="tournament-hold-lanes">
            {hold.lanes.map((lane) => (
              <li key={lane.lane} className="rounded-md bg-surface-muted px-2 py-1">
                {t('lane', { lane: lane.lane, unit: lane.label })}
              </li>
            ))}
          </ul>
        </div>
      )}

      {hold.notes === null ? null : (
        <p className="text-sm text-foreground-muted" data-testid="tournament-hold-notes">
          {tb('lastNote', { note: hold.notes })}
        </p>
      )}
    </article>
  );
}
