/**
 * The event form and the event pages, as pure functions (P52, P56 · `EVT-3`,
 * `EVT-7`, `EVT-9`, `CS-1`..`CS-3`).
 *
 * No React, no fetch, no environment — so every rule the screens depend on is
 * unit-tested directly and the same module serves a Server Action, a Server
 * Component, a `"use client"` component and a React Native screen.
 *
 * Lived in `apps/web/src/lib/event-form.ts` until P56, when `apps/mobile` grew
 * the same form. The web module now re-exports this one and keeps only its own
 * route helpers, so P52's pages and tests are unchanged.
 *
 * ## Nothing here decides a share
 *
 * CLAUDE.md: "a client never computes a share it could then be trusted about".
 * What is here decides what to *show*: which cost inputs a scheme has, what the
 * CUSTOM table would be refused for before the round trip, and which checklist
 * line stops a send. The API applies every one of those rules again.
 */

import {
  isCostShareEventType,
  schemeHidesCostInputs,
  schemeTakesPercentages,
  type CostShareView,
} from './cost-share.js';
import type { CostShareScheme } from './event.js';
import type { EventParticipant, EventView } from './event-wire.js';
import { eventZone, isoToZonedLocal, utcStamp } from './zoned-time.js';

/* ------------------------------------------------------------ cost inputs */

/** Which cost controls a scheme shows (`CS-1`, `CS-2`, `CS-3`). */
export interface SchemeInputs {
  /** The estimate and its lines. */
  readonly estimate: boolean;
  /** The organizer's editable total. */
  readonly override: boolean;
  /** The apportionment table. */
  readonly table: boolean;
  /** Per-row percentages the organizer types. */
  readonly percentages: boolean;
}

/**
 * CS-2: the RPS Challenge "hides other cost inputs" — the estimate, the
 * override and the table all go, because the loser pays whatever it comes to.
 * Every other scheme shows the estimate, lets the organizer correct it, and
 * shows the table; only CUSTOM lets them type the percentages.
 */
export function schemeInputs(scheme: CostShareScheme | null): SchemeInputs {
  if (scheme === null) return { estimate: true, override: false, table: false, percentages: false };
  if (schemeHidesCostInputs(scheme)) {
    return { estimate: false, override: false, table: false, percentages: false };
  }
  return {
    estimate: true,
    override: true,
    table: true,
    percentages: schemeTakesPercentages(scheme),
  };
}

/**
 * A money amount typed in major units ("45.50") as integer minor units, for a
 * currency with `digits` fraction digits. Never through a float: the string is
 * split and the parts are integers. `undefined` for anything else.
 */
export function parseMajorToMinor(value: string, digits = 2): number | undefined {
  const match = /^(\d{1,12})(?:[.,](\d+))?$/u.exec(value.trim());
  if (match === null) return undefined;
  const fraction = match[2] ?? '';
  if (fraction.length > digits) return undefined;
  const scale = 10 ** digits;
  return Number(match[1]) * scale + Number(fraction.padEnd(digits, '0') || '0');
}

/** Minor units as the "45.50" an input shows. */
export function minorToMajorString(minor: number, digits = 2): string {
  if (digits === 0) return String(minor);
  const scale = 10 ** digits;
  const whole = Math.floor(minor / scale);
  return `${whole}.${String(minor % scale).padStart(digits, '0')}`;
}

/** Fraction digits of a currency, from the runtime's own ISO 4217 table. */
export function currencyDigits(currency: string): number {
  try {
    return (
      new Intl.NumberFormat('en', { style: 'currency', currency }).resolvedOptions()
        .maximumFractionDigits ?? 2
    );
  } catch {
    return 2;
  }
}

/* --------------------------------------------------------------- the send */

export const READINESS_ITEMS = [
  'title',
  'startsAt',
  'duration',
  'timezone',
  'participants',
  'dateInvitee',
  'scheme',
  'costShare',
  'themes',
  /**
   * TASK-241d: the venue charges for its courts and they are not paid yet —
   * publish refuses (`facility_payment_due`). The page appends it from the
   * court payment it reads; `sendReadiness` has no payment to look at.
   */
  'venuePayment',
] as const;
export type ReadinessItem = (typeof READINESS_ITEMS)[number];

/**
 * What still stops "Send invitations", as checklist lines.
 *
 * Mirrors what the API refuses — publish needs a title, start, duration and
 * zone; send needs somebody to invite, a Date Event exactly one invitee
 * (`DATE_EVENT_PARTY_SIZE`), a chosen scheme and terms whose re-validation
 * (`CostShareView.errors`) is empty. The API is still the one that decides.
 */
export function sendReadiness(
  event: Pick<EventView, 'type' | 'title' | 'startsAt' | 'durationMin' | 'timezone'> & {
    readonly themeProductIds?: readonly string[];
  },
  participants: readonly Pick<EventParticipant, 'id'>[],
  costShare: Pick<CostShareView, 'scheme' | 'errors'> | null,
  minThemeProducts = 0,
): ReadinessItem[] {
  const missing: ReadinessItem[] = [];
  if (event.title === null || event.title.trim().length === 0) missing.push('title');
  if (event.startsAt === null) missing.push('startsAt');
  if (event.durationMin === null || event.durationMin <= 0) missing.push('duration');
  if (event.timezone === null) missing.push('timezone');
  if (participants.length === 0) missing.push('participants');
  else if (event.type === 'date' && participants.length !== 1) missing.push('dateInvitee');
  if (isCostShareEventType(event.type)) {
    if (costShare?.scheme == null) missing.push('scheme');
    else if (costShare.errors.length > 0) missing.push('costShare');
    // TASK-240 (q1347): `event.min_theme_products`, which publish also refuses.
    if ((event.themeProductIds?.length ?? 0) < minThemeProducts) missing.push('themes');
  }
  return missing;
}

/* ------------------------------------------------------------- calendars */

/** `YYYY-MM`, or the month containing `now` when the value is not one. */
export function parseMonth(
  value: string | undefined,
  now: Date,
): { readonly year: number; readonly month: number } {
  const match = /^(\d{4})-(\d{2})$/u.exec(value ?? '');
  if (match !== null) {
    const month = Number(match[2]);
    if (month >= 1 && month <= 12) return { year: Number(match[1]), month };
  }
  return { year: now.getUTCFullYear(), month: now.getUTCMonth() + 1 };
}

export function monthKey(year: number, month: number): string {
  return `${year}-${String(month).padStart(2, '0')}`;
}

export function shiftMonth(
  year: number,
  month: number,
  delta: number,
): { readonly year: number; readonly month: number } {
  const index = year * 12 + (month - 1) + delta;
  return { year: Math.floor(index / 12), month: (index % 12) + 1 };
}

/**
 * The weeks of a month as rows of seven `YYYY-MM-DD` cells, Monday first,
 * `null` for the padding days of the neighbouring months.
 */
export function monthGrid(year: number, month: number): (string | null)[][] {
  const first = new Date(Date.UTC(year, month - 1, 1));
  const days = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const lead = (first.getUTCDay() + 6) % 7;
  const cells: (string | null)[] = Array.from({ length: lead }, () => null);
  for (let day = 1; day <= days; day += 1)
    cells.push(`${monthKey(year, month)}-${String(day).padStart(2, '0')}`);
  while (cells.length % 7 !== 0) cells.push(null);
  const weeks: (string | null)[][] = [];
  for (let index = 0; index < cells.length; index += 7) weeks.push(cells.slice(index, index + 7));
  return weeks;
}

/**
 * Events on each local day, by the event's own zone — a 23:30 start in
 * Los Angeles is on that day there, whatever UTC says. Events with no start are
 * left out: they are not on a calendar yet.
 */
export function eventsByDay<T extends Pick<EventView, 'id' | 'startsAt' | 'timezone'>>(
  events: readonly T[],
): Map<string, T[]> {
  const byDay = new Map<string, T[]>();
  const seen = new Set<string>();
  for (const event of events) {
    if (event.startsAt === null || seen.has(event.id)) continue;
    seen.add(event.id);
    const local = isoToZonedLocal(event.startsAt, eventZone(event.timezone));
    if (local === undefined) continue;
    const list = byDay.get(local.date) ?? [];
    list.push(event);
    byDay.set(local.date, list);
  }
  for (const list of byDay.values()) {
    list.sort((a, b) => Date.parse(a.startsAt ?? '') - Date.parse(b.startsAt ?? ''));
  }
  return byDay;
}

/**
 * "Add to Google Calendar" as Google's own event-template link (`EVT-9`).
 *
 * The link opens Google's form pre-filled and hands nothing to JEIGER; the
 * account-level sync P49 built (`/me/integrations`) is the calendar page's.
 * `undefined` for an event with no start.
 */
export function googleCalendarUrl(
  event: Pick<EventView, 'title' | 'startsAt' | 'durationMin' | 'address'>,
  eventUrl: string,
): string | undefined {
  if (event.startsAt === null) return undefined;
  const start = new Date(event.startsAt);
  const end = new Date(start.getTime() + (event.durationMin ?? 60) * 60_000);
  const params = new URLSearchParams({
    action: 'TEMPLATE',
    text: event.title ?? 'Event',
    dates: `${utcStamp(start)}/${utcStamp(end)}`,
    details: eventUrl,
  });
  if (event.address !== null) params.set('location', event.address);
  return `https://calendar.google.com/calendar/render?${params.toString()}`;
}
