'use server';

/**
 * Request a Quote and appointments (`SVC-1`, feature map §21 "Consumer"
 * column; TASK-094c over P80's routes).
 *
 * ## A draft first, then photos, then send — three acts
 *
 * `POST /me/service-projects` refuses photo ids on a new draft, because a photo
 * is uploaded *against* the project (`service_project` media) and the project
 * has to exist for its owner registry to say yes. So a request is saved, then
 * photographed (upload, then `PUT` the draft whole with the new ids), then sent
 * — each a separate action, each re-rendering the one project page.
 *
 * ## Nothing the browser sends is trusted for a rule
 *
 * The questions an answer is read against are re-read from
 * `GET /services/questionnaire` for the category submitted, and the
 * coordinates are the chosen city's pin from the same list the picker drew
 * (P85f: a form built from the owner's template is read back against the
 * owner's template). The API re-validates everything regardless.
 *
 * ## The refusals worth telling apart
 *
 * Every one arrives with `code` from the module's `reason`, never from its
 * sentence. `invalid_answers` carries one error per question
 * (`answers.<key>`), drawn on the question; a send the API refused whole
 * (`nothing_to_send`) carries each business's reason as `details.refused`,
 * drawn beside that business; a slot somebody else took is `slot_refused`
 * with the engine's reason, and the page re-reads the times.
 */

import { refresh, revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import {
  AppointmentRequestSchema,
  ServiceProjectBroadcastSchema,
  ServiceProjectWriteSchema,
  ServiceSuggestRequestSchema,
  SERVICE_DELIVERY_REFUSALS,
  serviceFieldErrorsOf,
  type Appointment,
  type FieldError,
  type ServiceDeliveryResult,
  type ServiceProject,
  type ServiceSuggestions,
} from '@jeiger/contracts';
import { z } from 'zod';

import {
  failure,
  fromZod,
  success,
  type ActionFailure,
  type ActionResult,
} from '@/actions/action-result';
import {
  MY_APPOINTMENTS_PATH,
  MY_PROJECTS_PATH,
  PROJECT_FIELD_FOR_PATH,
  appointmentPath,
  projectWriteFromForm,
  projectWriteOf,
  refusedParamOf,
  serviceProjectPath,
  type RefusedDelivery,
} from '@/lib/services-view';
import { ApiError, apiFetch, type ApiRequest } from '@/lib/server/api-client';
import { forwardedFromHeaders } from '@/lib/server/bff';
import { assertCsrf, assertSameOrigin, CSRF_FIELD, CsrfError } from '@/lib/server/csrf';
import { accessToken } from '@/lib/server/session';
import { isRefused, myProject, questionnaire, serviceCities } from '@/lib/server/services';

async function guard(form: FormData): Promise<ActionFailure | { token: string }> {
  try {
    await assertSameOrigin();
    await assertCsrf(form.get(CSRF_FIELD));
  } catch (error) {
    if (error instanceof CsrfError) return failure(error.message, { code: 'forbidden' });
    throw error;
  }
  const token = await accessToken();
  if (token === undefined) return failure('Please sign in again.', { code: 'unauthenticated' });
  return { token };
}

function isFailure(value: ActionFailure | { token: string }): value is ActionFailure {
  return 'ok' in value;
}

function text(form: FormData, name: string): string {
  const value = form.get(name);
  return typeof value === 'string' ? value.trim() : '';
}

const Id = z.uuid();

function idOf(form: FormData, name: string): string | undefined {
  const parsed = Id.safeParse(text(form, name));
  return parsed.success ? parsed.data : undefined;
}

/** A field path as the form names its control (`location.label` → `locationLabel`). */
function toFormPaths(errors: readonly FieldError[]): FieldError[] {
  return errors.map((error) => ({
    ...error,
    path: PROJECT_FIELD_FOR_PATH[error.path] ?? error.path,
  }));
}

/** A delivery refusal list from a refusal's `details.refused`, or none. */
function refusedOf(details: Readonly<Record<string, unknown>> | undefined): RefusedDelivery[] {
  const list = details?.['refused'];
  if (!Array.isArray(list)) return [];
  return list.flatMap((entry: unknown) => {
    if (typeof entry !== 'object' || entry === null) return [];
    const { businessId, reason } = entry as Record<string, unknown>;
    return typeof businessId === 'string' &&
      typeof reason === 'string' &&
      (SERVICE_DELIVERY_REFUSALS as readonly string[]).includes(reason)
      ? [{ businessId, reason: reason as RefusedDelivery['reason'] }]
      : [];
  });
}

/**
 * The API's refusal, with the module's reason as `code`, its field errors on
 * the controls that hold them, and the scalar facts a page renders: the slot
 * engine's reason, a limit, and a send's per-business refusals.
 */
function fromApi(error: unknown, fallback: string): ActionFailure {
  if (!(error instanceof ApiError)) return failure(fallback);
  const envelopeDetails = error.envelope.details;
  const details: Record<string, string> = {};
  const slot = envelopeDetails?.['slot'];
  if (typeof slot === 'string') details['slot'] = slot;
  const limit = envelopeDetails?.['limit'];
  if (typeof limit === 'number') details['limit'] = String(limit);
  const refused = refusedOf(envelopeDetails);
  if (refused.length > 0) details['refused'] = refusedParamOf(refused);

  return failure(error.envelope.message || fallback, {
    fieldErrors: toFormPaths([
      ...error.fieldErrors,
      ...serviceFieldErrorsOf(envelopeDetails, error.envelope.message || fallback),
    ]),
    code: error.denyReason ?? error.code,
    ...(Object.keys(details).length === 0 ? {} : { details }),
  });
}

async function call<T>(token: string, request: Omit<ApiRequest, 'accessToken'>): Promise<T> {
  return apiFetch<T>({ ...request, accessToken: token, forward: await forwardedFromHeaders() });
}

/** Re-render the project page after a write it shows, and say which (a closed value). */
function toProject(projectId: string, done: string, extra: Record<string, string> = {}): never {
  revalidatePath(MY_PROJECTS_PATH);
  const params = new URLSearchParams({ done, ...extra });
  redirect(`${serviceProjectPath(projectId)}?${params.toString()}`);
}

/* -------------------------------------------------------------- suggestion */

/**
 * "Which category is this?" from a described job (feature map §21 "AI service
 * suggestion"). Answers the suggestions for the form to offer; choosing one is
 * the person's act, never this action's.
 */
export async function suggestCategory(
  _previous: ActionResult<ServiceSuggestions> | undefined,
  form: FormData,
): Promise<ActionResult<ServiceSuggestions>> {
  const allowed = await guard(form);
  if (isFailure(allowed)) return allowed;
  const parsed = ServiceSuggestRequestSchema.safeParse({ description: text(form, 'description') });
  if (!parsed.success)
    return fromZod(parsed.error, 'Describe the job in at least three characters.');
  try {
    return success(
      await call<ServiceSuggestions>(allowed.token, {
        method: 'POST',
        path: '/services/suggest',
        body: parsed.data,
      }),
    );
  } catch (error) {
    return fromApi(error, 'No suggestion could be made.');
  }
}

/* ---------------------------------------------------------------- projects */

/**
 * Save the request — a new draft (`POST`), or a draft rewritten whole
 * (`PUT`, keeping its photos). Succeeds by opening the project page.
 */
export async function saveProject(
  _previous: ActionResult<ServiceProject> | undefined,
  form: FormData,
): Promise<ActionResult<ServiceProject>> {
  const allowed = await guard(form);
  if (isFailure(allowed)) return allowed;

  const projectId = idOf(form, 'projectId');
  const categoryId = idOf(form, 'categoryId');
  if (categoryId === undefined) {
    return failure('Choose what kind of job this is.', {
      code: 'validation_failed',
      fieldErrors: [{ path: 'categoryId', code: 'required', message: 'Choose a category.' }],
    });
  }

  const [asked, cities, existing] = await Promise.all([
    questionnaire(categoryId),
    serviceCities(),
    projectId === undefined ? Promise.resolve(null) : myProject(projectId),
  ]);
  if (projectId !== undefined && (existing === null || isRefused(existing))) {
    return failure('That request could not be found.', { code: 'not_found' });
  }
  const photos = existing !== null && !isRefused(existing) ? existing.photoMediaIds : [];
  const body = projectWriteFromForm(form, asked?.questions ?? [], cities, photos);
  const parsed = ServiceProjectWriteSchema.safeParse(body);
  if (!parsed.success) {
    const invalid = fromZod(parsed.error, 'Some details need attention.');
    return { ...invalid, fieldErrors: toFormPaths(invalid.fieldErrors) };
  }

  let saved: ServiceProject;
  try {
    saved = await call<ServiceProject>(allowed.token, {
      method: projectId === undefined ? 'POST' : 'PUT',
      path:
        projectId === undefined
          ? '/me/service-projects'
          : `/me/service-projects/${encodeURIComponent(projectId)}`,
      body: parsed.data,
    });
  } catch (error) {
    return fromApi(error, 'That request could not be saved.');
  }

  const business = idOf(form, 'business');
  toProject(saved.id, 'saved', business === undefined ? {} : { business });
}

/**
 * Attach or remove photos: the draft is rewritten whole with the new list,
 * which must be the project's own `service_project` uploads (the API checks).
 * The upload itself happened in the browser, through `/api/media`.
 */
export async function setProjectPhotos(
  _previous: ActionResult<ServiceProject> | undefined,
  form: FormData,
): Promise<ActionResult<ServiceProject>> {
  const allowed = await guard(form);
  if (isFailure(allowed)) return allowed;
  const projectId = idOf(form, 'projectId');
  if (projectId === undefined) return failure('That request could not be found.');

  const project = await myProject(projectId);
  if (project === null || isRefused(project)) {
    return failure('That request could not be found.', { code: 'not_found' });
  }
  const ids = [
    ...new Set(
      form
        .getAll('photoMediaId')
        .filter(
          (value): value is string => typeof value === 'string' && Id.safeParse(value).success,
        ),
    ),
  ];
  try {
    await call<ServiceProject>(allowed.token, {
      method: 'PUT',
      path: `/me/service-projects/${encodeURIComponent(projectId)}`,
      body: projectWriteOf(project, ids),
    });
  } catch (error) {
    return fromApi(error, 'The photos could not be saved.');
  }
  const business = idOf(form, 'business');
  toProject(projectId, 'photos', business === undefined ? {} : { business });
}

/**
 * Send to the businesses ticked, and optionally to Nearby Jobs. Each business
 * is delivered a lead or refused with its reason; the refusals ride the
 * redirect as ids and closed reasons, because the delivered ones are already on
 * the page as leads.
 */
export async function sendProject(
  _previous: ActionResult<ServiceDeliveryResult> | undefined,
  form: FormData,
): Promise<ActionResult<ServiceDeliveryResult>> {
  const allowed = await guard(form);
  if (isFailure(allowed)) return allowed;
  const projectId = idOf(form, 'projectId');
  if (projectId === undefined) return failure('That request could not be found.');

  const businessIds = [
    ...new Set(
      form
        .getAll('businessId')
        .filter(
          (value): value is string => typeof value === 'string' && Id.safeParse(value).success,
        ),
    ),
  ];
  let result: ServiceDeliveryResult;
  try {
    result = await call<ServiceDeliveryResult>(allowed.token, {
      method: 'POST',
      path: `/me/service-projects/${encodeURIComponent(projectId)}/send`,
      body: { businessIds, nearbyOptIn: form.get('nearbyOptIn') !== null },
    });
  } catch (error) {
    return fromApi(error, 'That request could not be sent.');
  }
  toProject(
    projectId,
    'sent',
    result.refused.length === 0 ? {} : { refused: refusedParamOf(result.refused) },
  );
}

/** Hire one business: its lead is won and every other open one lost. */
export async function hireLead(
  _previous: ActionResult<ServiceProject> | undefined,
  form: FormData,
): Promise<ActionResult<ServiceProject>> {
  const allowed = await guard(form);
  if (isFailure(allowed)) return allowed;
  const projectId = idOf(form, 'projectId');
  const leadId = idOf(form, 'leadId');
  if (projectId === undefined || leadId === undefined)
    return failure('That quote could not be found.');
  try {
    await call<ServiceProject>(allowed.token, {
      method: 'POST',
      path: `/me/service-projects/${encodeURIComponent(projectId)}/hire`,
      body: { leadId },
    });
  } catch (error) {
    return fromApi(error, 'That business could not be hired.');
  }
  toProject(projectId, 'hired');
}

/** Close the project — done, hired or not — with an optional note to the businesses. */
export async function closeProject(
  _previous: ActionResult<ServiceProject> | undefined,
  form: FormData,
): Promise<ActionResult<ServiceProject>> {
  const allowed = await guard(form);
  if (isFailure(allowed)) return allowed;
  const projectId = idOf(form, 'projectId');
  if (projectId === undefined) return failure('That request could not be found.');
  const note = text(form, 'note');
  if (note.length > 500) {
    return failure('A closing note is at most 500 characters.', {
      fieldErrors: [{ path: 'note', code: 'too_big', message: 'At most 500 characters.' }],
    });
  }
  try {
    await call<ServiceProject>(allowed.token, {
      method: 'POST',
      path: `/me/service-projects/${encodeURIComponent(projectId)}/close`,
      body: note === '' ? {} : { note },
    });
  } catch (error) {
    return fromApi(error, 'That request could not be closed.');
  }
  toProject(projectId, 'closed');
}

/** Withdraw the request. Never gated: nobody is kept in a request by a switch. */
export async function cancelProject(
  _previous: ActionResult<ServiceProject> | undefined,
  form: FormData,
): Promise<ActionResult<ServiceProject>> {
  const allowed = await guard(form);
  if (isFailure(allowed)) return allowed;
  const projectId = idOf(form, 'projectId');
  if (projectId === undefined) return failure('That request could not be found.');
  try {
    await call<ServiceProject>(allowed.token, {
      method: 'POST',
      path: `/me/service-projects/${encodeURIComponent(projectId)}/cancel`,
      body: {},
    });
  } catch (error) {
    return fromApi(error, 'That request could not be cancelled.');
  }
  toProject(projectId, 'cancelled');
}

/** "Broadcast updates" — one line to every business still on the project. */
export async function broadcastUpdate(
  _previous: ActionResult<ServiceProject> | undefined,
  form: FormData,
): Promise<ActionResult<ServiceProject>> {
  const allowed = await guard(form);
  if (isFailure(allowed)) return allowed;
  const projectId = idOf(form, 'projectId');
  if (projectId === undefined) return failure('That request could not be found.');
  const parsed = ServiceProjectBroadcastSchema.safeParse({ message: text(form, 'message') });
  if (!parsed.success) return fromZod(parsed.error, 'Write the update first.');
  try {
    await call<ServiceProject>(allowed.token, {
      method: 'POST',
      path: `/me/service-projects/${encodeURIComponent(projectId)}/broadcast`,
      body: parsed.data,
    });
  } catch (error) {
    return fromApi(error, 'That update could not be sent.');
  }
  toProject(projectId, 'broadcast');
}

/* ------------------------------------------------------------ appointments */

/**
 * Ask for one of the business's open slots. Succeeds by opening the
 * appointment's own page. A slot taken in the seconds between is
 * `slot_refused`, and the page is re-read so the times it offers are the ones
 * still free — "here is what is open now" rather than "try again".
 */
export async function requestAppointment(
  _previous: ActionResult<Appointment> | undefined,
  form: FormData,
): Promise<ActionResult<Appointment>> {
  const allowed = await guard(form);
  if (isFailure(allowed)) return allowed;
  const businessId = idOf(form, 'businessId');
  if (businessId === undefined) return failure('That business could not be found.');
  const note = text(form, 'note');
  const parsed = AppointmentRequestSchema.safeParse({
    startsAt: text(form, 'startsAt'),
    leadId: idOf(form, 'leadId') ?? null,
    note: note === '' ? null : note,
  });
  if (!parsed.success) {
    const invalid = fromZod(parsed.error, 'Choose a time first.');
    return invalid;
  }

  let appointment: Appointment;
  try {
    appointment = await call<Appointment>(allowed.token, {
      method: 'POST',
      path: `/businesses/${encodeURIComponent(businessId)}/appointments`,
      body: parsed.data,
    });
  } catch (error) {
    const refused = fromApi(error, 'That time could not be requested.');
    if (refused.code === 'slot_refused') refresh();
    return refused;
  }
  revalidatePath(MY_APPOINTMENTS_PATH);
  redirect(`${appointmentPath(appointment.id)}?done=requested`);
}

/** Cancel my appointment or request. Never gated. */
export async function cancelAppointment(
  _previous: ActionResult<Appointment> | undefined,
  form: FormData,
): Promise<ActionResult<Appointment>> {
  const allowed = await guard(form);
  if (isFailure(allowed)) return allowed;
  const appointmentId = idOf(form, 'appointmentId');
  if (appointmentId === undefined) return failure('That appointment could not be found.');
  try {
    await call<Appointment>(allowed.token, {
      method: 'POST',
      path: `/me/appointments/${encodeURIComponent(appointmentId)}/cancel`,
      body: {},
    });
  } catch (error) {
    return fromApi(error, 'That appointment could not be cancelled.');
  }
  revalidatePath(MY_APPOINTMENTS_PATH);
  redirect(`${appointmentPath(appointmentId)}?done=cancelled`);
}
