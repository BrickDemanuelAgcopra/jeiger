'use server';

/**
 * Working the line (P81b · `RST-1`; feature map §22 row 2, "Manage queue").
 *
 * ## None of it is gated by a plan, except adding a walk-in
 *
 * `POST …/waitlist/parties` carries `@Requires('reservations')` because it
 * takes on a new party; notify-next and the four host actions carry nothing at
 * all. A restaurant whose plan lapsed still has people standing in its doorway
 * and must be able to seat them, tell them their table is ready and clear the
 * queue.
 *
 * ## Notify-next and notify are not the same act
 *
 * `notify-next` asks the API "a table for four is free — who is next that it
 * seats?", and the service answers under the waitlist lock by walking the line
 * in order. `notify` on one party says "tell *this* one". The first is what a
 * host presses when a table turns; the second is for the case where the line's
 * order is not what should happen. Two routes, two actions, and the ordering
 * decision stays on the server where the lock is.
 */

import { revalidatePath } from 'next/cache';
import {
  WaitlistJoinSchema,
  type BusinessWaitlistParty,
  type WaitlistHostActionName,
} from '@jeiger/contracts';

import { failure, fromZod, success, type ActionResult } from '@/actions/action-result';
import { authorise } from '@/actions/guard';
import { businessPath } from '@/lib/routes';
import { apiFetch } from '@/lib/server/api-client';
import { apiFailure } from '@/lib/server/api-failure';
import { forwardedFromHeaders } from '@/lib/server/bff';

const MANAGE = 'permission.reservation.manage';

const base = (businessId: string): string =>
  `/businesses/${encodeURIComponent(businessId)}/waitlist`;

type Write<T> = ActionResult<T>;

function revalidateQueue(businessId: string): void {
  revalidatePath(businessPath(businessId, 'reservations/waitlist'));
  revalidatePath(businessPath(businessId, 'reservations'));
  // The floor offers the line's parties to seat (P97c).
  revalidatePath(businessPath(businessId, 'reservations/floor'));
}

async function call<T>(token: string, path: string, body: unknown): Promise<T> {
  return apiFetch<T>({
    method: 'POST',
    path,
    body,
    accessToken: token,
    forward: await forwardedFromHeaders(),
  });
}

/**
 * A walk-in the host adds.
 *
 * A number given gets the SMS updates and the status link; without one the
 * party is called across the room and nothing is sent, which is a real and
 * ordinary case rather than an incomplete form.
 */
export async function addWalkIn(
  _previous: Write<BusinessWaitlistParty> | undefined,
  form: FormData,
): Promise<Write<BusinessWaitlistParty>> {
  const businessId = String(form.get('businessId') ?? '');
  const allowed = await authorise(form, businessId, MANAGE);
  if (!allowed.ok) return allowed;

  const partySize = Number(String(form.get('partySize') ?? '').trim());
  if (!Number.isInteger(partySize) || partySize < 1) {
    return failure('How many people are in the party?', {
      fieldErrors: [{ path: 'partySize', code: 'invalid', message: 'A whole number above zero.' }],
      code: 'validation_failed',
    });
  }

  const phone = String(form.get('phone') ?? '').trim();
  const note = String(form.get('note') ?? '').trim();
  const parsed = WaitlistJoinSchema.safeParse({
    partySize,
    guestName: String(form.get('guestName') ?? '').trim(),
    phone: phone.length === 0 ? null : phone,
    note: note.length === 0 ? null : note,
  });
  if (!parsed.success) return fromZod(parsed.error, 'That party could not be added.');

  try {
    const party = await call<BusinessWaitlistParty>(
      allowed.auth.token,
      `${base(businessId)}/parties`,
      parsed.data,
    );
    revalidateQueue(businessId);
    return success(party);
  } catch (error) {
    return apiFailure(error);
  }
}

/**
 * A table is free: tell whoever is next in line that it seats.
 *
 * `tableSize` is optional and narrows the question to "who is next that fits
 * four?", so a two-top freeing up does not call a party of six that would then
 * have to be turned away at the door.
 */
export async function notifyNextParty(
  _previous: Write<BusinessWaitlistParty> | undefined,
  form: FormData,
): Promise<Write<BusinessWaitlistParty>> {
  const businessId = String(form.get('businessId') ?? '');
  const allowed = await authorise(form, businessId, MANAGE);
  if (!allowed.ok) return allowed;

  const raw = String(form.get('tableSize') ?? '').trim();
  if (raw.length > 0 && !/^\d+$/u.test(raw)) {
    return failure('A table size is a whole number, or leave it empty.', {
      fieldErrors: [{ path: 'tableSize', code: 'invalid', message: 'A whole number.' }],
      code: 'validation_failed',
    });
  }

  try {
    const party = await call<BusinessWaitlistParty>(
      allowed.auth.token,
      `${base(businessId)}/notify-next`,
      { tableSize: raw.length === 0 ? null : Number.parseInt(raw, 10) },
    );
    revalidateQueue(businessId);
    return success(party);
  } catch (error) {
    return apiFailure(error);
  }
}

/* One exported function per act — see `reservation.actions.ts`' header. */

export async function notifyParty(
  _previous: Write<BusinessWaitlistParty> | undefined,
  form: FormData,
): Promise<Write<BusinessWaitlistParty>> {
  return act(form, 'notify');
}

export async function seatParty(
  _previous: Write<BusinessWaitlistParty> | undefined,
  form: FormData,
): Promise<Write<BusinessWaitlistParty>> {
  return act(form, 'seat');
}

export async function removeParty(
  _previous: Write<BusinessWaitlistParty> | undefined,
  form: FormData,
): Promise<Write<BusinessWaitlistParty>> {
  return act(form, 'remove');
}

export async function markPartyNoShow(
  _previous: Write<BusinessWaitlistParty> | undefined,
  form: FormData,
): Promise<Write<BusinessWaitlistParty>> {
  return act(form, 'no_show');
}

async function act(
  form: FormData,
  action: WaitlistHostActionName,
): Promise<Write<BusinessWaitlistParty>> {
  const businessId = String(form.get('businessId') ?? '');
  const partyId = String(form.get('partyId') ?? '');
  const allowed = await authorise(form, businessId, MANAGE);
  if (!allowed.ok) return allowed;

  try {
    const party = await call<BusinessWaitlistParty>(
      allowed.auth.token,
      `${base(businessId)}/${encodeURIComponent(partyId)}/action`,
      { action },
    );
    revalidateQueue(businessId);
    return success(party);
  } catch (error) {
    return apiFailure(error);
  }
}
