/**
 * Request a Quote and appointments, as the phone reads and writes them
 * (`SVC-1`, feature map §21 "Consumer": Submit, Use, Manage, Book; TASK-094f
 * over P80's routes, the web's TASK-094c twin).
 *
 * The same routes `apps/web`'s `lib/server/services.ts` reads, answered the
 * same way (P72's `Read<T>`): parsed with the contracts wire schema, never
 * cast; a 404/400 is `null` — another person's project is the same answer as
 * none — and a 403/409/503 is a `Refused` keeping the module's reason
 * (`disabled`, `appointments_off`…). A 503 arrives with its reason stripped
 * (PRD §12 q680), so a screen words the status. Anything else throws.
 *
 * ## Two reads are public
 *
 * A category's questions and a business's bookable times are things somebody
 * may look at before signing in; the client sends a session when it has one
 * and the API does not need it. Asking — saving, sending, requesting — needs
 * an account, and every write here goes through `api`, which carries one.
 *
 * ## A write throws
 *
 * A refusal from a write is an `ApiError`; the screen reads it with
 * `refusalOf` (the reason as `code`) and `serviceFieldErrorsOf` over its
 * `details` (the module's three field-error shapes), so an answer the API
 * refused lands on its question.
 */

import {
  AppointmentListSchema,
  AppointmentOptionsSchema,
  AppointmentSchema,
  CategorySchema,
  IMAGE_VARIANT_NAMES,
  IdSchema,
  IsoDateTimeSchema,
  LocationSchema,
  ServiceDeliveryResultSchema,
  ServiceMatchListSchema,
  ServiceProjectLeadSchema,
  ServiceProjectSchema,
  ServiceQuestionSchema,
  ServiceQuoteComparisonSchema,
  ServiceSuggestionsSchema,
  forumCategoryOptions,
  type Appointment,
  type AppointmentList,
  type AppointmentOptions,
  type AppointmentRequest,
  type ForumCategoryOption,
  type ServiceDeliveryResult,
  type ServiceMatchList,
  type ServiceProject,
  type ServiceProjectLead,
  type ServiceProjectStatus,
  type ServiceQuestion,
  type ServiceQuoteComparison,
  type ServiceSuggestions,
} from '@jeiger/contracts';
import { z } from 'zod';

import { api, ApiError, query } from './client';
import type { Read } from './refusal';

/** One read, with the refusal statuses turned into a value. */
async function read<T>(path: string, schema: z.ZodType<T>): Promise<Read<T>> {
  try {
    return await api({ path }, schema);
  } catch (caught) {
    if (!(caught instanceof ApiError)) throw caught;
    if (caught.status === 404 || caught.status === 400) return null;
    if (caught.status === 403 || caught.status === 409 || caught.status === 503) {
      return {
        refused: true,
        status: caught.status,
        reason: caught.denyReason,
        message: caught.message,
      };
    }
    throw caught;
  }
}

const projectPath = (projectId: string, rest = ''): string =>
  `/me/service-projects/${encodeURIComponent(projectId)}${rest}`;

/* ------------------------------------------------------------ the questions */

const QuestionnaireAnswerSchema = z
  .object({
    categoryId: IdSchema,
    sourceCategoryId: IdSchema.nullable(),
    version: z.int().positive().nullable(),
    questions: z.array(ServiceQuestionSchema),
  })
  .strict();

/**
 * The questions a project under this category is asked — the most specific
 * active questionnaire on its ancestor path. No questionnaire, or a refused
 * read, is no questions: the request is still a title and a description.
 */
export async function questionnaire(categoryId: string): Promise<readonly ServiceQuestion[]> {
  const answer = await read(
    `/services/questionnaire${query({ categoryId })}`,
    QuestionnaireAnswerSchema,
  );
  return answer === null || 'refused' in answer ? [] : answer.questions;
}

/**
 * One active category, read fresh (`GET /taxonomy/categories/:id`) — the
 * web's rule (TASK-094c): the picker's list may be older than the category,
 * so the kind of job is decided by the owner's own read. Unknown is `null`.
 */
export async function serviceCategory(
  categoryId: string,
): Promise<{ readonly id: string; readonly name: string } | null> {
  const answer = await read(
    `/taxonomy/categories/${encodeURIComponent(categoryId)}`,
    CategorySchema.loose(),
  );
  return answer === null || 'refused' in answer ? null : { id: answer.id, name: answer.name };
}

/**
 * The kinds of job a request can be filed under — the `business` categories,
 * in tree order with a depth to indent by (`forumCategoryOptions`, the web's
 * ordering). A failed read is an empty picker, which the screen says.
 */
export async function serviceCategoryOptions(): Promise<readonly ForumCategoryOption[]> {
  try {
    const rows = await api(
      { path: `/taxonomy/categories${query({ kind: 'business' })}` },
      z.array(CategorySchema.loose()),
    );
    return forumCategoryOptions(rows);
  } catch {
    return [];
  }
}

/** "Which category is this?" — suggestions, best first. Choosing one is the person's act. */
export async function suggestCategory(description: string): Promise<ServiceSuggestions> {
  return api(
    { method: 'POST', path: '/services/suggest', body: { description } },
    ServiceSuggestionsSchema,
  );
}

/* ---------------------------------------------------------------- the place */

/** A city a project can be filed in: somewhere Nearby Jobs can measure from (q844). */
export interface ServiceCity {
  readonly id: string;
  readonly name: string;
  readonly latitude: number;
  readonly longitude: number;
  readonly currency: string | null;
}

/** The web's bound: beyond this a picker is a search, which is not this form. */
const SERVICE_CITY_PICKER_MAX = 100;

const CityPageSchema = z.object({ items: z.array(LocationSchema), total: z.int().min(0) });

/**
 * The supported cities with a centroid, by name. The pin is what Nearby Jobs
 * measures from and is never shown to a business (PRD §12 q522), so a city's
 * own centroid is precise enough — and choosing one asks nothing of the GPS.
 * A failed read is an empty picker, which the form says.
 */
export async function serviceCities(): Promise<readonly ServiceCity[]> {
  try {
    const page = await api(
      {
        path: `/geo/locations${query({ kind: 'city', supported: true, limit: SERVICE_CITY_PICKER_MAX })}`,
      },
      CityPageSchema,
    );
    const cities = page.items.flatMap((city) =>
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
    );
    // `.sort()` on the copy `flatMap` made: Hermes has no `toSorted` (P94e).
    cities.sort((left, right) => left.name.localeCompare(right.name));
    return cities;
  } catch {
    return [];
  }
}

/* ------------------------------------------------------------ my projects */

const ProjectPageSchema = z
  .object({ items: z.array(ServiceProjectSchema), total: z.int().min(0) })
  .strict();

export async function myProjects(
  status?: ServiceProjectStatus,
): Promise<Read<readonly ServiceProject[]>> {
  const result = await read(
    `/me/service-projects${query({ limit: 50, status })}`,
    ProjectPageSchema,
  );
  return result === null || 'refused' in result ? result : result.items;
}

export async function myProject(projectId: string): Promise<Read<ServiceProject>> {
  return read(projectPath(projectId), ServiceProjectSchema);
}

export async function projectLeads(
  projectId: string,
): Promise<Read<readonly ServiceProjectLead[]>> {
  return read(projectPath(projectId, '/leads'), z.array(ServiceProjectLeadSchema));
}

export async function projectQuotes(projectId: string): Promise<Read<ServiceQuoteComparison>> {
  return read(projectPath(projectId, '/quotes'), ServiceQuoteComparisonSchema);
}

const UpdateSchema = z
  .object({ id: IdSchema, body: z.string(), createdAt: IsoDateTimeSchema })
  .strict();
export type ProjectUpdate = z.infer<typeof UpdateSchema>;

export async function projectUpdates(projectId: string): Promise<Read<readonly ProjectUpdate[]>> {
  return read(projectPath(projectId, '/updates'), z.array(UpdateSchema));
}

/** One photo on a project, with the URL the pipeline produced, if it has yet. */
export interface ProjectPhoto {
  readonly id: string;
  readonly url: string | undefined;
  /** The server's decision; absent reads as covered (P85f). */
  readonly sensitive: boolean;
}

const GalleryItemSchema = z.looseObject({
  id: IdSchema,
  status: z.string(),
  sensitive: z.boolean().optional(),
  variants: z.record(
    z.string(),
    z.looseObject({ url: z.string().optional(), signedUrl: z.string().optional() }),
  ),
});

/**
 * The project's own uploads, pending ones included —
 * `GET /galleries/service_project/:id` answers the owner every item with a
 * signed URL per variant (the type is never public). A failed read is no
 * photos: they are one section of a screen that is still worth drawing.
 */
export async function projectPhotos(projectId: string): Promise<readonly ProjectPhoto[]> {
  try {
    const items = await api(
      {
        path: `/galleries/service_project/${encodeURIComponent(projectId)}${query({ order: 'position' })}`,
      },
      z.array(GalleryItemSchema),
    );
    return items.map((item) => {
      // The narrowest rung the pipeline produced: this screen draws thumbnails.
      const rung =
        IMAGE_VARIANT_NAMES.map((name) => item.variants[name]).find(
          (variant) => variant !== undefined,
        ) ?? Object.values(item.variants)[0];
      return {
        id: item.id,
        url: rung?.signedUrl ?? rung?.url,
        sensitive: item.sensitive ?? true,
      };
    });
  } catch {
    return [];
  }
}

/* ------------------------------------------------------ writes on a project */

/** Save a new draft. The body is `serviceProjectWriteOf`'s, parsed by the caller. */
export async function createProject(body: unknown): Promise<ServiceProject> {
  return api({ method: 'POST', path: '/me/service-projects', body }, ServiceProjectSchema);
}

/** Rewrite a draft whole — its details, or only its photo list. */
export async function updateProject(projectId: string, body: unknown): Promise<ServiceProject> {
  return api({ method: 'PUT', path: projectPath(projectId), body }, ServiceProjectSchema);
}

const NO_MATCHES: ServiceMatchList = { items: [], remaining: 0 };

/**
 * TASK-321b · businesses this project could be sent to, best responders first
 * (`GET /me/service-projects/:id/matches`). A suggestion the send still
 * checks; a failed or refused read is no suggestions, never a broken screen.
 */
export async function projectMatches(projectId: string): Promise<ServiceMatchList> {
  try {
    return await api({ path: projectPath(projectId, '/matches') }, ServiceMatchListSchema);
  } catch {
    return NO_MATCHES;
  }
}

/**
 * Send to the businesses named, and optionally to Nearby Jobs. Each business
 * is delivered a lead or refused with its reason; a send refused whole
 * (`nothing_to_send`) throws with each business's reason in `details.refused`.
 */
export async function sendProject(
  projectId: string,
  businessIds: readonly string[],
  nearbyOptIn: boolean,
): Promise<ServiceDeliveryResult> {
  return api(
    {
      method: 'POST',
      path: projectPath(projectId, '/send'),
      body: { businessIds: [...businessIds], nearbyOptIn },
    },
    ServiceDeliveryResultSchema,
  );
}

/** Hire one business: its lead is won and every other open one lost. */
export async function hireLead(projectId: string, leadId: string): Promise<ServiceProject> {
  return api(
    { method: 'POST', path: projectPath(projectId, '/hire'), body: { leadId } },
    ServiceProjectSchema,
  );
}

/** Close the project — done, hired or not — with an optional note. */
export async function closeProject(projectId: string, note: string): Promise<ServiceProject> {
  return api(
    {
      method: 'POST',
      path: projectPath(projectId, '/close'),
      body: note.trim().length === 0 ? {} : { note: note.trim() },
    },
    ServiceProjectSchema,
  );
}

/** Withdraw the request. Never gated: nobody is kept in a request by a switch. */
export async function cancelProject(projectId: string): Promise<ServiceProject> {
  return api(
    { method: 'POST', path: projectPath(projectId, '/cancel'), body: {} },
    ServiceProjectSchema,
  );
}

/** "Broadcast updates" — one line to every business still on the project. */
export async function broadcastUpdate(projectId: string, message: string): Promise<ServiceProject> {
  return api(
    { method: 'POST', path: projectPath(projectId, '/broadcast'), body: { message } },
    ServiceProjectSchema,
  );
}

/* ------------------------------------------------------------- appointments */

/** What can be booked at this business: its own link, JEIGER's open slots, or nothing. */
export async function appointmentOptions(businessId: string): Promise<Read<AppointmentOptions>> {
  return read(
    `/businesses/${encodeURIComponent(businessId)}/appointments/options`,
    AppointmentOptionsSchema,
  );
}

/** Ask for one open slot. `slot_refused` carries the engine's reason in `details.slot`. */
export async function requestAppointment(
  businessId: string,
  request: AppointmentRequest,
): Promise<Appointment> {
  return api(
    {
      method: 'POST',
      path: `/businesses/${encodeURIComponent(businessId)}/appointments`,
      body: request,
    },
    AppointmentSchema,
  );
}

export async function myAppointments(): Promise<Read<AppointmentList>> {
  return read(`/me/appointments${query({ limit: 50 })}`, AppointmentListSchema);
}

export async function myAppointment(appointmentId: string): Promise<Read<Appointment>> {
  return read(`/me/appointments/${encodeURIComponent(appointmentId)}`, AppointmentSchema);
}

/** Cancel my appointment or request. Never gated. */
export async function cancelAppointment(appointmentId: string): Promise<Appointment> {
  return api(
    {
      method: 'POST',
      path: `/me/appointments/${encodeURIComponent(appointmentId)}/cancel`,
      body: {},
    },
    AppointmentSchema,
  );
}
