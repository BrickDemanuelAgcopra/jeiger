import 'server-only';

/**
 * Request a Quote and appointments, as this app reads them (`SVC-1`, feature
 * map §21 "Consumer" column: Submit, Use, Manage, Book; TASK-094c over P80's
 * routes).
 *
 * ## Every answer is parsed, never cast
 *
 * These routes carry decisions a screen renders as controls — which questions
 * a category asks, whether a quote can still be hired, which times are free.
 * A shape this app does not recognise is thrown naming the route, rather than
 * drawn as a control that lies (the P51 rule, which found six drifted schemas
 * before this one).
 *
 * ## A refusal is a section, not an error page
 *
 * A read the API refuses comes back as a `Refused` carrying the module's own
 * reason (`disabled`, `appointments_off`…), so a page can say the right thing;
 * a 404 is `null` — another person's project is the same answer as none. A 503
 * is a refusal whose reason `AllExceptionsFilter` stripped (PRD §12 q680), so
 * its reason is `undefined` and the page words the status.
 *
 * ## Two reads are public
 *
 * A category's questions and a business's bookable times are things a
 * signed-out visitor may see: "what would they ask me?" and "are they free on
 * Tuesday?" are why somebody opens the page. Asking needs an account, and that
 * is where the sign-in prompt belongs.
 */

import { cacheLife, cacheTag } from 'next/cache';
import {
  CategorySchema,
  AppointmentListSchema,
  AppointmentOptionsSchema,
  AppointmentSchema,
  LocationSchema,
  ServiceMatchListSchema,
  ServiceProjectLeadSchema,
  ServiceProjectSchema,
  ServiceQuestionSchema,
  ServiceQuoteComparisonSchema,
  IsoDateTimeSchema,
  IdSchema,
  type Appointment,
  type AppointmentList,
  type AppointmentOptions,
  type ServiceMatchList,
  type ServiceProject,
  type ServiceProjectLead,
  type ServiceProjectStatus,
  type ServiceQuestion,
  type ServiceQuoteComparison,
} from '@jeiger/contracts';
import { z } from 'zod';

import { ApiError, apiFetch } from '@/lib/server/api-client';
import { forwardedFromHeaders } from '@/lib/server/bff';
import { toResolvedImage, type ResolvedImage } from '@/lib/server/media';
import { accessToken } from '@/lib/server/session';

/** A read the API refused on the `services` flag or one of the module's own rules. */
export interface Refused {
  readonly refused: true;
  readonly status: number;
  /** The module's own reason, or `undefined` for a 503 (q680). */
  readonly reason: string | undefined;
  readonly message: string;
}

export type Read<T> = T | Refused | null;

export function isRefused<T>(value: Read<T>): value is Refused {
  return typeof value === 'object' && value !== null && 'refused' in value;
}

function parse<T>(route: string, schema: z.ZodType<T>, payload: unknown): T {
  const parsed = schema.safeParse(payload);
  if (!parsed.success) {
    throw new Error(`The API answered ${route} with a shape this app does not recognise.`);
  }
  return parsed.data;
}

function refusalOf(error: ApiError): Refused {
  return {
    refused: true,
    status: error.status,
    reason: error.denyReason,
    message: error.envelope.message,
  };
}

async function read<T>(
  route: string,
  path: string,
  schema: z.ZodType<T>,
  options: { readonly session: boolean },
): Promise<Read<T>> {
  let token: string | undefined;
  if (options.session) {
    token = await accessToken();
    if (token === undefined) return null;
  }
  try {
    const payload = await apiFetch<unknown>({
      path,
      ...(token === undefined ? {} : { accessToken: token }),
      forward: await forwardedFromHeaders(),
    });
    return parse(route, schema, payload);
  } catch (error) {
    if (!(error instanceof ApiError)) throw error;
    if (error.status === 404 || error.status === 400) return null;
    if (error.status === 403 || error.status === 409 || error.status === 503) {
      return refusalOf(error);
    }
    throw error;
  }
}

/* ------------------------------------------------------------ the questions */

const QuestionnaireAnswerSchema = z
  .object({
    categoryId: IdSchema,
    sourceCategoryId: IdSchema.nullable(),
    version: z.int().positive().nullable(),
    questions: z.array(ServiceQuestionSchema),
  })
  .strict();

export interface Questionnaire {
  readonly categoryId: string;
  readonly version: number | null;
  readonly questions: readonly ServiceQuestion[];
}

/**
 * The questions a project under this category is asked — the most specific
 * active questionnaire on its ancestor path, or none.
 */
export async function questionnaire(categoryId: string): Promise<Questionnaire | null> {
  const answer = await read(
    'GET /services/questionnaire',
    `/services/questionnaire?categoryId=${encodeURIComponent(categoryId)}`,
    QuestionnaireAnswerSchema,
    { session: false },
  );
  if (answer === null || isRefused(answer)) return null;
  return { categoryId: answer.categoryId, version: answer.version, questions: answer.questions };
}

/**
 * One active category, read fresh (`GET /taxonomy/categories/:id`).
 *
 * The picker's list is the cached taxonomy (`categories('business')`, hours),
 * so a category added since it was cached is not in it; the kind of job a
 * request is filed under is decided by the owner's own read instead. A
 * disabled or unknown category is `null`.
 */
export async function serviceCategory(
  categoryId: string,
): Promise<{ readonly id: string; readonly name: string } | null> {
  const answer = await read(
    'GET /taxonomy/categories/:id',
    `/taxonomy/categories/${encodeURIComponent(categoryId)}`,
    CategorySchema,
    { session: false },
  );
  if (answer === null || isRefused(answer)) return null;
  return { id: answer.id, name: answer.name };
}

/* ---------------------------------------------------------------- the place */

/** A city a project can be filed in: somewhere Nearby Jobs can measure from. */
export interface ServiceCity {
  readonly id: string;
  readonly name: string;
  readonly latitude: number;
  readonly longitude: number;
  readonly currency: string | null;
}

/** How many cities the picker offers. Beyond this a picker is a search, which is not this form. */
const SERVICE_CITY_PICKER_MAX = 100;

const CityPageSchema = z.object({ items: z.array(LocationSchema), total: z.int().min(0) });

/**
 * The supported cities with a centroid.
 *
 * The project's coordinates are what Nearby Jobs measures from and are never
 * shown to a business (PRD §12 q522), so a city's own pin is precise enough —
 * and choosing one asks nothing of the browser's location. A city with no
 * centroid cannot be measured from and is left out. Cached: the answer is the
 * same for everybody, and an unreachable geo read is an empty picker the form
 * renders as such.
 */
export async function serviceCities(): Promise<readonly ServiceCity[]> {
  'use cache';
  cacheLife('hours');
  cacheTag('geo-cities');

  const params = new URLSearchParams({
    kind: 'city',
    supported: 'true',
    limit: String(SERVICE_CITY_PICKER_MAX),
  });
  try {
    const payload = await apiFetch<unknown>({ path: `/geo/locations?${params.toString()}` });
    const parsed = CityPageSchema.safeParse(payload);
    if (!parsed.success) return [];
    return parsed.data.items
      .flatMap((city) =>
        city.centroid === null
          ? []
          : [
              {
                id: city.id,
                name: city.name,
                latitude: city.centroid.latitude,
                longitude: city.centroid.longitude,
                currency: city.currency,
              },
            ],
      )
      .toSorted((left, right) => left.name.localeCompare(right.name));
  } catch {
    return [];
  }
}

/* -------------------------------------------------------------- my projects */

const ProjectPageSchema = z
  .object({ items: z.array(ServiceProjectSchema), total: z.int().min(0) })
  .strict();

export async function myProjects(
  status?: ServiceProjectStatus,
): Promise<Read<{ items: readonly ServiceProject[]; total: number }>> {
  const params = new URLSearchParams({ limit: '50' });
  if (status !== undefined) params.set('status', status);
  return read(
    'GET /me/service-projects',
    `/me/service-projects?${params.toString()}`,
    ProjectPageSchema,
    {
      session: true,
    },
  );
}

export async function myProject(projectId: string): Promise<Read<ServiceProject>> {
  return read(
    'GET /me/service-projects/:id',
    `/me/service-projects/${encodeURIComponent(projectId)}`,
    ServiceProjectSchema,
    { session: true },
  );
}

export async function projectLeads(
  projectId: string,
): Promise<Read<readonly ServiceProjectLead[]>> {
  return read(
    'GET /me/service-projects/:id/leads',
    `/me/service-projects/${encodeURIComponent(projectId)}/leads`,
    z.array(ServiceProjectLeadSchema),
    { session: true },
  );
}

const NO_MATCHES: ServiceMatchList = { items: [], remaining: 0 };

/**
 * TASK-321 · businesses this project could be sent to, best responders first.
 * A suggestion the send still checks; a failed read is no suggestions, never a
 * broken page.
 */
export async function projectMatches(projectId: string): Promise<ServiceMatchList> {
  try {
    const result = await read(
      'GET /me/service-projects/:id/matches',
      `/me/service-projects/${encodeURIComponent(projectId)}/matches`,
      ServiceMatchListSchema,
      { session: true },
    );
    return result === null || isRefused(result) ? NO_MATCHES : result;
  } catch {
    return NO_MATCHES;
  }
}

export async function projectQuotes(projectId: string): Promise<Read<ServiceQuoteComparison>> {
  return read(
    'GET /me/service-projects/:id/quotes',
    `/me/service-projects/${encodeURIComponent(projectId)}/quotes`,
    ServiceQuoteComparisonSchema,
    { session: true },
  );
}

const UpdateSchema = z
  .object({ id: IdSchema, body: z.string(), createdAt: IsoDateTimeSchema })
  .strict();
export type ProjectUpdate = z.infer<typeof UpdateSchema>;

export async function projectUpdates(projectId: string): Promise<Read<readonly ProjectUpdate[]>> {
  return read(
    'GET /me/service-projects/:id/updates',
    `/me/service-projects/${encodeURIComponent(projectId)}/updates`,
    z.array(UpdateSchema),
    { session: true },
  );
}

/** One photo in a project's gallery. */
export interface ProjectPhoto {
  readonly id: string;
  readonly status: string;
  /** `undefined` while the pipeline has not produced a variant yet. */
  readonly image: ResolvedImage | undefined;
}

const GalleryItemSchema = z.looseObject({
  id: IdSchema,
  status: z.string(),
  sensitive: z.boolean(),
  variants: z.record(
    z.string(),
    z.looseObject({
      url: z.string().optional(),
      signedUrl: z.string().optional(),
      width: z.number().optional(),
      height: z.number().optional(),
    }),
  ),
});

/**
 * The project's own uploads, pending ones included — `GET /galleries/service_project/:id`
 * answers the consumer every item and a signed URL per variant (the type is
 * never public). A failed read is an empty gallery: the photos are one section
 * of a page that is still worth drawing.
 */
export async function projectPhotos(projectId: string): Promise<readonly ProjectPhoto[]> {
  const token = await accessToken();
  if (token === undefined) return [];
  try {
    const payload = await apiFetch<unknown>({
      path: `/galleries/service_project/${encodeURIComponent(projectId)}?order=position`,
      accessToken: token,
      forward: await forwardedFromHeaders(),
    });
    const parsed = z.array(GalleryItemSchema).safeParse(payload);
    if (!parsed.success) return [];
    return parsed.data.map((item) => ({
      id: item.id,
      status: item.status,
      image: toResolvedImage(item),
    }));
  } catch {
    return [];
  }
}

/* ------------------------------------------------------------- appointments */

/** What can be booked at this business: its own link, JEIGER's open slots, or nothing. */
export async function appointmentOptions(businessId: string): Promise<Read<AppointmentOptions>> {
  return read(
    'GET /businesses/:id/appointments/options',
    `/businesses/${encodeURIComponent(businessId)}/appointments/options`,
    AppointmentOptionsSchema,
    { session: false },
  );
}

export async function myAppointments(): Promise<Read<AppointmentList>> {
  return read('GET /me/appointments', '/me/appointments?limit=50', AppointmentListSchema, {
    session: true,
  });
}

export async function myAppointment(appointmentId: string): Promise<Read<Appointment>> {
  return read(
    'GET /me/appointments/:id',
    `/me/appointments/${encodeURIComponent(appointmentId)}`,
    AppointmentSchema,
    { session: true },
  );
}
