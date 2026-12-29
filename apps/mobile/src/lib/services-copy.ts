/**
 * What the phone's Request-a-Quote and appointment screens say (TASK-094f ·
 * `SVC-1`).
 *
 * The phone has no message catalogue, so these are the web's English
 * (`apps/web/messages/en.json` → `services`). Every status is **worded**, never
 * printed as its enum (q459's rule), and each table is total over its contracts
 * list — `satisfies Record<…>` makes a new status a compile error here rather
 * than a raw `won` on somebody's screen.
 *
 * What a screen may *do* is not decided here: which controls a project offers,
 * whether Hire may be drawn, how a typed answer becomes an answer and how the
 * slots group by day are `@jeiger/contracts`' (`services-surfaces.ts`), shared
 * with the web.
 */

import { formatMoney } from '@jeiger/ui-native';
import {
  SERVICES_REJECT_REASONS,
  type AppointmentSlotRefusal,
  type AppointmentStatus,
  type ServiceBudget,
  type ServiceDeliveryRefusal,
  type ServiceLeadStatus,
  type ServiceMatch,
  type ServiceProjectStatus,
  type ServiceProjectTiming,
  type ServiceQuote,
  type ServiceQuoteBadge,
} from '@jeiger/contracts';

export const PROJECT_STATUS_LABEL = {
  draft: 'Draft',
  open: 'Taking quotes',
  hired: 'Hired',
  closed: 'Closed',
  cancelled: 'Withdrawn',
  expired: 'Expired',
} as const satisfies Record<ServiceProjectStatus, string>;

export const LEAD_STATUS_LABEL = {
  new: 'Not opened yet',
  viewed: 'Seen',
  quoted: 'Quoted',
  declined: 'Declined',
  won: 'Hired',
  lost: 'Not chosen',
  cancelled: 'Withdrawn',
} as const satisfies Record<ServiceLeadStatus, string>;

export const APPOINTMENT_STATUS_LABEL = {
  requested: 'Waiting for the business',
  confirmed: 'Confirmed',
  declined: 'Declined',
  cancelled: 'Cancelled',
  completed: 'Completed',
} as const satisfies Record<AppointmentStatus, string>;

export const TIMING_LABEL = {
  flexible: 'I’m flexible',
  asap: 'As soon as possible',
  on_date: 'On a date',
} as const satisfies Record<ServiceProjectTiming, string>;

export const QUOTE_BADGE_LABEL = {
  lowest_price: 'Lowest price',
  earliest_start: 'Earliest start',
  fastest_response: 'Fastest reply',
} as const satisfies Record<ServiceQuoteBadge, string>;

/** Why one business did not get the request — read after its name. */
export const DELIVERY_REFUSAL_LABEL = {
  not_accepting: 'not taking requests right now',
  not_eligible: 'cannot take requests for this kind of job',
  not_found: 'not available',
  own_business: 'that is your own business',
  already_sent: 'already has this request',
  over_limit: 'a request reaches only so many businesses',
} as const satisfies Record<ServiceDeliveryRefusal, string>;

/** Why a time could not be booked (`slot_refused`'s `details.slot`). */
export const SLOT_REFUSAL_LABEL = {
  too_soon: 'It is too soon to book.',
  too_far: 'It is too far ahead.',
  not_in_window: 'It is outside the business’s hours.',
  misaligned: 'It is not one of the times offered.',
  taken: 'Somebody else has just asked for it. Here are the times still free.',
} as const satisfies Record<AppointmentSlotRefusal, string>;

type SurfaceRefusal = (typeof SERVICES_REJECT_REASONS)[number] | 'service_unavailable';

/**
 * A sentence for every reason the services module refuses with, plus the
 * envelope's `service_unavailable` — a 503 carries nothing else (PRD §12 q680).
 * A code outside the list keeps the API's own sentence.
 */
const REFUSAL_SENTENCE = {
  not_found: 'That could not be found.',
  disabled: 'Request a quote is not available here yet.',
  invalid: 'Some details need attention.',
  invalid_answers: 'Some answers need attention — see the questions marked below.',
  category_not_eligible: 'Requests are not taken for this kind of job.',
  photo_not_owned: 'Those photos do not belong to this request.',
  invalid_transition: 'That is no longer possible for this request. Pull to refresh.',
  too_many_projects: 'You have too many requests in progress. Close or withdraw one first.',
  too_many_sends: 'You have sent as many requests as you can today. Send more tomorrow.',
  nothing_to_send: 'Choose a business, or let businesses nearby find it.',
  quote_expired: 'That quote has expired. Ask the business for a new one before hiring.',
  not_nearby: 'That request is not nearby.',
  nearby_full: 'That request has reached as many businesses as it can.',
  already_holding: 'That is already held.',
  not_accepting: 'This business is not taking requests right now.',
  not_eligible: 'This business cannot take this request.',
  appointments_off: 'This business does not take appointments here.',
  slot_refused: 'That time cannot be booked.',
  no_timezone: 'This business has not set its time zone, so its times cannot be shown.',
  unconfigured: 'This is not set up yet.',
  service_unavailable: 'This is unavailable right now. Nothing was sent — try again later.',
} as const satisfies Record<SurfaceRefusal, string>;

/** The phone's sentence for a refusal code, or the API's own words for one it has none for. */
export function serviceRefusalSentence(code: string, apiMessage: string): string {
  return Object.prototype.hasOwnProperty.call(REFUSAL_SENTENCE, code)
    ? REFUSAL_SENTENCE[code as SurfaceRefusal]
    : apiMessage;
}

/* ------------------------------------------------------------------- money */

/** A quote's price as a sentence: fixed, a range, a rate, or "priced on site". */
export function quotePriceSentence(quote: ServiceQuote): string {
  const money = (minor: number | null): string =>
    minor === null || quote.currency === null ? '' : formatMoney(minor, quote.currency);
  switch (quote.priceType) {
    case 'fixed':
      return money(quote.amountMinor);
    case 'range':
      return `${money(quote.amountMinor)} – ${money(quote.maxAmountMinor)}`;
    case 'hourly':
      return `${money(quote.amountMinor)} an hour`;
    case 'on_site':
      return 'Priced on site';
  }
}

/** A project's budget in words, or "Not given". */
export function budgetSentence(budget: ServiceBudget | null): string {
  if (budget === null) return 'Not given';
  const money = (minor: number): string => formatMoney(minor, budget.currency);
  if (budget.minMinor !== null && budget.maxMinor !== null) {
    return `${money(budget.minMinor)} – ${money(budget.maxMinor)}`;
  }
  if (budget.minMinor !== null) return `From ${money(budget.minMinor)}`;
  return `Up to ${money(budget.maxMinor ?? 0)}`;
}

/* ------------------------------------------------------------------- dates */

/**
 * A `YYYY-MM-DD` as "Mon 2 Nov 2026" — noon UTC formatted **in UTC**, so no
 * zone can move a date that is already a date (the restaurant screens' rule).
 */
export function calendarDateLabel(date: string): string {
  return new Intl.DateTimeFormat(undefined, {
    timeZone: 'UTC',
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  }).format(new Date(`${date}T12:00:00Z`));
}

/** An instant as a date in the phone's zone — a quote's "valid until", an update's day. */
export function instantDateLabel(iso: string): string {
  return new Intl.DateTimeFormat(undefined, {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  }).format(new Date(iso));
}

/**
 * An appointment slot's time as the **business's** wall clock — its ten
 * o'clock, wherever the phone is. One `format()` call; nothing is parsed back
 * out of it, which is the part Hermes cannot be trusted with.
 */
export function slotTimeLabel(iso: string, timezone: string): string {
  return new Intl.DateTimeFormat(undefined, {
    timeZone: timezone,
    hour: '2-digit',
    minute: '2-digit',
  }).format(new Date(iso));
}

/**
 * An appointment's day and time. In the business's zone when the screen knows
 * it (the Book screen has the options' `timezone`); otherwise the phone's own,
 * because an `Appointment` carries no zone — the web's page has the same gap
 * (PRD §12 q848's shape, for appointments).
 */
export function appointmentWhenLabel(iso: string, timezone?: string | null): string {
  return new Intl.DateTimeFormat(undefined, {
    ...(timezone === undefined || timezone === null ? {} : { timeZone: timezone }),
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  }).format(new Date(iso));
}

/**
 * TASK-321b · what a suggested business's line says under its name: how far
 * it is and how it answers, the two things a person choosing between
 * strangers can use. A business that paid to be suggested first says so,
 * always (TASK-322) — the web's `send.matchNew`, `matchMeasured` and
 * `matchSponsored`.
 */
export function serviceMatchDetail(
  match: Pick<ServiceMatch, 'distanceKm' | 'responseRate' | 'sponsored'>,
): string {
  const km = String(match.distanceKm);
  const detail =
    match.responseRate === null
      ? `${km} km away · new to requests here`
      : `${km} km away · answers ${String(Math.round(match.responseRate * 100))}% of requests`;
  return match.sponsored ? `Sponsored · ${detail}` : detail;
}
