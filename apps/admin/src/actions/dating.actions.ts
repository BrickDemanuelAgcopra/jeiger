'use server';

/**
 * The Dating consoles' writes (P74 · TASK-074).
 *
 * Every rule these screens explain is written through `config.actions.ts`
 * (`permission.config.edit`) — the one config editor — so only two decisions
 * are here, and each is a different permission:
 *
 * - **revoke a Share Date link** (`permission.dating.manage`) — feature map
 *   §15's "link security", audited with a reason (`DATE-6`);
 * - **the Travel Mode catalogue** (`permission.location.edit`) — offer, pause
 *   or remove a city (`GEO-3`), which `modules/geo` audits. The permission is
 *   the geo database's, not the Dating console's, because the catalogue is a
 *   list of places and the API asks what the rest of `/admin/geo` asks.
 */

import { revalidatePath } from 'next/cache';
import { AdminDateShareRevokeSchema, TravelCityUpsertSchema } from '@jeiger/contracts';
import { z } from 'zod';

import { failure, fromZod, success, type ActionResult } from '@/actions/action-result';
import { authorise } from '@/actions/guard';
import { ApiError, apiFetch } from '@/lib/server/api-client';
import { forwardedFromHeaders } from '@/lib/server/bff';

const SHARE_DATE_PATH = '/dating/share-date';
const TRAVEL_PATH = '/dating/travel-snooze-incognito';
const IdSchema = z.uuid();

export async function revokeShareAction(
  _previous: ActionResult<{ readonly revoked: true }> | undefined,
  form: FormData,
): Promise<ActionResult<{ readonly revoked: true }>> {
  const guard = await authorise(form, 'permission.dating.manage');
  if (!guard.ok) return guard;

  const shareId = IdSchema.safeParse(form.get('shareId'));
  if (!shareId.success) return failure('That link could not be identified.');

  const parsed = AdminDateShareRevokeSchema.safeParse({ reason: text(form, 'reason') ?? '' });
  if (!parsed.success) return fromZod(parsed.error, 'Say why the link is being turned off.');

  try {
    await apiFetch<unknown>({
      method: 'POST',
      path: `/admin/dating/share-dates/${shareId.data}/revoke`,
      body: parsed.data,
      accessToken: guard.auth.token,
      forward: await forwardedFromHeaders(),
    });
    revalidatePath(SHARE_DATE_PATH);
    return success({ revoked: true });
  } catch (error) {
    return apiFailure(error, 'The link could not be turned off.');
  }
}

export async function upsertTravelCityAction(
  _previous: ActionResult<{ readonly enabled: boolean }> | undefined,
  form: FormData,
): Promise<ActionResult<{ readonly enabled: boolean }>> {
  const guard = await authorise(form, 'permission.location.edit');
  if (!guard.ok) return guard;

  const locationId = IdSchema.safeParse(text(form, 'locationId'));
  if (!locationId.success) {
    return failure('Choose a city.', {
      fieldErrors: [{ path: 'locationId', code: 'invalid', message: 'Choose a city.' }],
      code: 'validation_failed',
    });
  }
  const parsed = TravelCityUpsertSchema.safeParse({ enabled: form.get('enabled') === 'true' });
  if (!parsed.success) return fromZod(parsed.error, 'That change could not be made.');

  try {
    await apiFetch<unknown>({
      method: 'PUT',
      path: `/admin/geo/travel-cities/${locationId.data}`,
      body: parsed.data,
      accessToken: guard.auth.token,
      forward: await forwardedFromHeaders(),
    });
    revalidatePath(TRAVEL_PATH);
    return success({ enabled: parsed.data.enabled });
  } catch (error) {
    return apiFailure(error, 'That change could not be made.');
  }
}

export async function removeTravelCityAction(
  _previous: ActionResult<{ readonly removed: true }> | undefined,
  form: FormData,
): Promise<ActionResult<{ readonly removed: true }>> {
  const guard = await authorise(form, 'permission.location.edit');
  if (!guard.ok) return guard;

  const locationId = IdSchema.safeParse(form.get('locationId'));
  if (!locationId.success) return failure('That city could not be identified.');

  try {
    await apiFetch<unknown>({
      method: 'DELETE',
      path: `/admin/geo/travel-cities/${locationId.data}`,
      accessToken: guard.auth.token,
      forward: await forwardedFromHeaders(),
    });
    revalidatePath(TRAVEL_PATH);
    return success({ removed: true });
  } catch (error) {
    return apiFailure(error, 'That city could not be removed.');
  }
}

function text(form: FormData, name: string): string | undefined {
  const value = form.get(name);
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length === 0 ? undefined : trimmed;
}

function apiFailure(error: unknown, fallback: string): ActionResult<never> {
  if (error instanceof ApiError) {
    return failure(error.envelope.message, { fieldErrors: error.fieldErrors, code: error.code });
  }
  return failure(fallback);
}
