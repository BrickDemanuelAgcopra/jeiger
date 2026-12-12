'use client';

/**
 * The availability calendar on the Game form — TASK-281 (`EVT-25`; PRD §12
 * q1493, owner 2026-12-12: "shown the calendar that shows whether those dates
 * are booked or open").
 *
 * After OpenCourt.ph: six weeks of days, each marked open, limited, fully
 * booked, closed or unavailable for the chosen length; a chosen day opens a
 * grid of the venue's courts (lanes, tables) by start time, each free or
 * taken; a free cell sets the form's date and time. It says free or taken
 * only — never who holds a court. Any failure (the flag off, the type not
 * offered, no zone) draws nothing, and the form keeps its date and time boxes.
 */

import { useEffect, useMemo, useState } from 'react';
import { useTranslations } from 'next-intl';
import {
  VenueCalendarAvailabilitySchema,
  type VenueCalendarAvailability,
  type VenueCalendarDay,
  type VenueCalendarDayState,
} from '@jeiger/contracts';

/** Six weeks: a month view and its edges, under `venue.calendar_max_days`. */
const WEEKS = 6;

export interface VenueCalendarPick {
  /** In the form's zone, as its date and time boxes take them. */
  readonly date: string;
  readonly time: string;
  readonly unitId: string;
}

export interface VenueAvailabilityCalendarProps {
  readonly businessId: string;
  readonly venueTypeKey: string;
  readonly durationMin: number;
  /** The zone the form's date and time are read in. */
  readonly formTimezone: string;
  readonly locale: string;
  readonly selected: VenueCalendarPick | null;
  readonly onPick: (pick: VenueCalendarPick) => void;
}

const DAY_TONE: Record<VenueCalendarDayState, string> = {
  open: 'bg-success-soft text-foreground border-success',
  limited: 'bg-warning-soft text-foreground border-warning',
  full: 'bg-danger-soft text-foreground-muted border-danger',
  closed: 'bg-surface-sunken text-foreground-muted border-transparent',
  unavailable: 'bg-surface-sunken text-foreground-muted border-transparent',
};

function todayIn(timezone: string): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
}

function partsIn(timezone: string, iso: string): { date: string; time: string } {
  const instant = new Date(iso);
  const date = new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(instant);
  const time = new Intl.DateTimeFormat('en-GB', {
    timeZone: timezone,
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).format(instant);
  return { date, time };
}

/** A local date at noon UTC, so its weekday and day number never cross a zone. */
function dateOf(date: string): Date {
  return new Date(`${date}T12:00:00Z`);
}

async function read(
  businessId: string,
  query: Record<string, string>,
): Promise<VenueCalendarAvailability | null> {
  const params = new URLSearchParams(query);
  const response = await fetch(
    `/api/venues/${encodeURIComponent(businessId)}/availability?${params.toString()}`,
    { cache: 'no-store' },
  );
  if (!response.ok) return null;
  const parsed = VenueCalendarAvailabilitySchema.safeParse(await response.json());
  return parsed.success ? parsed.data : null;
}

export function VenueAvailabilityCalendar(
  props: VenueAvailabilityCalendarProps,
): React.JSX.Element | null {
  const { businessId, venueTypeKey, durationMin, formTimezone, locale, selected, onPick } = props;
  const t = useTranslations('events.occasion.calendar');
  const [month, setMonth] = useState<VenueCalendarAvailability | null>(null);
  const [failed, setFailed] = useState(false);
  const [day, setDay] = useState<string | null>(null);
  const [detail, setDetail] = useState<VenueCalendarAvailability | null>(null);

  const from = useMemo(() => todayIn(formTimezone), [formTimezone]);

  useEffect(() => {
    let live = true;
    const load = async (): Promise<void> => {
      let answer: VenueCalendarAvailability | null = null;
      try {
        answer = await read(businessId, {
          venueTypeKey,
          from,
          days: String(WEEKS * 7),
          durationMin: String(durationMin),
        });
      } catch {
        answer = null;
      }
      if (!live) return;
      setMonth(answer);
      setFailed(answer === null);
    };
    void load();
    return () => {
      live = false;
    };
  }, [businessId, venueTypeKey, from, durationMin]);

  useEffect(() => {
    if (day === null) return;
    let live = true;
    const load = async (): Promise<void> => {
      let answer: VenueCalendarAvailability | null = null;
      try {
        answer = await read(businessId, {
          venueTypeKey,
          from: day,
          days: '1',
          durationMin: String(durationMin),
        });
      } catch {
        answer = null;
      }
      if (live) setDetail(answer);
    };
    void load();
    return () => {
      live = false;
    };
  }, [businessId, venueTypeKey, day, durationMin]);

  if (failed || month === null) return null;
  if (!month.hoursStated) {
    return (
      <p className="type-caption text-foreground-muted" data-testid="venue-calendar-no-hours">
        {t('noHours')}
      </p>
    );
  }

  const weekday = new Intl.DateTimeFormat(locale, { weekday: 'short', timeZone: 'UTC' });
  const dayLabel = new Intl.DateTimeFormat(locale, {
    weekday: 'long',
    month: 'long',
    day: 'numeric',
    timeZone: 'UTC',
  });
  const lead = month.days[0] === undefined ? 0 : dateOf(month.days[0].date).getUTCDay();
  const headers = Array.from({ length: 7 }, (_, index) =>
    weekday.format(new Date(Date.UTC(2026, 0, 4 + index, 12))),
  );
  // The day's read answers for the day asked; an older answer reads as loading.
  const slotDay: VenueCalendarDay | undefined =
    detail?.days[0]?.date === day && detail?.durationMin === durationMin
      ? detail.days[0]
      : undefined;
  const timeLabel = new Intl.DateTimeFormat(locale, {
    timeZone: month.timezone,
    hour: 'numeric',
    minute: '2-digit',
  });

  return (
    <div className="flex flex-col gap-3" data-testid="venue-calendar">
      <div className="flex flex-col gap-1">
        <p className="text-sm font-medium">{t('heading', { noun: month.unitNoun })}</p>
        <ul className="flex flex-wrap gap-3 type-caption text-foreground-muted">
          {(['open', 'limited', 'full', 'closed'] as const).map((state) => (
            <li key={state} className="flex items-center gap-1">
              <span
                aria-hidden="true"
                className={`inline-block size-3 rounded-sm border ${DAY_TONE[state]}`}
              />
              {t(`state.${state}`)}
            </li>
          ))}
        </ul>
      </div>
      <fieldset className="grid min-w-0 grid-cols-7 gap-1 text-center">
        <legend className="sr-only">{t('month')}</legend>
        {headers.map((header) => (
          <span key={header} className="type-caption text-foreground-muted" aria-hidden="true">
            {header}
          </span>
        ))}
        {Array.from({ length: lead }, (_, index) => (
          <span key={`pad-${String(index)}`} aria-hidden="true" />
        ))}
        {month.days.map((entry) => {
          const disabled = entry.state === 'closed' || entry.state === 'unavailable';
          const chosen = entry.date === day;
          return (
            <button
              key={entry.date}
              type="button"
              disabled={disabled}
              onClick={() => setDay(entry.date)}
              aria-pressed={chosen}
              aria-label={t('dayLabel', {
                day: dayLabel.format(dateOf(entry.date)),
                state: t(`state.${entry.state}`),
                free: entry.freeStarts,
              })}
              data-state={entry.state}
              data-date={entry.date}
              className={`flex min-h-11 flex-col items-center justify-center rounded-md border text-sm ${
                DAY_TONE[entry.state]
              } ${chosen ? 'ring-2 ring-accent' : ''} ${disabled ? 'cursor-not-allowed opacity-60' : 'cursor-pointer'}`}
            >
              {dateOf(entry.date).getUTCDate()}
            </button>
          );
        })}
      </fieldset>

      {day === null ? (
        <p className="type-caption text-foreground-muted">{t('pickDay')}</p>
      ) : slotDay === undefined || detail === null ? (
        <output className="block type-caption text-foreground-muted">{t('loading')}</output>
      ) : (slotDay.slots ?? []).length === 0 ? (
        <p className="type-caption text-foreground-muted">{t('noStarts')}</p>
      ) : (
        <div className="flex flex-col gap-2" data-testid="venue-calendar-day">
          <p className="text-sm font-medium">
            {dayLabel.format(dateOf(slotDay.date))}
            <span className="type-caption text-foreground-muted">
              {' '}
              · {t('zone', { zone: detail.timezone })}
            </span>
          </p>
          <div className="overflow-x-auto">
            <table className="w-full border-separate border-spacing-1 text-sm">
              <thead>
                <tr>
                  <th scope="col" className="type-caption text-left text-foreground-muted">
                    {t('start')}
                  </th>
                  {detail.units.map((unit) => (
                    <th key={unit.id} scope="col" className="type-caption text-foreground-muted">
                      {unit.label}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {(slotDay.slots ?? []).map((slot) => {
                  const label = timeLabel.format(new Date(slot.start));
                  return (
                    <tr key={slot.start}>
                      <th scope="row" className="text-left font-normal whitespace-nowrap">
                        {label}
                      </th>
                      {detail.units.map((unit) => {
                        const free =
                          slot.state !== 'unavailable' && slot.freeUnitIds.includes(unit.id);
                        const pick = { ...partsIn(formTimezone, slot.start), unitId: unit.id };
                        const isSelected =
                          selected !== null &&
                          selected.unitId === unit.id &&
                          selected.date === pick.date &&
                          selected.time === pick.time;
                        return (
                          <td key={unit.id}>
                            <button
                              type="button"
                              disabled={!free}
                              onClick={() => onPick(pick)}
                              aria-pressed={isSelected}
                              aria-label={t(free ? 'cellFree' : 'cellTaken', {
                                unit: unit.label,
                                time: label,
                              })}
                              data-free={free}
                              className={`min-h-11 w-full rounded-md border px-2 ${
                                free
                                  ? 'border-success bg-success-soft cursor-pointer'
                                  : 'border-transparent bg-surface-sunken text-foreground-muted cursor-not-allowed'
                              } ${isSelected ? 'ring-2 ring-accent' : ''}`}
                            >
                              {free ? t('free') : t('taken')}
                            </button>
                          </td>
                        );
                      })}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
