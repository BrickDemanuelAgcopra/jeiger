'use client';

/**
 * The availability calendar on the Game form — TASK-281 (`EVT-25`; PRD §12
 * q1493, owner 2026-12-12: "shown the calendar that shows whether those dates
 * are booked or open").
 *
 * After OpenCourt.ph and The Halo Hub (read 2026-12-12): six weeks of days,
 * each marked open, limited, fully booked, closed or unavailable for the
 * chosen length; a chosen day opens a grid of the venue's courts (lanes,
 * tables) by start time. TASK-284 (q1498):
 *
 * - each free cell shows that court's price for the slot when the offer is
 *   priced, and a court the venue keeps for itself says why (blocked,
 *   coaching, open play, tournament) — never who booked one;
 * - starts after midnight sit under the evening's date, below a "Next day"
 *   row, as the venue's own hours run;
 * - several courts at one start make one pick (the form's court count
 *   follows, and the next step holds exactly those);
 * - the month moves six weeks at a time, as far as the venue's booking
 *   window.
 *
 * TASK-285: each court's described sports, indoor and VIP sit under its name.
 * Any failure (the flag off, the type not offered, no zone) draws nothing,
 * and the form keeps its date and time boxes.
 */

import { useEffect, useMemo, useState } from 'react';
import { useTranslations } from 'next-intl';
import { formatMoney } from '@jeiger/ui';
import {
  addCalendarDays,
  VenueCalendarAvailabilitySchema,
  type CalendarDate,
  type VenueCalendarAvailability,
  type VenueCalendarDay,
  type VenueCalendarDayState,
  type VenueCalendarSlot,
} from '@jeiger/contracts';

/** Six weeks: a month view and its edges, under `venue.calendar_max_days`. */
const WEEKS = 6;
const PAGE_DAYS = WEEKS * 7;

export interface VenueCalendarPick {
  /** In the form's zone, as its date and time boxes take them. */
  readonly date: string;
  readonly time: string;
  /** The courts chosen at that start, in the order they were tapped. */
  readonly unitIds: readonly string[];
}

export interface VenueAvailabilityCalendarProps {
  readonly businessId: string;
  readonly venueTypeKey: string;
  readonly durationMin: number;
  /** The zone the form's date and time are read in. */
  readonly formTimezone: string;
  readonly locale: string;
  readonly selected: VenueCalendarPick | null;
  /** `null`: the last court of the pick was tapped off. */
  readonly onPick: (pick: VenueCalendarPick | null) => void;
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

/** Whole days from `from` to `to` (both local dates). */
function daysBetween(from: string, to: string): number {
  return Math.round((dateOf(to).getTime() - dateOf(from).getTime()) / 86_400_000);
}

/**
 * The next pick after tapping `unitId` at `at`: a court of the same start is
 * added or taken off; a court at another start begins a new pick.
 */
export function nextVenuePick(
  selected: VenueCalendarPick | null,
  at: { readonly date: string; readonly time: string },
  unitId: string,
): VenueCalendarPick | null {
  if (selected === null || selected.date !== at.date || selected.time !== at.time) {
    return { ...at, unitIds: [unitId] };
  }
  const unitIds = selected.unitIds.includes(unitId)
    ? selected.unitIds.filter((id) => id !== unitId)
    : [...selected.unitIds, unitId];
  return unitIds.length === 0 ? null : { ...at, unitIds };
}

/** The rows of a day's grid: its slots, with a divider before the first one on a later date. */
export function venueDayRows(
  day: CalendarDate,
  slots: readonly VenueCalendarSlot[],
  venueTimezone: string,
): ({ kind: 'slot'; slot: VenueCalendarSlot } | { kind: 'nextDay'; date: string })[] {
  const rows: ({ kind: 'slot'; slot: VenueCalendarSlot } | { kind: 'nextDay'; date: string })[] =
    [];
  let current: string = day;
  for (const slot of slots) {
    const local = partsIn(venueTimezone, slot.start).date;
    if (local !== current) {
      rows.push({ kind: 'nextDay', date: local });
      current = local;
    }
    rows.push({ kind: 'slot', slot });
  }
  return rows;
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
  const today = useMemo(() => todayIn(formTimezone), [formTimezone]);
  const [from, setFrom] = useState<string>(today);

  useEffect(() => {
    let live = true;
    const load = async (): Promise<void> => {
      let answer: VenueCalendarAvailability | null = null;
      try {
        answer = await read(businessId, {
          venueTypeKey,
          from,
          days: String(PAGE_DAYS),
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
  const shortDate = new Intl.DateTimeFormat(locale, {
    weekday: 'short',
    month: 'short',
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
  // TASK-284: the month stops where the venue's booking window does.
  const windowDays = month.maxAdvanceDays ?? null;
  const nextFrom = addCalendarDays(from as CalendarDate, PAGE_DAYS);
  const canLater = windowDays === null || daysBetween(today, nextFrom) <= windowDays;
  const canEarlier = from > today;
  const money = (minor: number): string =>
    detail?.currency === undefined ? '' : formatMoney(minor, detail.currency, locale);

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
      <div className="flex items-center justify-between gap-2">
        <button
          type="button"
          className="type-caption underline disabled:no-underline disabled:opacity-50"
          disabled={!canEarlier}
          onClick={() => {
            const back = addCalendarDays(from as CalendarDate, -PAGE_DAYS);
            setFrom(back < today ? today : back);
          }}
        >
          {t('earlier')}
        </button>
        <button
          type="button"
          className="type-caption underline disabled:no-underline disabled:opacity-50"
          disabled={!canLater}
          onClick={() => setFrom(nextFrom)}
          data-testid="venue-calendar-later"
        >
          {t('later')}
        </button>
      </div>
      {canLater ? null : (
        <p className="type-caption text-foreground-muted" data-testid="venue-calendar-window">
          {t('window', { days: windowDays ?? 0 })}
        </p>
      )}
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
          <p className="type-caption text-foreground-muted">{t('several')}</p>
          <div className="overflow-x-auto">
            <table className="w-full border-separate border-spacing-1 text-sm">
              <thead>
                <tr>
                  <th scope="col" className="type-caption text-left text-foreground-muted">
                    {t('start')}
                  </th>
                  {detail.units.map((unit) => (
                    <th key={unit.id} scope="col" className="type-caption text-foreground-muted">
                      <span className="block">{unit.label}</span>
                      {unit.details === undefined ? null : (
                        <span
                          className="block font-normal"
                          data-testid="venue-calendar-unit-details"
                        >
                          {[
                            ...unit.details.sports,
                            unit.details.indoor === null
                              ? null
                              : t(unit.details.indoor ? 'indoor' : 'outdoor'),
                            unit.details.tier === 'vip' ? t('vip') : null,
                            unit.details.surface,
                          ]
                            .filter((part): part is string => part !== null && part !== '')
                            .join(' · ')}
                        </span>
                      )}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {venueDayRows(slotDay.date, slotDay.slots ?? [], detail.timezone).map((row) => {
                  if (row.kind === 'nextDay') {
                    return (
                      <tr key={`next-${row.date}`} data-testid="venue-calendar-next-day">
                        <th
                          scope="rowgroup"
                          colSpan={detail.units.length + 1}
                          className="type-caption text-center font-medium text-foreground-muted"
                        >
                          {t('nextDay', { date: shortDate.format(dateOf(row.date)) })}
                        </th>
                      </tr>
                    );
                  }
                  const { slot } = row;
                  const label = timeLabel.format(new Date(slot.start));
                  const at = partsIn(formTimezone, slot.start);
                  return (
                    <tr key={slot.start}>
                      <th scope="row" className="text-left font-normal whitespace-nowrap">
                        {label}
                      </th>
                      {detail.units.map((unit) => {
                        const free =
                          slot.state !== 'unavailable' && slot.freeUnitIds.includes(unit.id);
                        const block = slot.blocks?.find((one) => one.unitId === unit.id);
                        const price = slot.unitPrices?.[unit.id];
                        const isSelected =
                          selected !== null &&
                          selected.unitIds.includes(unit.id) &&
                          selected.date === at.date &&
                          selected.time === at.time;
                        const text = free
                          ? price === undefined
                            ? t('free')
                            : money(price)
                          : block === undefined
                            ? t('taken')
                            : t(`block.${block.kind}`);
                        return (
                          <td key={unit.id}>
                            <button
                              type="button"
                              disabled={!free}
                              onClick={() => onPick(nextVenuePick(selected, at, unit.id))}
                              aria-pressed={isSelected}
                              aria-label={
                                free
                                  ? t('cellFree', {
                                      unit: unit.label,
                                      time: label,
                                      price: price === undefined ? '' : money(price),
                                    })
                                  : t('cellTaken', { unit: unit.label, time: label, why: text })
                              }
                              data-free={free}
                              data-block={block?.kind}
                              className={`min-h-11 w-full rounded-md border px-2 ${
                                free
                                  ? 'border-success bg-success-soft cursor-pointer'
                                  : 'border-transparent bg-surface-sunken text-foreground-muted cursor-not-allowed'
                              } ${isSelected ? 'ring-2 ring-accent' : ''}`}
                            >
                              {text}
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
