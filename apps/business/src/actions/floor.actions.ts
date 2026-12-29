'use server';

/**
 * Working the floor and setting it up (P97c · `RST-2`; feature map §22 row 3
 * "Full FOH console"; ADR-130).
 *
 * ## Every one re-reads `permission.reservation.manage` at this listing
 *
 * `authorise`, as every Reservations write does (P81b). The API re-asks
 * `RbacService.can` on the call that follows.
 *
 * ## Setting up is gated, working the floor never is
 *
 * The API carries `@Requires('guest_manager')` on drawing a floor plan, a
 * section or a table and on setting tables aside for a booking, and asks the
 * same add-on of the **owner's** plan in the service (ADR-130 §2, q868). It
 * carries nothing on seating, clearing, a course, blocking a table, releasing
 * one or archiving — a restaurant whose add-on lapsed still clears the guests
 * it has. `can()`'s category step needs context the API puts on the write
 * alone, so this app cannot know a setup write will be refused before it is
 * made: the forms are drawn unconditionally and the refusal arrives as the
 * API's own sentence (the P81b rule).
 *
 * ## One exported function per act
 *
 * `POST …/tables/:id/action` takes an action name because the API's route
 * does, but block, unblock and mark-clean are three exports, so a button
 * cannot be re-pointed at another act by editing the page (P81b).
 *
 * ## The page the write happened on is refreshed
 *
 * Every write here changes what the floor draws, and the floor is a dynamic
 * page: `revalidatePath` expires the other screens that show the same rows
 * (the book, the line) and `refresh()` re-renders this one (P88e's rule —
 * `revalidatePath` alone refreshes nothing on the page it was called from).
 */

import { refresh, revalidatePath } from 'next/cache';
import {
  FLOOR_ROTATION_RULES,
  type FloorPlan,
  type FloorRotationView,
  type RestaurantTable,
  type TableAssignment,
  type TableHostActionName,
  type TableSeating,
  type TableSection,
} from '@jeiger/contracts';

import { failure, success, type ActionResult } from '@/actions/action-result';
import { authorise } from '@/actions/guard';
import {
  parseAssignForm,
  parseClearForm,
  parseCourseForm,
  parsePlanForm,
  parseSeatForm,
  parseSectionForm,
  parseTableForm,
} from '@/lib/floor';
import { businessPath } from '@/lib/routes';
import { apiFetch } from '@/lib/server/api-client';
import { apiFailure } from '@/lib/server/api-failure';
import { forwardedFromHeaders } from '@/lib/server/bff';

const MANAGE = 'permission.reservation.manage';

const base = (businessId: string): string => `/businesses/${encodeURIComponent(businessId)}/floor`;

type Write<T> = ActionResult<T>;

/** The screens that draw a table, a seating or the booking it seated. */
function refreshFloor(businessId: string): void {
  for (const segment of ['', 'waitlist', 'floor', 'floor-plans']) {
    revalidatePath(businessPath(businessId, `reservations${segment === '' ? '' : `/${segment}`}`));
  }
  refresh();
}

async function call<T>(
  token: string,
  request: { method: 'POST' | 'PUT' | 'DELETE'; path: string; body?: unknown },
): Promise<T> {
  return apiFetch<T>({ ...request, accessToken: token, forward: await forwardedFromHeaders() });
}

/** The ids every form carries: the listing from the URL, and the row it acts on. */
function ids(form: FormData, ...names: string[]): Record<string, string> {
  return Object.fromEntries(names.map((name) => [name, String(form.get(name) ?? '')]));
}

async function write<T>(
  form: FormData,
  request: (businessId: string) => {
    method: 'POST' | 'PUT' | 'DELETE';
    path: string;
    body?: unknown;
  },
): Promise<Write<T>> {
  const businessId = String(form.get('businessId') ?? '');
  const allowed = await authorise(form, businessId, MANAGE);
  if (!allowed.ok) return allowed;
  let answer: T;
  try {
    answer = await call<T>(allowed.auth.token, request(businessId));
  } catch (error) {
    return apiFailure(error);
  }
  refreshFloor(businessId);
  return success(answer);
}

/* ------------------------------------------------------------ working it */

/** Seat a booking, a party from the line or a walk-in at one or more tables. */
export async function seatParty(
  _previous: Write<TableSeating> | undefined,
  form: FormData,
): Promise<Write<TableSeating>> {
  const parsed = parseSeatForm(form);
  if (!parsed.ok) return parsed.failure;
  return write<TableSeating>(form, (businessId) => ({
    method: 'POST',
    path: `${base(businessId)}/seatings`,
    body: parsed.data,
  }));
}

/** The party left: its tables go to cleaning (or straight back), a booking completes. */
export async function clearSeating(
  _previous: Write<TableSeating> | undefined,
  form: FormData,
): Promise<Write<TableSeating>> {
  const parsed = parseClearForm(form);
  if (!parsed.ok) return parsed.failure;
  const { seatingId } = ids(form, 'seatingId');
  return write<TableSeating>(form, (businessId) => ({
    method: 'POST',
    path: `${base(businessId)}/seatings/${encodeURIComponent(seatingId ?? '')}/clear`,
    body: parsed.data,
  }));
}

export async function setCourse(
  _previous: Write<TableSeating> | undefined,
  form: FormData,
): Promise<Write<TableSeating>> {
  const parsed = parseCourseForm(form);
  if (!parsed.ok) return parsed.failure;
  const { seatingId } = ids(form, 'seatingId');
  return write<TableSeating>(form, (businessId) => ({
    method: 'PUT',
    path: `${base(businessId)}/seatings/${encodeURIComponent(seatingId ?? '')}/course`,
    body: parsed.data,
  }));
}

export async function blockTable(
  _previous: Write<RestaurantTable> | undefined,
  form: FormData,
): Promise<Write<RestaurantTable>> {
  return tableAct(form, 'block');
}

export async function unblockTable(
  _previous: Write<RestaurantTable> | undefined,
  form: FormData,
): Promise<Write<RestaurantTable>> {
  return tableAct(form, 'unblock');
}

export async function markTableClean(
  _previous: Write<RestaurantTable> | undefined,
  form: FormData,
): Promise<Write<RestaurantTable>> {
  return tableAct(form, 'mark_clean');
}

async function tableAct(
  form: FormData,
  action: TableHostActionName,
): Promise<Write<RestaurantTable>> {
  const { tableId } = ids(form, 'tableId');
  return write<RestaurantTable>(form, (businessId) => ({
    method: 'POST',
    path: `${base(businessId)}/tables/${encodeURIComponent(tableId ?? '')}/action`,
    body: { action },
  }));
}

/** Set tables, or a whole room, aside for a reservation or an accepted venue booking. */
export async function assignTables(
  _previous: Write<readonly TableAssignment[]> | undefined,
  form: FormData,
): Promise<Write<readonly TableAssignment[]>> {
  const parsed = parseAssignForm(form);
  if (!parsed.ok) return parsed.failure;
  return write<readonly TableAssignment[]>(form, (businessId) => ({
    method: 'POST',
    path: `${base(businessId)}/assignments`,
    body: parsed.data,
  }));
}

/** Release one table from a booking. Never gated. */
export async function releaseAssignment(
  _previous: Write<null> | undefined,
  form: FormData,
): Promise<Write<null>> {
  const { assignmentId } = ids(form, 'assignmentId');
  const result = await write<unknown>(form, (businessId) => ({
    method: 'DELETE',
    path: `${base(businessId)}/assignments/${encodeURIComponent(assignmentId ?? '')}`,
  }));
  return result.ok ? success(null) : result;
}

/* ----------------------------------------------------------- setting it up */

export async function savePlan(
  _previous: Write<FloorPlan> | undefined,
  form: FormData,
): Promise<Write<FloorPlan>> {
  const parsed = parsePlanForm(form);
  if (!parsed.ok) return parsed.failure;
  const { planId } = ids(form, 'planId');
  return write<FloorPlan>(form, (businessId) =>
    planId === undefined || planId.length === 0
      ? { method: 'POST', path: `${base(businessId)}/plans`, body: parsed.data }
      : {
          method: 'PUT',
          path: `${base(businessId)}/plans/${encodeURIComponent(planId)}`,
          body: parsed.data,
        },
  );
}

export async function archivePlan(
  _previous: Write<null> | undefined,
  form: FormData,
): Promise<Write<null>> {
  const { planId } = ids(form, 'planId');
  const result = await write<unknown>(form, (businessId) => ({
    method: 'POST',
    path: `${base(businessId)}/plans/${encodeURIComponent(planId ?? '')}/archive`,
    body: {},
  }));
  return result.ok ? success(null) : result;
}

export async function saveSection(
  _previous: Write<TableSection> | undefined,
  form: FormData,
): Promise<Write<TableSection>> {
  const parsed = parseSectionForm(form);
  if (!parsed.ok) return parsed.failure;
  const { sectionId } = ids(form, 'sectionId');
  return write<TableSection>(form, (businessId) =>
    sectionId === undefined || sectionId.length === 0
      ? { method: 'POST', path: `${base(businessId)}/sections`, body: parsed.data }
      : {
          method: 'PUT',
          path: `${base(businessId)}/sections/${encodeURIComponent(sectionId)}`,
          body: parsed.data,
        },
  );
}

export async function archiveSection(
  _previous: Write<null> | undefined,
  form: FormData,
): Promise<Write<null>> {
  const { sectionId } = ids(form, 'sectionId');
  const result = await write<unknown>(form, (businessId) => ({
    method: 'POST',
    path: `${base(businessId)}/sections/${encodeURIComponent(sectionId ?? '')}/archive`,
    body: {},
  }));
  return result.ok ? success(null) : result;
}

export async function saveTable(
  _previous: Write<RestaurantTable> | undefined,
  form: FormData,
): Promise<Write<RestaurantTable>> {
  const parsed = parseTableForm(form);
  if (!parsed.ok) return parsed.failure;
  const { tableId } = ids(form, 'tableId');
  return write<RestaurantTable>(form, (businessId) =>
    tableId === undefined || tableId.length === 0
      ? { method: 'POST', path: `${base(businessId)}/tables`, body: parsed.data }
      : {
          method: 'PUT',
          path: `${base(businessId)}/tables/${encodeURIComponent(tableId)}`,
          body: parsed.data,
        },
  );
}

export async function archiveTable(
  _previous: Write<null> | undefined,
  form: FormData,
): Promise<Write<null>> {
  const { tableId } = ids(form, 'tableId');
  const result = await write<unknown>(form, (businessId) => ({
    method: 'POST',
    path: `${base(businessId)}/tables/${encodeURIComponent(tableId ?? '')}/archive`,
    body: {},
  }));
  return result.ok ? success(null) : result;
}

/* ------------------------------------------- TASK-331 · the rotation */

/**
 * Send a section's server off. Its own action, like every floor decision: a
 * button cannot be re-pointed at the opposite one by editing the page.
 */
export async function sendServerOff(
  _previous: Write<FloorRotationView> | undefined,
  form: FormData,
): Promise<Write<FloorRotationView>> {
  return setDuty(form, false);
}

export async function bringServerBack(
  _previous: Write<FloorRotationView> | undefined,
  form: FormData,
): Promise<Write<FloorRotationView>> {
  return setDuty(form, true);
}

function setDuty(form: FormData, onDuty: boolean): Promise<Write<FloorRotationView>> {
  const { sectionId } = ids(form, 'sectionId');
  return write<FloorRotationView>(form, (businessId) => ({
    method: 'PUT',
    path: `${base(businessId)}/rotation/sections/${encodeURIComponent(sectionId ?? '')}/duty`,
    body: { onDuty },
  }));
}

/** Choose the rule the rotation follows. A setting of the Guest Manager add-on. */
export async function setRotationRule(
  _previous: Write<FloorRotationView> | undefined,
  form: FormData,
): Promise<Write<FloorRotationView>> {
  const rule = FLOOR_ROTATION_RULES.find((value) => value === form.get('rule'));
  if (rule === undefined) {
    return failure('Choose how the rotation should run.', { code: 'validation_failed' });
  }
  return write<FloorRotationView>(form, (businessId) => ({
    method: 'PUT',
    path: `${base(businessId)}/rotation`,
    body: { rule },
  }));
}
