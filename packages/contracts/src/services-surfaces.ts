/**
 * What a Request-a-Quote or appointment screen *offers*, and where its links
 * point (TASK-094c · `SVC-1`; shared with `apps/mobile` at TASK-094f).
 *
 * `services.ts` holds the engine — the questionnaire, the lifecycles, the
 * comparison, the slot layout. This holds the things a *screen* needs that a
 * second copy could decide differently (P56's test, P81b's arrangement for the
 * restaurant surfaces):
 *
 * 1. **Where a link goes.** `ServicesAnnouncer` already writes
 *    `/projects/:id` and `/appointments/:id` into every consumer email, so
 *    those two paths are a contract between the API's copy, `apps/web`'s routes
 *    and the phone's deep links. They are written once here, the announcer
 *    builds from them, and a test holds both ends.
 * 2. **Which controls exist.** "May I still hire this one?" is answered by
 *    `ProjectService.hire` under the project's row lock; a screen that worked it
 *    out separately would one day draw a Hire button that 409s. So the tables
 *    below are derived from the same transition tables the service asks, and
 *    the unit test sweeps every status against them.
 * 3. **How a typed answer becomes an answer.** A form hands over strings; the
 *    questionnaire's `number` and `yes_no` questions take a number and a
 *    boolean. {@link serviceAnswerFromInput} is that conversion, and it never
 *    *judges* an answer — a value it cannot convert is passed through as typed
 *    so the API's `validateServiceAnswers` says what is wrong with it, in the
 *    one sentence both surfaces show.
 * 4. **Reading a refusal.** The module's refusals carry their field errors in
 *    three shapes (`errors` for answers, `field` for one control, `issues` for
 *    a schema rejection); {@link serviceFieldErrorsOf} is the one reader, and
 *    {@link serviceDeliveryRefusalsOf} reads a send's per-business refusals.
 * 5. **What a request form sends** (TASK-094f). The web reads a `FormData`
 *    and the phone reads React state, but the body both send — which city pin
 *    becomes the coordinates, how a typed budget becomes minor units without
 *    a float, what an unconvertible amount turns into — is one function over
 *    plain values ({@link serviceProjectWriteOf}), and the API's field paths
 *    land on the same control names on both ({@link SERVICE_PROJECT_FIELD_FOR_PATH}).
 *
 * Nothing here decides what the API decides. A control this module offers is a
 * control the screen may *draw*, not one the platform has agreed to.
 */

import {
  SERVICE_DELIVERY_REFUSALS,
  SERVICE_PROJECT_TIMINGS,
  canTransitionAppointment,
  canTransitionServiceLead,
  canTransitionServiceProject,
  roundServiceCoordinates,
  type AppointmentStatus,
  type ServiceDeliveryRefusal,
  type ServiceProject,
  type ServiceAnswerValue,
  type ServiceLeadStatus,
  type ServiceProjectStatus,
  type ServiceQuestion,
} from './services.js';
import type { CalendarDate } from './business-hours.js';
import { isoToZonedLocal } from './zoned-time.js';
import type { FieldError } from './errors.js';
import { currencyDigits, parseMajorToMinor } from './event-form.js';

/*
 * ---------------------------------------------------------------------------
 * Paths
 * ---------------------------------------------------------------------------
 */

/** A consumer's own quote request — what `business.quote_received` links to. */
export function serviceProjectPath(projectId: string): string {
  return `/projects/${encodeURIComponent(projectId)}`;
}

/** A consumer's own appointment — what `business.appointment_update` links to. */
export function appointmentPath(appointmentId: string): string {
  return `/appointments/${encodeURIComponent(appointmentId)}`;
}

/** The template forms, for the test that holds the announcer to these paths. */
export const SERVICES_CONSUMER_PATH_TEMPLATES = {
  project: '/projects/{{projectId}}',
  appointment: '/appointments/{{appointmentId}}',
} as const;

/*
 * ---------------------------------------------------------------------------
 * Which controls a screen may draw
 * ---------------------------------------------------------------------------
 */

export const SERVICE_PROJECT_ACTIONS = ['edit', 'send', 'broadcast', 'close', 'cancel'] as const;
export type ServiceProjectAction = (typeof SERVICE_PROJECT_ACTIONS)[number];

/**
 * What the consumer may do to a project in this status.
 *
 * - **edit** is a draft only (`updateDraft`): once sent, a project changes by
 *   broadcast, because a business has already read it.
 * - **send** is a draft or an open project (`send`: an open one may be sent to
 *   more businesses).
 * - **broadcast** is open or hired (`broadcast`'s own check).
 * - **close** and **cancel** are whatever the lifecycle allows.
 */
export function serviceProjectActions(
  status: ServiceProjectStatus,
): readonly ServiceProjectAction[] {
  const actions: ServiceProjectAction[] = [];
  if (status === 'draft') actions.push('edit');
  if (status === 'draft' || status === 'open') actions.push('send');
  if (status === 'open' || status === 'hired') actions.push('broadcast');
  if (canTransitionServiceProject(status, 'closed')) actions.push('close');
  if (canTransitionServiceProject(status, 'cancelled')) actions.push('cancel');
  return actions;
}

/**
 * Whether Hire may be drawn on one lead: the project can become `hired`, the
 * lead can become `won`, and its quote — when there is one — has not lapsed.
 * A lead with no quote may still be hired (a price agreed in its thread),
 * which is what `ProjectService.hire` accepts.
 */
export function canHireServiceLead(input: {
  readonly projectStatus: ServiceProjectStatus;
  readonly leadStatus: ServiceLeadStatus;
  readonly quoteExpired: boolean | null;
}): boolean {
  return (
    canTransitionServiceProject(input.projectStatus, 'hired') &&
    canTransitionServiceLead(input.leadStatus, 'won') &&
    input.quoteExpired !== true
  );
}

/** Whether the consumer may cancel an appointment in this status (`cancelOwn`). */
export function canCancelAppointment(status: AppointmentStatus): boolean {
  return canTransitionAppointment(status, 'cancelled');
}

/*
 * ---------------------------------------------------------------------------
 * Answers from a form
 * ---------------------------------------------------------------------------
 */

const NUMBER = /^-?\d+(?:\.\d+)?$/u;

/**
 * One question's answer from what a form control held.
 *
 * `values` is every value submitted under the question's control — one for
 * most, several for a multi-choice. `undefined` means "not answered", and the
 * API decides whether that is allowed. A value that does not convert is
 * returned **as typed**: this function never refuses, so there is one sentence
 * for "that is not a number" and it is the API's.
 */
export function serviceAnswerFromInput(
  question: Pick<ServiceQuestion, 'type'>,
  values: readonly string[],
): ServiceAnswerValue | undefined {
  const present = values.map((value) => value.trim()).filter((value) => value.length > 0);
  if (question.type === 'multi_choice') return present.length === 0 ? undefined : present;
  const [first] = present;
  if (first === undefined) return undefined;
  switch (question.type) {
    case 'number':
      return NUMBER.test(first) ? Number(first) : first;
    case 'yes_no':
      return first === 'yes' ? true : first === 'no' ? false : first;
    default:
      return first;
  }
}

/** The inverse, for a form reopened over saved answers: what each control starts with. */
export function serviceAnswerToInput(value: ServiceAnswerValue | undefined): readonly string[] {
  if (value === undefined) return [];
  if (Array.isArray(value)) return value;
  if (typeof value === 'boolean') return [value ? 'yes' : 'no'];
  return [String(value)];
}

/**
 * An answer in words: an option's **label**, never its key; yes or no; a list
 * joined. Read against the question **as it was asked** (`project.questions`),
 * so an answer keeps its meaning after an administrator edits the form. Both
 * the business dashboard (P93b) and the consumer's own project page draw it.
 */
export function serviceAnswerText(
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

/*
 * ---------------------------------------------------------------------------
 * Reading a refusal
 * ---------------------------------------------------------------------------
 */

/**
 * The field errors in a services refusal's `details`, in the envelope's
 * `FieldError` shape.
 *
 * - `invalid_answers` carries `errors: [{ field: 'answers.<key>', code, message }]`;
 * - a single control (`photoMediaIds`, `categoryId`, `message`) is `field` beside
 *   the refusal's own message;
 * - a schema rejection is `issues: [{ path, message }]`.
 */
export function serviceFieldErrorsOf(
  details: Readonly<Record<string, unknown>> | undefined,
  message: string,
): readonly FieldError[] {
  if (details === undefined) return [];
  const errors: FieldError[] = [];
  const answers = details['errors'];
  if (Array.isArray(answers)) {
    for (const entry of answers as unknown[]) {
      if (typeof entry !== 'object' || entry === null) continue;
      const { field, code, message: text } = entry as Record<string, unknown>;
      if (typeof field === 'string' && typeof text === 'string') {
        errors.push({
          path: field,
          code: typeof code === 'string' ? code : 'invalid',
          message: text,
        });
      }
    }
  }
  const issues = details['issues'];
  if (Array.isArray(issues)) {
    for (const entry of issues as unknown[]) {
      if (typeof entry !== 'object' || entry === null) continue;
      const { path, message: text } = entry as Record<string, unknown>;
      if (typeof path === 'string' && typeof text === 'string') {
        errors.push({ path, code: 'invalid', message: text });
      }
    }
  }
  const field = details['field'];
  if (typeof field === 'string' && !errors.some((error) => error.path === field)) {
    errors.push({ path: field, code: 'invalid', message });
  }
  return errors;
}

/*
 * ---------------------------------------------------------------------------
 * Appointment slots, grouped for a screen
 * ---------------------------------------------------------------------------
 */

export interface AppointmentSlotDay {
  /** The day in the **business's** zone — the one its opening hours are written in. */
  readonly date: CalendarDate;
  readonly slots: readonly string[];
}

/**
 * The API's slot starts grouped by local day in the business's zone, earliest
 * first. The zone is the business's, not the viewer's, for the reason the
 * restaurant screens give: "Tuesday 10:00" is the business's Tuesday.
 */
export function groupAppointmentSlotsByDay(
  slots: readonly string[],
  timezone: string,
): readonly AppointmentSlotDay[] {
  const days = new Map<CalendarDate, string[]>();
  // `.sort()` on a copy and `isoToZonedLocal` rather than `toSorted` and
  // `localDateOf`: the phone draws this picker too (TASK-094f), and Hermes has
  // neither `toSorted` nor a dependable `formatToParts` (P56, P88g, P94e). The
  // two agree wherever both run — the test takes both away and compares.
  const ordered = [...slots];
  ordered.sort((left, right) => Date.parse(left) - Date.parse(right));
  for (const slot of ordered) {
    const date: CalendarDate = isoToZonedLocal(slot, timezone)?.date ?? slot.slice(0, 10);
    const list = days.get(date);
    if (list === undefined) days.set(date, [slot]);
    else list.push(slot);
  }
  return [...days].map(([date, list]) => ({ date, slots: list }));
}

/*
 * ---------------------------------------------------------------------------
 * What a request form sends (TASK-094f: the phone's form is the second copy)
 * ---------------------------------------------------------------------------
 */

/**
 * A request form's controls as plain strings — the web reads them from a
 * `FormData`, the phone from its state. The names are the control names both
 * surfaces use, which is what {@link SERVICE_PROJECT_FIELD_FOR_PATH} maps the
 * API's field paths onto.
 */
export interface ServiceProjectFormValues {
  readonly categoryId: string;
  readonly title: string;
  readonly description: string;
  /** Every value held under each question's control, by question key. */
  readonly answers: Readonly<Record<string, readonly string[]>>;
  readonly timing: string;
  readonly desiredDate: string;
  readonly budgetMin: string;
  readonly budgetMax: string;
  readonly currency: string;
  readonly cityId: string;
  readonly locationLabel: string;
  readonly nearbyOptIn: boolean;
}

/** A place a project can be filed in: a supported city with a centroid (PRD §12 q844). */
export interface ServiceCityPin {
  readonly id: string;
  readonly latitude: number;
  readonly longitude: number;
}

/**
 * The form as the body `POST`/`PUT /me/service-projects` takes, before the
 * schema parse.
 *
 * - The answers are read against **the questions the API sent for this
 *   category**, one {@link serviceAnswerFromInput} each; an unanswered
 *   question is left out.
 * - The coordinates are the chosen city's pin from the list the picker drew,
 *   never coordinates a client typed; no city is `NaN`, which the schema
 *   refuses on its field rather than filing the job at Null Island (P83d).
 * - A budget is money typed in major units, converted without a float
 *   (`parseMajorToMinor`); a value that does not convert is sent as `-1`, so
 *   the schema refuses it on its field rather than dropping it silently.
 * - An unknown timing is `flexible`; a date is sent only with `on_date`.
 */
export function serviceProjectWriteOf(
  values: ServiceProjectFormValues,
  questions: readonly ServiceQuestion[],
  cities: readonly ServiceCityPin[],
  photoMediaIds: readonly string[],
): Record<string, unknown> {
  const answers: Record<string, ServiceAnswerValue> = {};
  for (const question of questions) {
    const answer = serviceAnswerFromInput(question, values.answers[question.key] ?? []);
    if (answer !== undefined) answers[question.key] = answer;
  }

  const timingValue = values.timing.trim();
  const timing = (SERVICE_PROJECT_TIMINGS as readonly string[]).includes(timingValue)
    ? timingValue
    : 'flexible';

  const currency = values.currency.trim().toUpperCase();
  const minText = values.budgetMin.trim();
  const maxText = values.budgetMax.trim();
  const digits = currency.length === 3 ? currencyDigits(currency) : 2;
  const minor = (value: string): number | null =>
    value === '' ? null : (parseMajorToMinor(value, digits) ?? -1);
  const budget =
    minText === '' && maxText === ''
      ? null
      : { minMinor: minor(minText), maxMinor: minor(maxText), currency };

  const city = cities.find((candidate) => candidate.id === values.cityId.trim());
  return {
    categoryId: values.categoryId.trim(),
    title: values.title.trim(),
    description: values.description.trim(),
    answers,
    timing,
    desiredDate: timing === 'on_date' ? values.desiredDate.trim() || null : null,
    budget,
    location: {
      coordinates:
        city === undefined
          ? { latitude: Number.NaN, longitude: Number.NaN }
          : { latitude: city.latitude, longitude: city.longitude },
      label: values.locationLabel.trim(),
    },
    photoMediaIds: [...photoMediaIds],
    nearbyOptIn: values.nearbyOptIn,
  };
}

/**
 * The city a saved project's coordinates were taken from, for a form reopened
 * over it — compared at the precision the API stores (`roundServiceCoordinates`),
 * so a centroid and the row it was written to agree. `undefined` when no listed
 * city matches (the city stopped being supported, or its centroid moved).
 */
export function serviceCityOfProject(
  cities: readonly ServiceCityPin[],
  project: Pick<ServiceProject, 'coordinates'>,
): string | undefined {
  const target = roundServiceCoordinates(project.coordinates);
  return cities.find((city) => {
    const rounded = roundServiceCoordinates(city);
    return rounded.latitude === target.latitude && rounded.longitude === target.longitude;
  })?.id;
}

/**
 * A saved project as the body `PUT` rewrites whole, for an edit that changes
 * only the photos. The stored answers and coordinates are sent back as they
 * are; the API re-checks the answers against today's questions.
 */
export function serviceProjectRewriteOf(
  project: ServiceProject,
  photoMediaIds: readonly string[],
): Record<string, unknown> {
  return {
    categoryId: project.categoryId,
    title: project.title,
    description: project.description,
    answers: project.answers,
    timing: project.timing,
    desiredDate: project.desiredDate,
    budget: project.budget,
    location: { coordinates: project.coordinates, label: project.locationLabel },
    photoMediaIds: [...photoMediaIds],
    nearbyOptIn: project.nearbyOptIn,
  };
}

/**
 * Where the API's field paths land on a request form — the
 * {@link ServiceProjectFormValues} name of the control that holds each one. A
 * path not listed (`title`, `answers.<key>`) is already a control's name.
 */
export const SERVICE_PROJECT_FIELD_FOR_PATH: Readonly<Record<string, string>> = {
  'location.label': 'locationLabel',
  'location.coordinates': 'cityId',
  'location.coordinates.latitude': 'cityId',
  'location.coordinates.longitude': 'cityId',
  'budget.minMinor': 'budgetMin',
  'budget.maxMinor': 'budgetMax',
  'budget.currency': 'currency',
  budget: 'budgetMax',
};

/** A field path as the request form names its control. */
export function serviceProjectControlOf(path: string): string {
  return SERVICE_PROJECT_FIELD_FOR_PATH[path] ?? path;
}

/** One business a send could not reach, and why. */
export interface ServiceDeliveryRefused {
  readonly businessId: string;
  readonly reason: ServiceDeliveryRefusal;
}

/**
 * The per-business refusals in a send refused whole (`nothing_to_send`'s
 * `details.refused`). An entry whose reason is not in the closed list is
 * dropped rather than worded — a screen names only reasons it has a sentence
 * for.
 */
export function serviceDeliveryRefusalsOf(
  details: Readonly<Record<string, unknown>> | undefined,
): readonly ServiceDeliveryRefused[] {
  const list = details?.['refused'];
  if (!Array.isArray(list)) return [];
  return (list as unknown[]).flatMap((entry) => {
    if (typeof entry !== 'object' || entry === null) return [];
    const { businessId, reason } = entry as Record<string, unknown>;
    return typeof businessId === 'string' &&
      typeof reason === 'string' &&
      (SERVICE_DELIVERY_REFUSALS as readonly string[]).includes(reason)
      ? [{ businessId, reason: reason as ServiceDeliveryRefusal }]
      : [];
  });
}
