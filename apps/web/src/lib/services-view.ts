/**
 * Where the Request-a-Quote and appointment pages live, and the reading of
 * their forms (TASK-094c · `SVC-1`).
 *
 * Pure and client-importable. The *rules* — which controls a project offers,
 * how a typed answer becomes an answer, how a refusal's field errors are read,
 * how slots group by day — are in `@jeiger/contracts` (`services-surfaces.ts`),
 * because the phone draws the same screens at TASK-094f and a second copy
 * could decide differently. What is left here is this app's own: route
 * helpers, the closed lists a redirect may carry, and the one reader of the
 * project form, so the control names and the API's field paths
 * (`answers.<key>`, `location.label`, `budget.maxMinor`) cannot disagree
 * silently (P85f's rule).
 *
 * ## The two paths that are not free choices
 *
 * `/projects/:id` and `/appointments/:id` are what `ServicesAnnouncer` writes
 * into the consumer's emails. They are re-exported from the contracts helpers
 * rather than written again.
 */

import {
  SERVICES_REJECT_REASONS,
  SERVICE_DELIVERY_REFUSALS,
  SERVICE_PROJECT_STATUSES,
  SERVICE_PROJECT_TIMINGS,
  appointmentPath,
  currencyDigits,
  parseMajorToMinor,
  roundServiceCoordinates,
  serviceAnswerFromInput,
  serviceProjectPath,
  type ServiceAnswerValue,
  type ServiceDeliveryRefusal,
  type ServiceProject,
  type ServiceProjectStatus,
  type ServiceQuestion,
} from '@jeiger/contracts';

export { appointmentPath, serviceProjectPath };

/* ------------------------------------------------------------------- paths */

export const MY_PROJECTS_PATH = '/projects';
export const MY_APPOINTMENTS_PATH = '/appointments';

/**
 * A new request. `business` is the listing it started from (Request Quote on a
 * business page), which the draft is then offered to; `category` skips the
 * choice. Both are ids, never words.
 */
export function newProjectPath(options: { business?: string; category?: string } = {}): string {
  const params = new URLSearchParams();
  if (options.business !== undefined) params.set('business', options.business);
  if (options.category !== undefined) params.set('category', options.category);
  const query = params.toString();
  return query === '' ? '/projects/new' : `/projects/new?${query}`;
}

/** Request Quote on one business — what `BIZ-5`'s button opens. */
export function businessQuotePath(slug: string): string {
  return `/biz/${encodeURIComponent(slug)}/quote`;
}

/** Book an appointment at one business, optionally about one of its quotes. */
export function businessBookPath(slug: string, leadId?: string): string {
  const base = `/biz/${encodeURIComponent(slug)}/book`;
  return leadId === undefined ? base : `${base}?lead=${encodeURIComponent(leadId)}`;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

/** An id from a query parameter, or `undefined`. */
export function idParam(value: unknown): string | undefined {
  return typeof value === 'string' && UUID.test(value) ? value : undefined;
}

/** A `?status=` filter on the list, or every status. */
export function projectStatusParam(value: unknown): ServiceProjectStatus | undefined {
  return typeof value === 'string' &&
    (SERVICE_PROJECT_STATUSES as readonly string[]).includes(value)
    ? (value as ServiceProjectStatus)
    : undefined;
}

/* ---------------------------------------------------------------- outcomes */

/**
 * What a redirect's `?done=` may say on a project page. A closed list, checked
 * against literals, so a URL cannot put words on the page.
 */
export const PROJECT_OUTCOMES = [
  'saved',
  'sent',
  'hired',
  'closed',
  'cancelled',
  'broadcast',
  'photos',
] as const;
export type ProjectOutcome = (typeof PROJECT_OUTCOMES)[number];

export function projectOutcomeParam(value: unknown): ProjectOutcome | undefined {
  return typeof value === 'string' && (PROJECT_OUTCOMES as readonly string[]).includes(value)
    ? (value as ProjectOutcome)
    : undefined;
}

export const APPOINTMENT_OUTCOMES = ['requested', 'cancelled'] as const;
export type AppointmentOutcome = (typeof APPOINTMENT_OUTCOMES)[number];

export function appointmentOutcomeParam(value: unknown): AppointmentOutcome | undefined {
  return typeof value === 'string' && (APPOINTMENT_OUTCOMES as readonly string[]).includes(value)
    ? (value as AppointmentOutcome)
    : undefined;
}

export interface RefusedDelivery {
  readonly businessId: string;
  readonly reason: ServiceDeliveryRefusal;
}

/**
 * A send's refusals as `?refused=` — `businessId.reason`, comma-separated.
 *
 * The send moves a draft to `open`, so the page that must show "these two could
 * not take it" is re-rendered by the navigation, and the delivered businesses
 * are already on it as leads. Only the refusals need carrying, as ids and
 * reasons from closed lists — nothing a URL could turn into a sentence.
 */
export function refusedParamOf(refused: readonly RefusedDelivery[]): string {
  return refused.map((entry) => `${entry.businessId}.${entry.reason}`).join(',');
}

export function refusedDeliveriesOf(value: unknown): readonly RefusedDelivery[] {
  if (typeof value !== 'string' || value.length > 2000) return [];
  return value.split(',').flatMap((part) => {
    const [businessId, reason] = part.split('.');
    return businessId !== undefined &&
      UUID.test(businessId) &&
      reason !== undefined &&
      (SERVICE_DELIVERY_REFUSALS as readonly string[]).includes(reason)
      ? [{ businessId, reason: reason as ServiceDeliveryRefusal }]
      : [];
  });
}

/* --------------------------------------------------------------- the form */

/** The control a question's answer is submitted under. */
export function answerControlName(key: string): string {
  return `answer.${key}`;
}

/** Where the API's field paths land in the form (`location.label` is the label control). */
export const PROJECT_FIELD_FOR_PATH: Readonly<Record<string, string>> = {
  'location.label': 'locationLabel',
  'location.coordinates': 'cityId',
  'location.coordinates.latitude': 'cityId',
  'location.coordinates.longitude': 'cityId',
  'budget.minMinor': 'budgetMin',
  'budget.maxMinor': 'budgetMax',
  'budget.currency': 'currency',
  budget: 'budgetMax',
};

/** A place a project can be filed in (`serviceCities`). */
export interface CityChoice {
  readonly id: string;
  readonly latitude: number;
  readonly longitude: number;
}

/** The city a saved project's coordinates were taken from, for a form reopened over it. */
export function cityOfProject(
  cities: readonly CityChoice[],
  project: Pick<ServiceProject, 'coordinates'>,
): string | undefined {
  const target = roundServiceCoordinates(project.coordinates);
  return cities.find((city) => {
    const rounded = roundServiceCoordinates(city);
    return rounded.latitude === target.latitude && rounded.longitude === target.longitude;
  })?.id;
}

function text(form: FormData, name: string): string {
  const value = form.get(name);
  return typeof value === 'string' ? value.trim() : '';
}

/**
 * The project form as the body `POST`/`PUT /me/service-projects` takes, before
 * the schema parse.
 *
 * - The answers are read against the questions **the API sent for this
 *   category** (the action re-reads them rather than trusting the browser), one
 *   `serviceAnswerFromInput` each; an unanswered question is left out.
 * - The coordinates are the chosen city's pin, looked up server-side from the
 *   same list the picker drew — never coordinates the browser sent.
 * - A budget is money typed in major units, converted without a float
 *   (`parseMajorToMinor`); a value that does not convert is sent as `-1`, so the
 *   schema refuses it on its field rather than dropping it silently.
 * - `photoMediaIds` is whatever the caller already holds; a new draft has none.
 */
export function projectWriteFromForm(
  form: FormData,
  questions: readonly ServiceQuestion[],
  cities: readonly CityChoice[],
  photoMediaIds: readonly string[],
): Record<string, unknown> {
  const answers: Record<string, ServiceAnswerValue> = {};
  for (const question of questions) {
    const values = form
      .getAll(answerControlName(question.key))
      .filter((value): value is string => typeof value === 'string');
    const answer = serviceAnswerFromInput(question, values);
    if (answer !== undefined) answers[question.key] = answer;
  }

  const timingValue = text(form, 'timing');
  const timing = (SERVICE_PROJECT_TIMINGS as readonly string[]).includes(timingValue)
    ? timingValue
    : 'flexible';

  const currency = text(form, 'currency').toUpperCase();
  const minText = text(form, 'budgetMin');
  const maxText = text(form, 'budgetMax');
  const digits = currency.length === 3 ? currencyDigits(currency) : 2;
  const minor = (value: string): number | null =>
    value === '' ? null : (parseMajorToMinor(value, digits) ?? -1);
  const budget =
    minText === '' && maxText === ''
      ? null
      : { minMinor: minor(minText), maxMinor: minor(maxText), currency };

  const city = cities.find((candidate) => candidate.id === text(form, 'cityId'));
  return {
    categoryId: text(form, 'categoryId'),
    title: text(form, 'title'),
    description: text(form, 'description'),
    answers,
    timing,
    desiredDate: timing === 'on_date' ? text(form, 'desiredDate') || null : null,
    budget,
    location: {
      coordinates:
        city === undefined
          ? { latitude: Number.NaN, longitude: Number.NaN }
          : { latitude: city.latitude, longitude: city.longitude },
      label: text(form, 'locationLabel'),
    },
    photoMediaIds: [...photoMediaIds],
    nearbyOptIn: form.get('nearbyOptIn') !== null,
  };
}

/**
 * A saved project as the body `PUT` rewrites whole, for an edit that changes
 * only the photos. The stored answers and coordinates are sent back as they
 * are; the API re-checks the answers against today's questions.
 */
export function projectWriteOf(project: ServiceProject, photoMediaIds: readonly string[]) {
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

/* ---------------------------------------------------------------- refusals */

/**
 * Every code these pages have a sentence for: the services module's own
 * reasons and the envelope's `service_unavailable` — a 503 carries nothing
 * else (PRD §12 q680), so `unconfigured` and `no_timezone` never arrive as
 * reasons. Anything outside the list keeps the API's own sentence
 * (`lib/refusal-copy.ts`'s rule).
 */
export const SERVICE_SURFACE_REFUSALS: ReadonlySet<string> = new Set([
  ...SERVICES_REJECT_REASONS,
  'service_unavailable',
]);

/** The `messages/` key a refusal is worded by, or `undefined` to keep the API's sentence. */
export function serviceRefusalKey(code: string | undefined): string | undefined {
  return code !== undefined && SERVICE_SURFACE_REFUSALS.has(code)
    ? `services.refusals.${code}`
    : undefined;
}
