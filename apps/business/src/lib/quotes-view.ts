/**
 * What the Quotes console draws, decided from the contracts tables the
 * services module asks (P93b · `SVC-1`; feature map §21).
 *
 * Pure and free of `server-only`, so a unit test can hold every rule here to
 * the catalogue it restates.
 *
 * ## A control is drawn only where the service would accept it
 *
 * `leadActionsFor` is `canTransitionServiceLead` read for the three moves a
 * business has, plus the one extra condition `LeadService.quote` adds on top of
 * the table: the **project** must still be `open` — a lead can be `viewed`
 * while its project was hired elsewhere a minute ago, and the service refuses
 * the quote under the project lock. `appointmentDecisionsFor` is
 * `canTransitionAppointment` through `APPOINTMENT_DECISION_STATUS`. A
 * hand-written list of statuses would agree today and drift on the next
 * transition somebody adds (P81b).
 *
 * ## `raq` is not asked here, and that is deliberate
 *
 * Quoting, marking won, claiming a Nearby Job and switching leads on carry
 * `@Requires('raq')`, and the API asks it with the **listing's categories** on
 * the request (`@WithBusinessCategoryContext`, so a category closed to Request
 * a Quote refuses at step 3). `GET /me/can` has no business to put there, so
 * asking it would answer a different question — the P81b rule: a control whose
 * `can()` step needs context the API adds on the write alone is drawn, and the
 * write answers, worded by the pipeline's step. Declining, pausing and
 * answering an appointment are never gated at all: a business whose plan lapsed
 * must still be able to say no and stop.
 */

import {
  APPOINTMENT_DECISIONS,
  APPOINTMENT_DECISION_STATUS,
  DENY_REASONS,
  SERVICES_REJECT_REASONS,
  SERVICE_LEAD_STATUSES,
  APPOINTMENT_STATUSES,
  canTransitionAppointment,
  canTransitionServiceLead,
  type AppointmentDecision,
  type AppointmentStatus,
  type ServiceAnswerValue,
  type ServiceLead,
  type ServiceLeadStatus,
  type ServiceQuestion,
} from '@jeiger/contracts';

/* ------------------------------------------------------------------ leads */

export type LeadAction = 'quote' | 'decline' | 'won';

export const LEAD_ACTIONS: readonly LeadAction[] = ['quote', 'decline', 'won'];

/** The status each move takes a lead to — the transition table's column. */
export const LEAD_ACTION_TARGET: Readonly<Record<LeadAction, ServiceLeadStatus>> = {
  quote: 'quoted',
  decline: 'declined',
  won: 'won',
};

export interface LeadFacts {
  readonly status: ServiceLead['status'];
  readonly project: { readonly status: ServiceLead['project']['status'] };
}

/** The moves a business may make on a lead now, in display order. */
export function leadActionsFor(lead: LeadFacts): readonly LeadAction[] {
  return LEAD_ACTIONS.filter((action) => {
    if (!canTransitionServiceLead(lead.status, LEAD_ACTION_TARGET[action])) return false;
    // `LeadService.quote`'s own rule, under the project lock.
    return action !== 'quote' || lead.project.status === 'open';
  });
}

/** A `?status=` filter, or `undefined` for every status. */
export function leadStatusOf(value: unknown): ServiceLeadStatus | undefined {
  return typeof value === 'string' && (SERVICE_LEAD_STATUSES as readonly string[]).includes(value)
    ? (value as ServiceLeadStatus)
    : undefined;
}

/** An appointments `?status=` filter, or `undefined` for every status. */
export function appointmentStatusOf(value: unknown): AppointmentStatus | undefined {
  return typeof value === 'string' && (APPOINTMENT_STATUSES as readonly string[]).includes(value)
    ? (value as AppointmentStatus)
    : undefined;
}

/** How many rows one page of a list shows — the API's default is 20, its ceiling 100. */
export const QUOTES_PAGE_SIZE = 25;

/** A `?offset=` value: a non-negative multiple of the page size, else the first page. */
export function pageOffsetOf(value: unknown): number {
  if (typeof value !== 'string' || !/^\d{1,6}$/u.test(value)) return 0;
  const offset = Number(value);
  return offset % QUOTES_PAGE_SIZE === 0 ? offset : 0;
}

/**
 * An answer in words: an option's **label**, never its key; yes or no; a list
 * joined. Read against the question as it was asked (`project.questions`).
 */
export function answerText(
  question: ServiceQuestion,
  value: ServiceAnswerValue | undefined,
  words: { readonly yes: string; readonly no: string; readonly none: string },
): string {
  if (value === undefined) return words.none;
  const label = (key: string): string =>
    question.options?.find((option) => option.key === key)?.label ?? key;
  if (typeof value === 'boolean') return value ? words.yes : words.no;
  if (Array.isArray(value)) return value.map(label).join(', ');
  if (typeof value === 'string' && question.options !== null) return label(value);
  return String(value);
}

/* ----------------------------------------------------------- appointments */

/** The decisions a business may make on an appointment now, in display order. */
export function appointmentDecisionsFor(status: AppointmentStatus): readonly AppointmentDecision[] {
  return APPOINTMENT_DECISIONS.filter((decision) =>
    canTransitionAppointment(status, APPOINTMENT_DECISION_STATUS[decision]),
  );
}

/* ---------------------------------------------------------------- metrics */

export interface DurationParts {
  readonly days: number;
  readonly hours: number;
  readonly minutes: number;
}

/**
 * A median response time as whole days, hours and minutes, so the page words
 * only the units that are not zero ("2 hours", never "0 days 2 hours 0
 * minutes" — the P88d rule). Zero minutes is `{0, 0, 0}` and is worded "under
 * a minute" by the caller.
 */
export function durationParts(totalMinutes: number): DurationParts {
  const whole = Math.max(0, Math.round(totalMinutes));
  return {
    days: Math.floor(whole / (24 * 60)),
    hours: Math.floor((whole % (24 * 60)) / 60),
    minutes: whole % 60,
  };
}

/** A rate as a whole percentage, or `null` when unmeasured (drawn as a dash, never 0 %). */
export function percentOf(rate: number | null): number | null {
  return rate === null ? null : Math.round(rate * 100);
}

/* ---------------------------------------------------------------- refusals */

/**
 * Every code this console has a sentence for: the services module's own
 * reasons, `can()`'s steps (a `@Requires('raq')` refusal), and the envelope's
 * `service_unavailable` — a 503 carries nothing else (PRD §12 q680), which is
 * why `no_timezone` is checked before the call rather than read from it.
 */
export const QUOTE_SURFACE_REFUSALS: readonly string[] = [
  ...SERVICES_REJECT_REASONS,
  ...DENY_REASONS,
  'service_unavailable',
];

/** The `messages/` key a refusal is worded by, or `undefined` to keep the API's own sentence. */
export function quoteRefusalKey(code: string | undefined): string | undefined {
  if (code === undefined || !QUOTE_SURFACE_REFUSALS.includes(code)) return undefined;
  return `quotes.refusals.${code}`;
}

/* ---------------------------------------------------------------- outcomes */

/** The closed list a redirect's `?done=` may carry, so a URL cannot put words on the page. */
export const QUOTES_OUTCOMES = [
  'settings',
  'paused',
  'quoted',
  'declined',
  'won',
  'claimed',
  'confirm',
  'decline',
  'cancel',
  'complete',
] as const;
export type QuotesOutcome = (typeof QUOTES_OUTCOMES)[number];

export function quotesOutcomeOf(value: unknown): QuotesOutcome | undefined {
  return typeof value === 'string' && (QUOTES_OUTCOMES as readonly string[]).includes(value)
    ? (value as QuotesOutcome)
    : undefined;
}

/** The outcome each lead move announces on the page it lands on. */
export const LEAD_ACTION_OUTCOME: Readonly<Record<LeadAction, QuotesOutcome>> = {
  quote: 'quoted',
  decline: 'declined',
  won: 'won',
};
