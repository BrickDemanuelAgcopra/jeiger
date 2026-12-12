'use client';

/**
 * The desk screen's board — TASK-289 (PRD §12 q1498 (9)): today's courts by
 * start time from the current hour on, each free (with its price), booked or
 * kept by the venue (blocked, coaching, open play, tournament), and a QR code
 * to the venue's page. Re-reads the public calendar every minute, and keeps
 * the last good answer when a read fails, so a flaky connection does not
 * blank the TV.
 */

import { useEffect, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { formatMoney } from '@jeiger/ui';
import { VenueCalendarAvailabilitySchema, type VenueCalendarAvailability } from '@jeiger/contracts';

import { QrCode } from '@/components/events/attendee-code';
import { venueDayRows } from '@/components/events/venue-availability-calendar';

const REFRESH_MS = 60_000;

function todayIn(timezone: string): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
}

export function VenueDeskBoard(props: {
  readonly businessId: string;
  readonly venueTypeKey: string;
  readonly name: string;
  readonly bookUrl: string;
  readonly timezone: string;
}): React.JSX.Element {
  const { businessId, venueTypeKey, name, bookUrl, timezone } = props;
  const t = useTranslations('events.deskBoard');
  const tc = useTranslations('events.occasion.calendar');
  const locale = useLocale();
  const [board, setBoard] = useState<VenueCalendarAvailability | null>(null);
  const [failed, setFailed] = useState(false);
  const [clock, setClock] = useState(() => Date.now());

  useEffect(() => {
    let live = true;
    const load = async (): Promise<void> => {
      try {
        const params = new URLSearchParams({
          venueTypeKey,
          from: todayIn(timezone),
          days: '1',
          durationMin: '60',
        });
        const response = await fetch(
          `/api/venues/${encodeURIComponent(businessId)}/availability?${params.toString()}`,
          { cache: 'no-store' },
        );
        const parsed = response.ok
          ? VenueCalendarAvailabilitySchema.safeParse(await response.json())
          : null;
        if (!live) return;
        if (parsed?.success === true) {
          setBoard(parsed.data);
          setFailed(false);
        } else {
          setFailed(true);
        }
      } catch {
        if (live) setFailed(true);
      }
      if (live) setClock(Date.now());
    };
    void load();
    const timer = setInterval(() => void load(), REFRESH_MS);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, [businessId, venueTypeKey, timezone]);

  const day = board?.days[0];
  const timeLabel = new Intl.DateTimeFormat(locale, {
    timeZone: board?.timezone ?? timezone,
    hour: 'numeric',
    minute: '2-digit',
  });
  const shortDate = new Intl.DateTimeFormat(locale, {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    timeZone: 'UTC',
  });
  // From the start of the hour now running: what a walk-in can still play.
  const upcoming = (day?.slots ?? []).filter((slot) => Date.parse(slot.end) > clock);

  return (
    <section className="flex flex-col gap-6" data-testid="desk-board">
      <header className="flex flex-wrap items-start justify-between gap-6">
        <div className="flex flex-col gap-1">
          <h2 className="type-h1">{name}</h2>
          <p className="type-body text-foreground-muted">
            {t('subtitle', { noun: board?.unitNoun ?? '' })}
          </p>
          {failed ? (
            <output className="block type-caption text-warning">{t('stale')}</output>
          ) : null}
        </div>
        <figure className="flex w-40 flex-col items-center gap-2">
          <QrCode value={bookUrl} label={t('qrLabel')} className="w-40" />
          <figcaption className="type-caption text-center">{t('scan')}</figcaption>
        </figure>
      </header>

      {board === null || day === undefined ? (
        <p className="type-body" data-testid="desk-board-empty">
          {failed ? t('unavailable') : tc('loading')}
        </p>
      ) : upcoming.length === 0 ? (
        <p className="type-body" data-testid="desk-board-closed">
          {t('nothingLeft')}
        </p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full border-separate border-spacing-2 text-lg">
            <thead>
              <tr>
                <th scope="col" className="text-left">
                  {tc('start')}
                </th>
                {board.units.map((unit) => (
                  <th key={unit.id} scope="col">
                    {unit.label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {venueDayRows(day.date, upcoming, board.timezone).map((row) => {
                if (row.kind === 'nextDay') {
                  return (
                    <tr key={`next-${row.date}`}>
                      <th
                        scope="rowgroup"
                        colSpan={board.units.length + 1}
                        className="type-caption text-center text-foreground-muted"
                      >
                        {tc('nextDay', {
                          date: shortDate.format(new Date(`${row.date}T12:00:00Z`)),
                        })}
                      </th>
                    </tr>
                  );
                }
                const { slot } = row;
                const now = Date.parse(slot.start) <= clock;
                return (
                  <tr key={slot.start} className={now ? 'font-semibold' : ''}>
                    <th scope="row" className="text-left whitespace-nowrap">
                      {now ? t('now') : timeLabel.format(new Date(slot.start))}
                    </th>
                    {board.units.map((unit) => {
                      const free = slot.freeUnitIds.includes(unit.id);
                      const block = slot.blocks?.find((one) => one.unitId === unit.id);
                      const price = slot.unitPrices?.[unit.id];
                      return (
                        <td
                          key={unit.id}
                          className={`rounded-md px-3 py-2 text-center ${
                            free ? 'bg-success-soft' : 'bg-surface-sunken text-foreground-muted'
                          }`}
                          data-free={free}
                        >
                          {free
                            ? price === undefined || board.currency === undefined
                              ? tc('free')
                              : formatMoney(price, board.currency, locale)
                            : block === undefined
                              ? tc('taken')
                              : tc(`block.${block.kind}`)}
                        </td>
                      );
                    })}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
