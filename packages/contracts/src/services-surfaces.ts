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
 *    a schema rejection); {@link serviceFieldErrorsOf} is the one reader.
 *
 * Nothing here decides what the API decides. A control this module offers is a
 * control the screen may *draw*, not one the platform has agreed to.
 */

import {
  canTransitionAppointment,
  canTransitionServiceLead,
  canTransitionServiceProject,
  type AppointmentStatus,
  type ServiceAnswerValue,
  type ServiceLeadStatus,
  type ServiceProjectStatus,
  type ServiceQuestion,
} from './services.js';
import { localDateOf, type CalendarDate } from './business-hours.js';
import type { FieldError } from './errors.js';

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
  for (const slot of [...slots].toSorted((left, right) => Date.parse(left) - Date.parse(right))) {
    const date = localDateOf(timezone, new Date(slot));
    const list = days.get(date);
    if (list === undefined) days.set(date, [slot]);
    else list.push(slot);
  }
  return [...days].map(([date, list]) => ({ date, slots: list }));
}
