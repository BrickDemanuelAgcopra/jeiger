'use server';

/**
 * The Guest Manager's back office (P97d · `RST-2`; feature map §22 row 3;
 * the API is P97b's, ADR-131): a guest's tags and note, email capture and
 * forgetting it, a note on a visit, a text, a to-go order and moving it along,
 * the Guest Manager's settings, and copying a shift.
 *
 * ## Every one re-reads `permission.reservation.manage` at this listing
 *
 * `authorise`, as every Reservations write does (P81b); the API re-asks
 * `RbacService.can` on the call that follows.
 *
 * ## Adding is gated, reading and finishing are not
 *
 * The API carries `@Requires('guest_manager')` on a profile, an address, a
 * visit note, a text, a new to-go order and the settings, and asks the
 * owner's plan in the service (ADR-130 §2). Forgetting an address and moving
 * an order along carry nothing: a lapsed add-on must not keep an address
 * nobody may remove or strand a bag on the counter. `can()`'s category step
 * needs context the API puts on the write alone, so every form is drawn and
 * the refusal is the API's own sentence (the P81b rule). A shift copy is a
 * shift write and asks `reservations`, as P81's shifts do.
 *
 * ## One exported function per act
 *
 * Ready, picked up and cancelled are three exports over one route, so a button
 * cannot be re-pointed at another act by editing the page (P81b).
 *
 * ## The page the write happened on is re-rendered
 *
 * `refresh()` re-renders the current dynamic page and `revalidatePath` expires
 * the other screens that draw the same rows (P88e: `revalidatePath` alone
 * refreshes nothing on the page it was called from).
 */

import { refresh, revalidatePath } from 'next/cache';
import type {
  GuestManagerSettings,
  GuestProfile,
  GuestText,
  ReservationShift,
  TableSeating,
  ToGoActionName,
  ToGoOrder,
} from '@jeiger/contracts';

import { failure, success, type ActionResult } from '@/actions/action-result';
import { authorise } from '@/actions/guard';
import {
  parseEmailCaptureForm,
  parseGuestManagerSettingsForm,
  parseGuestProfileForm,
  parseGuestTextForm,
  parseShiftCopyForm,
  parseToGoForm,
  parseVisitNoteForm,
} from '@/lib/guest-manager';
import { businessPath } from '@/lib/routes';
import { apiFetch } from '@/lib/server/api-client';
import { apiFailure } from '@/lib/server/api-failure';
import { forwardedFromHeaders } from '@/lib/server/bff';
import { businessDetail } from '@/lib/server/business';

const MANAGE = 'permission.reservation.manage';

type Write<T> = ActionResult<T>;

type Request = { method: 'POST' | 'PUT' | 'DELETE'; path: string; body?: unknown };

const base = (businessId: string): string => `/businesses/${encodeURIComponent(businessId)}`;

/** The ids a form carries, read as strings (an absent one is `''`, which the API answers). */
function id(form: FormData, name: string): string {
  return encodeURIComponent(String(form.get(name) ?? ''));
}

async function write<T>(
  form: FormData,
  segments: readonly string[],
  request: (businessId: string) => Request,
): Promise<Write<T>> {
  const businessId = String(form.get('businessId') ?? '');
  const allowed = await authorise(form, businessId, MANAGE);
  if (!allowed.ok) return allowed;
  let answer: T;
  try {
    answer = await apiFetch<T>({
      ...request(businessId),
      accessToken: allowed.auth.token,
      forward: await forwardedFromHeaders(),
    });
  } catch (error) {
    return apiFailure(error);
  }
  for (const segment of segments) {
    revalidatePath(businessPath(businessId, `reservations${segment === '' ? '' : `/${segment}`}`));
  }
  refresh();
  return success(answer);
}

/* -------------------------------------------------------------- guestbook */

export async function saveGuestProfile(
  _previous: Write<GuestProfile> | undefined,
  form: FormData,
): Promise<Write<GuestProfile>> {
  const parsed = parseGuestProfileForm(form);
  if (!parsed.ok) return parsed.failure;
  return write<GuestProfile>(form, ['guests'], (businessId) => ({
    method: 'PUT',
    path: `${base(businessId)}/guests/${id(form, 'guestId')}`,
    body: parsed.data,
  }));
}

/** Keep an address the guest gave, with the consent the form asked for. */
export async function captureGuestEmail(
  _previous: Write<GuestProfile> | undefined,
  form: FormData,
): Promise<Write<GuestProfile>> {
  const parsed = parseEmailCaptureForm(form);
  if (!parsed.ok) return parsed.failure;
  return write<GuestProfile>(form, ['guests'], (businessId) => ({
    method: 'PUT',
    path: `${base(businessId)}/guests/${id(form, 'guestId')}/email`,
    body: parsed.data,
  }));
}

/** The guest withdrew consent. Never gated. */
export async function forgetGuestEmail(
  _previous: Write<GuestProfile> | undefined,
  form: FormData,
): Promise<Write<GuestProfile>> {
  return write<GuestProfile>(form, ['guests'], (businessId) => ({
    method: 'DELETE',
    path: `${base(businessId)}/guests/${id(form, 'guestId')}/email`,
  }));
}

/** A note on this visit, written from the floor's chosen table; an empty box removes it. */
export async function saveVisitNote(
  _previous: Write<TableSeating> | undefined,
  form: FormData,
): Promise<Write<TableSeating>> {
  const parsed = parseVisitNoteForm(form);
  if (!parsed.ok) return parsed.failure;
  return write<TableSeating>(form, ['floor', 'guests'], (businessId) => ({
    method: 'PUT',
    path: `${base(businessId)}/floor/seatings/${id(form, 'seatingId')}/note`,
    body: parsed.data,
  }));
}

/* ------------------------------------------------------------------ texts */

export async function sendGuestText(
  _previous: Write<GuestText> | undefined,
  form: FormData,
): Promise<Write<GuestText>> {
  const parsed = parseGuestTextForm(form);
  if (!parsed.ok) return parsed.failure;
  return write<GuestText>(form, ['texts'], (businessId) => ({
    method: 'POST',
    path: `${base(businessId)}/guest-texts`,
    body: parsed.data,
  }));
}

/* ------------------------------------------------------------------ to-go */

export async function createToGoOrder(
  _previous: Write<ToGoOrder> | undefined,
  form: FormData,
): Promise<Write<ToGoOrder>> {
  const businessId = String(form.get('businessId') ?? '');
  // The listing's zone, read here rather than trusted from the browser.
  const detail = await businessDetail(businessId);
  if (!detail.ok) return failure('This listing could not be read. Try again.');
  const parsed = parseToGoForm(form, detail.data.timezone);
  if (!parsed.ok) return parsed.failure;
  return write<ToGoOrder>(form, ['to-go', 'texts'], (business) => ({
    method: 'POST',
    path: `${base(business)}/to-go`,
    body: parsed.data,
  }));
}

export async function markToGoReady(
  _previous: Write<ToGoOrder> | undefined,
  form: FormData,
): Promise<Write<ToGoOrder>> {
  return toGoAct(form, 'ready');
}

export async function pickUpToGo(
  _previous: Write<ToGoOrder> | undefined,
  form: FormData,
): Promise<Write<ToGoOrder>> {
  return toGoAct(form, 'pick_up');
}

export async function cancelToGo(
  _previous: Write<ToGoOrder> | undefined,
  form: FormData,
): Promise<Write<ToGoOrder>> {
  return toGoAct(form, 'cancel');
}

/** Never gated: a lapsed add-on still hands over the bag. */
async function toGoAct(form: FormData, action: ToGoActionName): Promise<Write<ToGoOrder>> {
  return write<ToGoOrder>(form, ['to-go', 'texts'], (businessId) => ({
    method: 'POST',
    path: `${base(businessId)}/to-go/${id(form, 'orderId')}/action`,
    body: { action },
  }));
}

/* --------------------------------------------------------------- settings */

export async function saveGuestManagerSettings(
  _previous: Write<GuestManagerSettings> | undefined,
  form: FormData,
): Promise<Write<GuestManagerSettings>> {
  const parsed = parseGuestManagerSettingsForm(form);
  if (!parsed.ok) return parsed.failure;
  return write<GuestManagerSettings>(form, ['settings'], (businessId) => ({
    method: 'PUT',
    path: `${base(businessId)}/floor/settings`,
    body: parsed.data,
  }));
}

/* ------------------------------------------------------------------ shifts */

/** Copy a shift under a new name. The copy starts inactive (PRD §12 q874). */
export async function copyShift(
  _previous: Write<readonly ReservationShift[]> | undefined,
  form: FormData,
): Promise<Write<readonly ReservationShift[]>> {
  const parsed = parseShiftCopyForm(form);
  if (!parsed.ok) return parsed.failure;
  return write<readonly ReservationShift[]>(form, ['shifts', ''], (businessId) => ({
    method: 'POST',
    path: `${base(businessId)}/reservations/shifts/${id(form, 'shiftId')}/copy`,
    body: parsed.data,
  }));
}
