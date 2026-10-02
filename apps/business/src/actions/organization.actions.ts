'use server';

/**
 * The organization console's writes (P101e · `ADS-3`; feature map §27 row 1
 * "Central dashboard"; ADR-141).
 *
 * Each action names the permission its route asks **at the organization in
 * the form** and re-reads `/me/organizations` before calling
 * (`authoriseOrganization`); the API asks again. Founding and the two bulk
 * acts are behind `@Requires()`, so their refusals are worded by the `can()`
 * step (flag, plan) and never name a plan. A write the current page shows
 * calls `revalidatePath` **and** `refresh()` (P85e); one that moves somewhere
 * else redirects.
 */

import { refresh, revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import {
  BUSINESS_MODULES,
  IdSchema,
  LeadRoutingInputSchema,
  LeadRoutingSchema,
  LocationGroupInputSchema,
  ORGANIZATION_IMPORT_MAX_CHARS,
  OrganizationCreateInputSchema,
  OrganizationImportInputSchema,
  OrganizationLocationAddInputSchema,
  OrganizationLocationUpdateInputSchema,
  OrganizationTeamGrantInputSchema,
  OrganizationUpdateInputSchema,
  type LeadRouting,
  type OrganizationImport,
  type PermissionKey,
} from '@jeiger/contracts';

import {
  failure,
  fromZod,
  success,
  type ActionFailure,
  type ActionResult,
} from '@/actions/action-result';
import { authorise, authoriseAccount, authoriseOrganization } from '@/actions/guard';
import {
  ORGANIZATION_EDIT,
  ORGANIZATION_TEAM,
  organizationConsolePath,
} from '@/lib/organization-nav';
import { ApiError, apiFetch } from '@/lib/server/api-client';
import { apiFailure } from '@/lib/server/api-failure';
import { forwardedFromHeaders } from '@/lib/server/bff';
import { ROUTING_FIELD, routingRefusalProblems } from '@/lib/organization-routing';
import { BUSINESS_ROLE_KEYS } from '@/lib/team-form';

/* ------------------------------------------------------------------ helpers */

function text(form: FormData, name: string): string {
  const value = form.get(name);
  return typeof value === 'string' ? value.trim() : '';
}

function optional(form: FormData, name: string): string | undefined {
  const value = text(form, name);
  return value.length === 0 ? undefined : value;
}

function idOf(form: FormData, name: string): string | null {
  const parsed = IdSchema.safeParse(text(form, name));
  return parsed.success ? parsed.data : null;
}

const organizationPath = (organizationId: string): string =>
  `/organizations/${encodeURIComponent(organizationId)}`;

async function send<T>(
  token: string,
  method: 'POST' | 'PATCH' | 'PUT' | 'DELETE',
  path: string,
  body?: unknown,
): Promise<T> {
  return apiFetch<T>({
    method,
    path,
    ...(body === undefined ? {} : { body }),
    accessToken: token,
    forward: await forwardedFromHeaders(),
  });
}

/** Authorise at the organization in the form, call, refresh the console. */
async function organizationWrite<T>(
  form: FormData,
  permission: PermissionKey,
  call: (organizationId: string, token: string) => Promise<T>,
  /** A refusal this write words itself, asked before the shared readers. */
  refusalOf?: (error: unknown) => ActionFailure | undefined,
): Promise<ActionResult<T>> {
  const organizationId = idOf(form, 'organizationId');
  if (organizationId === null) {
    return failure('That organization could not be found.', { code: 'not_found' });
  }

  const allowed = await authoriseOrganization(form, organizationId, permission);
  if (!allowed.ok) return allowed;

  try {
    const result = await call(organizationId, allowed.token);
    revalidatePath(organizationConsolePath(organizationId), 'layout');
    refresh();
    return success(result);
  } catch (error) {
    return refusalOf?.(error) ?? gatedFailure(error) ?? apiFailure(error);
  }
}

/**
 * A `can()` refusal worded by its step. `@Requires()` answers every step with
 * one generic sentence, and the step is what somebody can act on: a switch
 * nobody has turned on yet, or a plan that does not include it. Never a plan's
 * name (P87b).
 */
function gatedFailure(error: unknown): ReturnType<typeof failure> | undefined {
  if (!(error instanceof ApiError)) return undefined;
  if (error.denyReason === 'flag') {
    return failure('Enterprise organizations are not available yet.', { code: 'flag' });
  }
  if (error.denyReason === 'plan') {
    return failure(
      'Your account’s plan does not include this for organizations. It needs a plan that grants it.',
      { code: 'plan' },
    );
  }
  return undefined;
}

function requireConfirm(form: FormData, message: string): ReturnType<typeof failure> | null {
  if (form.get('confirm') !== null) return null;
  return failure(message, {
    fieldErrors: [{ path: 'confirm', code: 'required', message: 'Required.' }],
    code: 'validation_failed',
  });
}

/* ------------------------------------------------------------- founding */

export async function createOrganizationAction(
  _previous: ActionResult<never> | undefined,
  form: FormData,
): Promise<ActionResult<never>> {
  const allowed = await authoriseAccount(form);
  if (!allowed.ok) return allowed;

  const parsed = OrganizationCreateInputSchema.safeParse({
    name: text(form, 'name'),
    description: optional(form, 'description'),
  });
  if (!parsed.success) return fromZod(parsed.error, 'Check the highlighted fields.');

  let organizationId: string;
  try {
    const created = await send<{ id: string }>(
      allowed.token,
      'POST',
      '/organizations',
      Object.fromEntries(Object.entries(parsed.data).filter(([, value]) => value !== undefined)),
    );
    organizationId = created.id;
  } catch (error) {
    return gatedFailure(error) ?? apiFailure(error);
  }
  revalidatePath('/');
  redirect(organizationConsolePath(organizationId));
}

/* -------------------------------------------------------------- profile */

export async function updateOrganizationProfileAction(
  _previous: ActionResult<null> | undefined,
  form: FormData,
): Promise<ActionResult<null>> {
  const parsed = OrganizationUpdateInputSchema.safeParse({
    name: text(form, 'name'),
    // An empty box clears it — `null` on the wire.
    description: optional(form, 'description') ?? null,
  });
  if (!parsed.success) return fromZod(parsed.error, 'Check the highlighted fields.');

  return organizationWrite(form, ORGANIZATION_EDIT, async (organizationId, token) => {
    await send(token, 'PATCH', organizationPath(organizationId), parsed.data);
    return null;
  });
}

export async function closeOrganizationAction(
  _previous: ActionResult<never> | undefined,
  form: FormData,
): Promise<ActionResult<never>> {
  const unconfirmed = requireConfirm(
    form,
    'Tick the box to confirm. Closing an organization cannot be undone.',
  );
  if (unconfirmed !== null) return unconfirmed;

  const result = await organizationWrite(form, ORGANIZATION_TEAM, async (organizationId, token) => {
    await send(token, 'DELETE', organizationPath(organizationId));
    return null;
  });
  if (!result.ok) return result;

  revalidatePath('/');
  redirect('/');
}

/* ------------------------------------------------------------ locations */

export async function addLocationAction(
  _previous: ActionResult<null> | undefined,
  form: FormData,
): Promise<ActionResult<null>> {
  const parsed = OrganizationLocationAddInputSchema.safeParse({
    businessId: text(form, 'businessId'),
    storeCode: optional(form, 'storeCode'),
  });
  if (!parsed.success) return fromZod(parsed.error, 'Check the highlighted fields.');

  return organizationWrite(form, ORGANIZATION_TEAM, async (organizationId, token) => {
    await send(
      token,
      'POST',
      `${organizationPath(organizationId)}/locations`,
      Object.fromEntries(Object.entries(parsed.data).filter(([, value]) => value !== undefined)),
    );
    return null;
  });
}

export async function setStoreCodeAction(
  _previous: ActionResult<null> | undefined,
  form: FormData,
): Promise<ActionResult<null>> {
  const locationId = idOf(form, 'locationId');
  if (locationId === null) return failure('That location could not be identified.');
  const parsed = OrganizationLocationUpdateInputSchema.safeParse({
    storeCode: optional(form, 'storeCode') ?? null,
  });
  if (!parsed.success) return fromZod(parsed.error, 'Check the store code.');

  return organizationWrite(form, ORGANIZATION_EDIT, async (organizationId, token) => {
    await send(
      token,
      'PATCH',
      `${organizationPath(organizationId)}/locations/${encodeURIComponent(locationId)}`,
      parsed.data,
    );
    return null;
  });
}

export async function removeLocationAction(
  _previous: ActionResult<null> | undefined,
  form: FormData,
): Promise<ActionResult<null>> {
  const locationId = idOf(form, 'locationId');
  if (locationId === null) return failure('That location could not be identified.');

  return organizationWrite(form, ORGANIZATION_TEAM, async (organizationId, token) => {
    await send(
      token,
      'DELETE',
      `${organizationPath(organizationId)}/locations/${encodeURIComponent(locationId)}`,
    );
    return null;
  });
}

/* ------------------------------------------------------ location groups */

export async function createLocationGroupAction(
  _previous: ActionResult<null> | undefined,
  form: FormData,
): Promise<ActionResult<null>> {
  const parsed = LocationGroupInputSchema.safeParse({ name: text(form, 'name') });
  if (!parsed.success) return fromZod(parsed.error, 'Name the group.');

  return organizationWrite(form, ORGANIZATION_TEAM, async (organizationId, token) => {
    await send(token, 'POST', `${organizationPath(organizationId)}/location-groups`, parsed.data);
    return null;
  });
}

export async function renameLocationGroupAction(
  _previous: ActionResult<null> | undefined,
  form: FormData,
): Promise<ActionResult<null>> {
  const groupId = idOf(form, 'groupId');
  if (groupId === null) return failure('That group could not be identified.');
  const parsed = LocationGroupInputSchema.safeParse({ name: text(form, 'name') });
  if (!parsed.success) return fromZod(parsed.error, 'Name the group.');

  return organizationWrite(form, ORGANIZATION_TEAM, async (organizationId, token) => {
    await send(
      token,
      'PATCH',
      `${organizationPath(organizationId)}/location-groups/${encodeURIComponent(groupId)}`,
      parsed.data,
    );
    return null;
  });
}

/** Replaces the group's members with the boxes ticked — an unticked box is a location leaving it. */
export async function setLocationGroupMembersAction(
  _previous: ActionResult<null> | undefined,
  form: FormData,
): Promise<ActionResult<null>> {
  const groupId = idOf(form, 'groupId');
  if (groupId === null) return failure('That group could not be identified.');
  const businessIds = form
    .getAll('businessIds')
    .filter((value): value is string => typeof value === 'string')
    .filter((value) => IdSchema.safeParse(value).success);

  return organizationWrite(form, ORGANIZATION_TEAM, async (organizationId, token) => {
    await send(
      token,
      'PUT',
      `${organizationPath(organizationId)}/location-groups/${encodeURIComponent(groupId)}/members`,
      { businessIds },
    );
    return null;
  });
}

export async function deleteLocationGroupAction(
  _previous: ActionResult<null> | undefined,
  form: FormData,
): Promise<ActionResult<null>> {
  const groupId = idOf(form, 'groupId');
  if (groupId === null) return failure('That group could not be identified.');

  return organizationWrite(form, ORGANIZATION_TEAM, async (organizationId, token) => {
    await send(
      token,
      'DELETE',
      `${organizationPath(organizationId)}/location-groups/${encodeURIComponent(groupId)}`,
    );
    return null;
  });
}

/* ---------------------------------------------------------------- team */

export async function grantOrganizationRoleAction(
  _previous: ActionResult<null> | undefined,
  form: FormData,
): Promise<ActionResult<null>> {
  const role = text(form, 'role');
  if (!BUSINESS_ROLE_KEYS.includes(role)) {
    return failure('Choose one of the business roles.', {
      fieldErrors: [{ path: 'role', code: 'invalid', message: 'A business role.' }],
      code: 'validation_failed',
    });
  }
  const modules = form
    .getAll('modules')
    .filter((value): value is string => typeof value === 'string')
    .filter((value) => (BUSINESS_MODULES as readonly string[]).includes(value));
  const parsed = OrganizationTeamGrantInputSchema.safeParse({
    userId: text(form, 'userId'),
    role,
    locationGroupId: optional(form, 'locationGroupId'),
    modules: modules.length === 0 ? undefined : modules,
  });
  if (!parsed.success) return fromZod(parsed.error, 'Check the highlighted fields.');

  return organizationWrite(form, ORGANIZATION_TEAM, async (organizationId, token) => {
    await send(
      token,
      'POST',
      `${organizationPath(organizationId)}/team`,
      Object.fromEntries(Object.entries(parsed.data).filter(([, value]) => value !== undefined)),
    );
    return null;
  });
}

export async function revokeOrganizationRoleAction(
  _previous: ActionResult<null> | undefined,
  form: FormData,
): Promise<ActionResult<null>> {
  const assignmentId = idOf(form, 'assignmentId');
  if (assignmentId === null) return failure('That grant could not be identified.');

  return organizationWrite(form, ORGANIZATION_TEAM, async (organizationId, token) => {
    await send(
      token,
      'DELETE',
      `${organizationPath(organizationId)}/team/${encodeURIComponent(assignmentId)}`,
    );
    return null;
  });
}

/* ----------------------------------------------------------- bulk updates */

/**
 * The CSV, from the file chosen or the box — a file wins when both are sent.
 * `null` when the file is larger than any CSV the API would accept (bytes are
 * at least characters), so it is never read whole.
 */
async function csvOf(form: FormData): Promise<string | null> {
  const file = form.get('file');
  if (file instanceof File && file.size > 0) {
    return file.size > ORGANIZATION_IMPORT_MAX_CHARS * 4 ? null : file.text();
  }
  const pasted = form.get('csv');
  return typeof pasted === 'string' ? pasted : '';
}

/** Upload a CSV for a dry run: nothing is written to any listing until it is applied. */
export async function dryRunImportAction(
  _previous: ActionResult<never> | undefined,
  form: FormData,
): Promise<ActionResult<never>> {
  const csv = await csvOf(form);
  const parsed = OrganizationImportInputSchema.safeParse({ csv });
  if (csv === null || !parsed.success) {
    return failure(
      `Choose a CSV file or paste one, at most ${String(ORGANIZATION_IMPORT_MAX_CHARS)} characters.`,
      {
        fieldErrors: [{ path: 'csv', code: 'invalid', message: 'A CSV file.' }],
        code: 'validation_failed',
      },
    );
  }

  const result = await organizationWrite(form, ORGANIZATION_EDIT, async (organizationId, token) => {
    const created = await send<OrganizationImport>(
      token,
      'POST',
      `${organizationPath(organizationId)}/imports`,
      parsed.data,
    );
    return { organizationId, importId: created.id };
  });
  if (!result.ok) return result;
  redirect(organizationConsolePath(result.data.organizationId, `bulk/${result.data.importId}`));
}

/** Apply a dry run's rows. Each row is asked again at its listing; the page then shows the results. */
export async function applyImportAction(
  _previous: ActionResult<null> | undefined,
  form: FormData,
): Promise<ActionResult<null>> {
  const importId = idOf(form, 'importId');
  if (importId === null) return failure('That upload could not be identified.');

  return organizationWrite(form, ORGANIZATION_EDIT, async (organizationId, token) => {
    await send(
      token,
      'POST',
      `${organizationPath(organizationId)}/imports/${encodeURIComponent(importId)}/apply`,
    );
    return null;
  });
}

export async function discardImportAction(
  _previous: ActionResult<never> | undefined,
  form: FormData,
): Promise<ActionResult<never>> {
  const importId = idOf(form, 'importId');
  if (importId === null) return failure('That upload could not be identified.');

  const result = await organizationWrite(form, ORGANIZATION_EDIT, async (organizationId, token) => {
    await send(
      token,
      'DELETE',
      `${organizationPath(organizationId)}/imports/${encodeURIComponent(importId)}`,
    );
    return organizationId;
  });
  if (!result.ok) return result;
  redirect(organizationConsolePath(result.data, 'bulk'));
}

/* ------------------------------------------------------- the listing's side */

/**
 * Take a listing out of its organization, from the listing's own console —
 * `permission.team.manage` **at the listing** (q956: joining needs both sides,
 * leaving either).
 */
export async function leaveOrganizationAction(
  _previous: ActionResult<null> | undefined,
  form: FormData,
): Promise<ActionResult<null>> {
  const businessId = idOf(form, 'businessId');
  if (businessId === null)
    return failure('That listing could not be found.', { code: 'not_found' });
  const unconfirmed = requireConfirm(form, 'Tick the box to confirm the listing leaves.');
  if (unconfirmed !== null) return unconfirmed;

  const allowed = await authorise(form, businessId, ORGANIZATION_TEAM);
  if (!allowed.ok) return allowed;
  try {
    await send(
      allowed.auth.token,
      'POST',
      `/businesses/${encodeURIComponent(businessId)}/organization/leave`,
    );
  } catch (error) {
    return apiFailure(error);
  }
  revalidatePath(`/b/${encodeURIComponent(businessId)}/team`);
  refresh();
  return success(null);
}

/* --------------------------------------------------- P101h: lead routing */

/**
 * The routing save's own refusals: `@Requires('enterprise.routing')` worded by
 * its step (flag, then plan — never a plan's name), and the service's
 * `invalid` with each problem at its path (`rules.1.when.0.businessIds.2`),
 * which the builder draws beside the box that holds it.
 */
function routingRefusalOf(error: unknown): ActionFailure | undefined {
  if (!(error instanceof ApiError)) return undefined;
  if (error.denyReason === 'flag') {
    return failure('Lead routing is not available yet.', { code: 'flag' });
  }
  if (error.denyReason === 'plan') {
    return failure(
      'Your account’s plan does not include lead routing for organizations. It needs a plan that grants it.',
      { code: 'plan' },
    );
  }
  const problems = routingRefusalProblems(error.envelope.details);
  if (problems.length === 0) return undefined;
  return failure(error.envelope.message, {
    code: 'invalid',
    fieldErrors: problems.map((problem) => ({
      path: problem.path,
      code: 'invalid',
      message: problem.message,
    })),
  });
}

/**
 * Replace the rule set (`PUT /organizations/:id/lead-routing`,
 * `permission.team.manage` here). The builder posts the whole set as one JSON
 * field; it is parsed with the contracts schema the API applies before
 * anything is sent, and every round-robin starts again on a save.
 */
export async function saveLeadRoutingAction(
  _previous: ActionResult<LeadRouting> | undefined,
  form: FormData,
): Promise<ActionResult<LeadRouting>> {
  let body: unknown;
  try {
    body = JSON.parse(text(form, ROUTING_FIELD));
  } catch {
    return failure('Reload the page and try again.', { code: 'invalid' });
  }
  const parsed = LeadRoutingInputSchema.safeParse(body);
  if (!parsed.success) return fromZod(parsed.error, 'Check the highlighted rules.');

  return organizationWrite(
    form,
    ORGANIZATION_TEAM,
    async (organizationId, token) =>
      LeadRoutingSchema.parse(
        await send<unknown>(
          token,
          'PUT',
          `${organizationPath(organizationId)}/lead-routing`,
          parsed.data,
        ),
      ),
    routingRefusalOf,
  );
}
