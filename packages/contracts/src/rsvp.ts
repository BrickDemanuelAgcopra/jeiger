/**
 * RSVPs — `RSVP-1` (P48 · TASK-048; feature map §14 rows 1 and 3; PDD §4 `rsvp`,
 * §5.1 `rsvps`; ADR-056).
 *
 * > "RSVP Yes/Maybe/cancel, plus-ones, capacity, opening date, deadline, RSVP
 * > questions, registration forms"
 *
 * The PDD names the table and nothing about its rules, so every rule below that
 * no document states is a PRD §12 question (q258–q267) with the working default
 * ADR-056 records.
 *
 * **`RSVP_STATUSES` has not grown, and that is P86a's decision** (ADR-103, PRD
 * §12 q636). `RSVP-2`'s waitlist is its own table (`event-waitlist.ts`) because
 * somebody in a queue has not RSVPed, and `RSVP-3`'s attendance is its own
 * column (`event-attendance.ts`) because "said yes" and "turned up" are
 * different facts written by different people. `RSVP-4`'s paid tickets are
 * P86b's. A status nothing can reach is still a filter every client has to
 * render.
 */

import { z } from 'zod';

import { ATTENDANCE_ERROR_CODES } from './event-attendance.js';
import { EVENT_WAITLIST_ERROR_CODES } from './event-waitlist.js';
import { TICKET_ERROR_CODES } from './tickets.js';
import { CREATABLE_EVENT_TYPES, type EventType } from './event.js';
import { IdSchema, IsoDateTimeSchema } from './primitives.js';

/* ------------------------------------------------------------------ statuses */

/**
 * - `going` — "Yes". The only status that takes a place (q259).
 * - `maybe` — "Maybe". On the list, not counted against capacity.
 * - `not_going` — the attendee cancelled. The row stays so a later "Yes" is a
 *   change of mind rather than a new person, and so first-timer insights do not
 *   count somebody twice.
 * - `removed` — the organizer took them off. Terminal for the attendee: they
 *   cannot put themselves back, only an organizer can (q262).
 */
export const RSVP_STATUSES = ['going', 'maybe', 'not_going', 'removed'] as const;
export const RsvpStatusSchema = z.enum(RSVP_STATUSES);
export type RsvpStatus = z.infer<typeof RsvpStatusSchema>;

/** The statuses whose headcount (`1 + guests`) is counted against capacity. */
export const COUNTED_RSVP_STATUSES: readonly RsvpStatus[] = ['going'];

/** The statuses that put somebody on the attendee list at all. */
export const LISTED_RSVP_STATUSES: readonly RsvpStatus[] = ['going', 'maybe'];

/**
 * Who may move an RSVP from where. `attendee` is the person themselves;
 * `organizer` is an editor of the event.
 */
export const RSVP_STATUS_TRANSITIONS: Readonly<
  Record<RsvpStatus, Readonly<Record<'attendee' | 'organizer', readonly RsvpStatus[]>>>
> = {
  going: { attendee: ['maybe', 'not_going'], organizer: ['removed'] },
  maybe: { attendee: ['going', 'not_going'], organizer: ['going', 'removed'] },
  not_going: { attendee: ['going', 'maybe'], organizer: ['going', 'removed'] },
  removed: { attendee: [], organizer: ['going'] },
};

export function canTransitionRsvp(
  from: RsvpStatus,
  to: RsvpStatus,
  actor: 'attendee' | 'organizer',
): boolean {
  return RSVP_STATUS_TRANSITIONS[from][actor].includes(to);
}

/** What an attendee answers with. `not_going` is `DELETE`, not a response. */
export const RSVP_RESPONSES = ['going', 'maybe'] as const;
export const RsvpResponseSchema = z.enum(RSVP_RESPONSES);
export type RsvpResponse = z.infer<typeof RsvpResponseSchema>;

/* -------------------------------------------------------------- event kinds */

/**
 * The kinds that take RSVPs (q258).
 *
 * A **Date Event** is two people, and a **Meetup Event** is an invited list with
 * a negotiated cost share (PDD §8): both are attended through
 * `event_participants`, and an RSVP beside that list would be a second answer to
 * "are you coming" that the cost share never sees.
 *
 * P87b: derived from `CREATABLE_EVENT_TYPES` rather than `EVENT_TYPES`, so
 * `template` is not among them. It never could be an `events` row; until P87b
 * said so in a CHECK, this function answered `true` for it.
 */
export const RSVP_EVENT_TYPES: readonly EventType[] = CREATABLE_EVENT_TYPES.filter(
  (type) => type !== 'date' && type !== 'meetup',
);

export function eventTypeTakesRsvps(type: EventType): boolean {
  return RSVP_EVENT_TYPES.includes(type);
}

/* ---------------------------------------------------------------- questions */

export const RSVP_QUESTION_TYPES = ['short_text', 'long_text', 'single_select', 'yes_no'] as const;
export const RsvpQuestionTypeSchema = z.enum(RSVP_QUESTION_TYPES);
export type RsvpQuestionType = z.infer<typeof RsvpQuestionTypeSchema>;

/**
 * One question. Its length ceilings are `rsvp.question_max_length` and
 * `rsvp.max_questions`, checked by the API against the resolved config; the
 * bounds here only stop an absurd body before it reaches a service.
 */
export const RsvpQuestionSchema = z
  .object({
    id: z
      .string()
      .regex(/^[a-z0-9_]{1,40}$/u, 'A question id is 1–40 lowercase letters, digits or _.'),
    type: RsvpQuestionTypeSchema,
    label: z.string().trim().min(1).max(2_000),
    required: z.boolean().default(false),
    /** `single_select` only, and required there. */
    options: z.array(z.string().trim().min(1).max(200)).max(50).optional(),
  })
  .strict()
  .refine(
    (value) =>
      value.type === 'single_select'
        ? (value.options?.length ?? 0) >= 2
        : value.options === undefined,
    {
      message: 'A single-select question needs at least two options; other types take none.',
      path: ['options'],
    },
  );
export type RsvpQuestion = z.infer<typeof RsvpQuestionSchema>;

/**
 * Whether a set of questions is a *registration form* rather than the basic
 * "RSVP question" (q263).
 *
 * Feature map §14 lists "RSVP question" and "registration form" side by side and
 * §29 sells "registration forms" as an organizer entitlement. The line drawn:
 * **one optional free-text question** is the RSVP question everybody gets; more
 * than one, a typed field, or a required answer is a form, and needs
 * `registration.forms`. P100's builder replaces this with the full field set.
 */
export function isRegistrationForm(questions: readonly RsvpQuestion[]): boolean {
  if (questions.length === 0) return false;
  if (questions.length > 1) return true;
  const [only] = questions;
  return only !== undefined && (only.type !== 'short_text' || only.required);
}

/* ----------------------------------------------------------------- settings */

/**
 * What an organizer sets to open RSVPs (feature map §14 "Set limits").
 *
 * `capacity` is people, guests included; `null` is "no limit of this event's
 * own", which the API allows only under an unmetered `attendees.max`.
 * `opensAt` defaults to now and `closesAt` to the event's start, both on the
 * server.
 */
export const RsvpSettingsWriteSchema = z
  .object({
    capacity: z.int().min(1).nullable(),
    opensAt: IsoDateTimeSchema.optional(),
    closesAt: IsoDateTimeSchema.optional(),
    maxGuests: z.int().min(0),
    questions: z.array(RsvpQuestionSchema).max(100).default([]),
    /**
     * `RSVP-2` (P86a): whether people may queue once the event is full. The
     * organizer's half of the switch — the platform's is the `event_waitlist`
     * flag, and both must be on. Off on an event that has never had one, so
     * opening RSVPs does not silently open a queue as well.
     */
    waitlistEnabled: z.boolean().default(false),
  })
  .strict()
  .refine(
    (value) =>
      value.opensAt === undefined ||
      value.closesAt === undefined ||
      Date.parse(value.closesAt) > Date.parse(value.opensAt),
    { message: 'RSVPs must close after they open.', path: ['closesAt'] },
  )
  .refine(
    (value) =>
      new Set(value.questions.map((question) => question.id)).size === value.questions.length,
    { message: 'Two questions share an id.', path: ['questions'] },
  );
export type RsvpSettingsWrite = z.infer<typeof RsvpSettingsWriteSchema>;

export const RsvpSettingsViewSchema = z
  .object({
    eventId: IdSchema,
    capacity: z.int().nullable(),
    opensAt: IsoDateTimeSchema,
    closesAt: IsoDateTimeSchema,
    maxGuests: z.int(),
    questions: z.array(RsvpQuestionSchema),
    /**
     * People counted against capacity now: every Yes and its guests, **plus the
     * places held by live waitlist offers** (P86a). A held place is spent as far
     * as anybody else is concerned — that is what stops two people claiming one
     * seat — so leaving it out of this figure would make the page promise a
     * place the next Yes is refused.
     */
    headcount: z.int(),
    /** `capacity - headcount`, or `null` with no capacity. */
    placesLeft: z.int().nullable(),
    /** `RSVP-2`: whether this event takes waitlist entries when it is full. */
    waitlistEnabled: z.boolean(),
    /** People queueing, offers included. `0` when there is no waitlist. */
    waitlistCount: z.int(),
  })
  .strict();
export type RsvpSettingsView = z.infer<typeof RsvpSettingsViewSchema>;

/* ------------------------------------------------------------------ answers */

export const RsvpAnswerSchema = z
  .object({
    questionId: z.string().min(1).max(40),
    value: z.string().max(20_000),
  })
  .strict();
export type RsvpAnswer = z.infer<typeof RsvpAnswerSchema>;

/** An attendee's own RSVP. */
export const RsvpWriteSchema = z
  .object({
    response: RsvpResponseSchema,
    guests: z.int().min(0).default(0),
    answers: z.array(RsvpAnswerSchema).max(100).default([]),
  })
  .strict();
export type RsvpWrite = z.infer<typeof RsvpWriteSchema>;

export const RsvpViewSchema = z
  .object({
    id: IdSchema,
    eventId: IdSchema,
    status: RsvpStatusSchema,
    guests: z.int(),
    answers: z.array(RsvpAnswerSchema),
    respondedAt: IsoDateTimeSchema,
  })
  .strict();
export type RsvpView = z.infer<typeof RsvpViewSchema>;

/* ------------------------------------------------------------ attendee list */

/**
 * How much of the list a viewer sees (feature map §14 row 3: "full for premium,
 * limited for free").
 *
 * - `organizer` — an editor or host: everyone, statuses, guests and answers.
 * - `full` — `attendee_list.full`: every listed attendee's name and guests.
 * - `limited` — counts and the first `rsvp.limited_attendee_preview` names.
 */
export const ATTENDEE_LIST_DETAILS = ['organizer', 'full', 'limited'] as const;
export const AttendeeListDetailSchema = z.enum(ATTENDEE_LIST_DETAILS);
export type AttendeeListDetail = z.infer<typeof AttendeeListDetailSchema>;

export const AttendeeViewSchema = z
  .object({
    userId: IdSchema,
    /** Absent when the account has no display name. */
    displayName: z.string().nullable(),
    status: RsvpStatusSchema,
    guests: z.int(),
    /** Present only at `organizer` detail. */
    answers: z.array(RsvpAnswerSchema).optional(),
  })
  .strict();
export type AttendeeView = z.infer<typeof AttendeeViewSchema>;

export const AttendeeListViewSchema = z
  .object({
    eventId: IdSchema,
    detail: AttendeeListDetailSchema,
    goingCount: z.int(),
    maybeCount: z.int(),
    /** Going attendees plus their guests. */
    headcount: z.int(),
    capacity: z.int().nullable(),
    attendees: z.array(AttendeeViewSchema),
    /** Set at `limited` detail: where to buy the rest. */
    upgradePath: z.string().optional(),
  })
  .strict();
export type AttendeeListView = z.infer<typeof AttendeeListViewSchema>;

/* ----------------------------------------------------------------- insights */

/** Age bands for the aggregate. Wide on purpose: a band is a disclosure. */
export const ATTENDEE_AGE_BANDS = ['18-24', '25-34', '35-44', '45-54', '55+'] as const;
export type AttendeeAgeBand = (typeof ATTENDEE_AGE_BANDS)[number];

export function ageBandOf(ageYears: number): AttendeeAgeBand | undefined {
  if (ageYears < 18) return undefined;
  if (ageYears <= 24) return '18-24';
  if (ageYears <= 34) return '25-34';
  if (ageYears <= 44) return '35-44';
  if (ageYears <= 54) return '45-54';
  return '55+';
}

const CountRowSchema = z.object({ key: z.string(), count: z.int() }).strict();

/**
 * One distribution under the aggregation rule: every row holds at least
 * `rsvp.insights_min_cohort` people, the people in smaller rows are summed into
 * `suppressed`, and the whole distribution is `null` when fewer than that many
 * attendees answered at all.
 */
export const AttendeeDistributionSchema = z
  .object({ rows: z.array(CountRowSchema), suppressed: z.int() })
  .strict()
  .nullable();
export type AttendeeDistribution = z.infer<typeof AttendeeDistributionSchema>;

export const AttendeeInsightsViewSchema = z
  .object({
    eventId: IdSchema,
    goingCount: z.int(),
    /** Going attendees with no earlier "Yes" in this group (or anywhere, standalone). */
    firstTimers: z.int().nullable(),
    /** Attendees sharing at least one interest with the viewer. */
    sharedInterestCount: z.int().nullable(),
    /** Interests the viewer holds that at least k attendees also hold. */
    sharedInterests: AttendeeDistributionSchema,
    ageBands: AttendeeDistributionSchema,
    genders: AttendeeDistributionSchema,
    minCohort: z.int(),
  })
  .strict();
export type AttendeeInsightsView = z.infer<typeof AttendeeInsightsViewSchema>;

/**
 * Apply the aggregation rule to raw counts. Pure, so the API and a test agree
 * on exactly what "under k is suppressed" means.
 */
export function aggregateCounts(
  counts: ReadonlyMap<string, number>,
  minCohort: number,
): AttendeeDistribution {
  const answered = [...counts.values()].reduce((total, count) => total + count, 0);
  if (answered < minCohort) return null;
  let suppressed = 0;
  const rows: { key: string; count: number }[] = [];
  for (const [key, count] of counts) {
    if (count >= minCohort) rows.push({ key, count });
    else suppressed += count;
  }
  rows.sort((a, b) => b.count - a.count || a.key.localeCompare(b.key));
  return { rows, suppressed };
}

/**
 * The refusal codes `modules/rsvp` answers with, for clients to switch on.
 *
 * One union rather than four, because one `translateRsvpError` maps them all
 * to a status: an exhaustive switch over a single list is what stops a new code
 * shipping with no status of its own (P86a; P86b's ticket codes joined it).
 */
export const RSVP_ERROR_CODES = [
  'not_found',
  'invalid',
  'capability',
  'rsvp_not_open',
  'rsvp_not_yet_open',
  'rsvp_closed',
  'event_not_rsvpable',
  'capacity_reached',
  'capacity_below_headcount',
  'too_many_guests',
  'answer_required',
  'illegal_transition',
  ...EVENT_WAITLIST_ERROR_CODES,
  ...ATTENDANCE_ERROR_CODES,
  ...TICKET_ERROR_CODES,
] as const;
export type RsvpErrorCode = (typeof RSVP_ERROR_CODES)[number];
