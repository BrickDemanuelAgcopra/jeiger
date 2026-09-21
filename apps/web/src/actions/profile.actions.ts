'use server';

/**
 * The profile editor's writes — `PROF-1`, `PROF-2`, `PROF-4`, `PROF-5`.
 *
 * Every action follows P28's four steps and none carries a `@Requires`
 * counterpart, because the API's own profile controllers carry none: "a person
 * filling in their own profile is not exercising a capability anybody sells".
 * What bounds them is the throttler and the config-owned rules
 * (`profile.display_name_*`, `profile.bio_max_length`,
 * `profile.field_text_max_length`, `profile.field_number_range`), which this
 * app neither knows nor restates.
 *
 * ## One answer per request, because that is what the API offers
 *
 * `PUT /me/profile/fields/:key` takes one field, and the reason is stated where
 * it is implemented: each answer is validated against a different field, and a
 * partial failure in a batch would leave a client unable to say which answer
 * was refused. So the dating form saves a field when it changes rather than
 * gathering the page into one submit.
 *
 * ## The value is not validated here
 *
 * `ProfileFieldValueWriteSchema` types the *envelope* — a value and an optional
 * visibility — and deliberately says `z.unknown()` for the value itself,
 * because what shape it should have depends on a catalogue row the server has
 * and this action does not. The refusals come back as `fieldErrors` at path
 * `fields.<key>` with one of the seven `PROFILE_VALUE_ERROR_CODES`, and the
 * form renders them against the control.
 */

import { revalidatePath } from 'next/cache';
import type { z } from 'zod';
import {
  PHOTO_INSIGHTS_UNAVAILABLE,
  PROFILE_GUIDANCE_UNAVAILABLE,
  PhotoInsightsSchema,
  ProfileFieldValueWriteSchema,
  ProfileGuidanceSchema,
  ProfileUpdateSchema,
  type PhotoInsights,
  type ProfileFieldValueView,
  type ProfileFieldVisibility,
  type ProfileGuidance,
  type ProfileView,
} from '@jeiger/contracts';

import { ApiError, apiFetch } from '@/lib/server/api-client';
import { forwardedFromHeaders } from '@/lib/server/bff';
import { assertCsrf, assertSameOrigin, CSRF_FIELD, CsrfError } from '@/lib/server/csrf';
import { accessToken } from '@/lib/server/session';
import {
  failure,
  fromZod,
  success,
  type ActionFailure,
  type ActionResult,
} from '@/actions/action-result';

/* ------------------------------------------------------------------ helpers */

async function guard(form: FormData): Promise<ActionFailure | { token: string }> {
  try {
    await assertSameOrigin();
    await assertCsrf(form.get(CSRF_FIELD));
  } catch (error) {
    if (error instanceof CsrfError) return failure(error.message, { code: 'forbidden' });
    throw error;
  }

  const token = await accessToken();
  if (token === undefined) {
    return failure('Please sign in to edit your profile.', { code: 'unauthenticated' });
  }
  return { token };
}

function isFailure(value: ActionFailure | { token: string }): value is ActionFailure {
  return 'ok' in value;
}

function field(form: FormData, name: string): string | undefined {
  const value = form.get(name);
  if (typeof value !== 'string' || value.trim().length === 0) return undefined;
  return value.trim();
}

function fromApi(error: unknown, fallback: string): ActionFailure {
  if (error instanceof ApiError) {
    return failure(error.envelope.message || fallback, {
      fieldErrors: error.fieldErrors,
      code: error.code,
    });
  }
  return failure(fallback);
}

/**
 * Both profile screens, plus anywhere a display name is rendered.
 *
 * The public profile is not revalidated: it is keyed by user id and this action
 * does not know which paths a name appears on — the name on somebody else's
 * friends list going stale for a moment is a smaller cost than a blanket
 * invalidation of every page.
 */
function revalidateProfile(): void {
  revalidatePath('/profile');
  revalidatePath('/profile/dating');
  revalidatePath('/profile/preview');
}

/* ------------------------------------------------------------------ actions */

/** `PATCH /me/profile` — the unified columns and the privacy block. */
export async function updateProfile(
  _previous: ActionResult<ProfileView> | undefined,
  form: FormData,
): Promise<ActionResult<ProfileView>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;

  const displayName = field(form, 'displayName');
  const bio = field(form, 'bio');
  const homeLocationId = field(form, 'homeLocationId');
  const language = field(form, 'language');

  // `null` clears and omitted leaves alone — two different intentions that a
  // form submits identically as an empty string. The `clear` list is how the
  // form says which of the two it meant.
  const cleared = new Set(form.getAll('clear').filter((value) => typeof value === 'string'));
  const orNull = (value: string | undefined, name: string) =>
    value === undefined ? (cleared.has(name) ? null : undefined) : value;

  const parsed = ProfileUpdateSchema.safeParse({
    ...pick('displayName', orNull(displayName, 'displayName')),
    ...pick('bio', orNull(bio, 'bio')),
    ...pick('homeLocationId', orNull(homeLocationId, 'homeLocationId')),
    ...pick('language', orNull(language, 'language')),
  });
  if (!parsed.success) return fromZod(parsed.error, 'Those changes could not be saved.');

  try {
    const profile = await apiFetch<ProfileView>({
      forward: await forwardedFromHeaders(),
      method: 'PATCH',
      path: '/me/profile',
      body: parsed.data,
      accessToken: guarded.token,
    });
    revalidateProfile();
    return success(profile);
  } catch (error) {
    return fromApi(error, 'Those changes could not be saved.');
  }
}

/** `PATCH /me/profile` — the privacy block alone (`PROF-5`). */
export async function updatePrivacy(
  _previous: ActionResult<ProfileView> | undefined,
  form: FormData,
): Promise<ActionResult<ProfileView>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;

  const privacy: Record<string, unknown> = {};
  for (const [key, value] of form.entries()) {
    if (!key.startsWith('privacy.')) continue;
    const name = key.slice('privacy.'.length);
    // An unchecked switch submits nothing, so the form pairs every boolean with
    // a hidden `false` — the last value wins, which is why `entries()` order
    // matters and why this is not `form.get`.
    privacy[name] = value === 'true' ? true : value === 'false' ? false : value;
  }

  const parsed = ProfileUpdateSchema.safeParse({ privacy });
  if (!parsed.success) return fromZod(parsed.error, 'Those settings could not be saved.');

  try {
    const profile = await apiFetch<ProfileView>({
      forward: await forwardedFromHeaders(),
      method: 'PATCH',
      path: '/me/profile',
      body: parsed.data,
      accessToken: guarded.token,
    });
    revalidateProfile();
    return success(profile);
  } catch (error) {
    return fromApi(error, 'Those settings could not be saved.');
  }
}

/**
 * `PUT /me/profile/fields/:key` — answer one catalogue field (`PROF-2`).
 *
 * The value arrives as a JSON string because the nine field types are not one
 * shape: a date is a string, a multi-select an array of keys, and a prompt
 * answer an array of objects. Encoding it once in the form and decoding it here
 * is what lets one action serve all nine without knowing what any of them mean.
 */
export async function saveProfileField(
  _previous: ActionResult<ProfileFieldValueView> | undefined,
  form: FormData,
): Promise<ActionResult<ProfileFieldValueView>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;

  const fieldKey = field(form, 'fieldKey');
  if (fieldKey === undefined) return failure('That field could not be saved.');

  const raw = form.get('value');
  if (typeof raw !== 'string') return failure('That answer could not be saved.');

  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return failure('That answer could not be saved.', { code: 'validation_failed' });
  }

  const visibility = field(form, 'visibility');
  const parsed = ProfileFieldValueWriteSchema.safeParse({
    value,
    ...(visibility === undefined ? {} : { visibility }),
  });
  if (!parsed.success) return fromZod(parsed.error, 'That answer could not be saved.');

  try {
    const saved = await apiFetch<ProfileFieldValueView>({
      forward: await forwardedFromHeaders(),
      method: 'PUT',
      path: `/me/profile/fields/${encodeURIComponent(fieldKey)}`,
      body: parsed.data,
      accessToken: guarded.token,
    });
    revalidateProfile();
    return success(saved);
  } catch (error) {
    return fromApi(error, 'That answer could not be saved.');
  }
}

/** `PATCH /me/profile/fields/:key/visibility` — who may see one answer. */
export async function setFieldVisibility(
  _previous: ActionResult<ProfileFieldValueView> | undefined,
  form: FormData,
): Promise<ActionResult<ProfileFieldValueView>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;

  const fieldKey = field(form, 'fieldKey');
  const visibility = field(form, 'visibility') as ProfileFieldVisibility | undefined;
  if (fieldKey === undefined || visibility === undefined) {
    return failure('That setting could not be saved.');
  }

  try {
    const saved = await apiFetch<ProfileFieldValueView>({
      forward: await forwardedFromHeaders(),
      method: 'PATCH',
      path: `/me/profile/fields/${encodeURIComponent(fieldKey)}/visibility`,
      body: { visibility },
      accessToken: guarded.token,
    });
    revalidateProfile();
    return success(saved);
  } catch (error) {
    return fromApi(error, 'That setting could not be saved.');
  }
}

/**
 * `DELETE /me/profile/fields/:key` — remove an answer.
 *
 * 422 when the field is required and Date Mode is on, which is the only place
 * requiredness is enforced. The message the API sends says so, and is shown.
 */
export async function clearProfileField(
  _previous: ActionResult<{ cleared: true }> | undefined,
  form: FormData,
): Promise<ActionResult<{ cleared: true }>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;

  const fieldKey = field(form, 'fieldKey');
  if (fieldKey === undefined) return failure('That answer could not be removed.');

  try {
    await apiFetch({
      forward: await forwardedFromHeaders(),
      method: 'DELETE',
      path: `/me/profile/fields/${encodeURIComponent(fieldKey)}`,
      accessToken: guarded.token,
    });
    revalidateProfile();
    return success({ cleared: true });
  } catch (error) {
    return fromApi(error, 'That answer could not be removed.');
  }
}

/** `PATCH /galleries/profile/:userId/order` — reorder the media library. */
export async function reorderProfileMedia(
  _previous: ActionResult<{ ordered: true }> | undefined,
  form: FormData,
): Promise<ActionResult<{ ordered: true }>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;

  const userId = field(form, 'userId');
  const mediaIds = form
    .getAll('mediaIds')
    .filter((value): value is string => typeof value === 'string');
  if (userId === undefined || mediaIds.length === 0) {
    return failure('That order could not be saved.');
  }

  try {
    await apiFetch({
      forward: await forwardedFromHeaders(),
      method: 'PATCH',
      path: `/galleries/profile/${encodeURIComponent(userId)}/order`,
      body: { mediaIds },
      accessToken: guarded.token,
    });
    revalidateProfile();
    return success({ ordered: true });
  } catch (error) {
    return fromApi(error, 'That order could not be saved.');
  }
}

/** `DELETE /media/:id` — remove one item from the library. */
export async function deleteProfileMedia(
  _previous: ActionResult<{ deleted: true }> | undefined,
  form: FormData,
): Promise<ActionResult<{ deleted: true }>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;

  const mediaId = field(form, 'mediaId');
  if (mediaId === undefined) return failure('That item could not be removed.');

  try {
    await apiFetch({
      forward: await forwardedFromHeaders(),
      method: 'DELETE',
      path: `/media/${encodeURIComponent(mediaId)}`,
      accessToken: guarded.token,
    });
    revalidateProfile();
    return success({ deleted: true });
  } catch (error) {
    return fromApi(error, 'That item could not be removed.');
  }
}

/* -------------------------------------------------------------------- spotify */

/** `POST /me/profile/spotify/authorize` — where to send the browser (`PROF-2`). */
export async function startSpotifyConnect(
  _previous: ActionResult<{ url: string; state: string }> | undefined,
  form: FormData,
): Promise<ActionResult<{ url: string; state: string }>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;

  try {
    // The URL is built by the API from `spotify.integration` — the client id,
    // the endpoint and the scopes are all config, and a URL assembled here
    // would be a second copy of a purchasing decision.
    const grant = await apiFetch<{ url: string; state: string }>({
      forward: await forwardedFromHeaders(),
      method: 'POST',
      path: '/me/profile/spotify/authorize',
      accessToken: guarded.token,
    });
    return success(grant);
  } catch (error) {
    return fromApi(error, 'Spotify is not available right now.');
  }
}

/** `POST /me/profile/spotify/connect` — redeem the code the callback carried. */
export async function finishSpotifyConnect(
  _previous: ActionResult<{ artistCount: number }> | undefined,
  form: FormData,
): Promise<ActionResult<{ artistCount: number }>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;

  const code = field(form, 'code');
  const state = field(form, 'state');
  if (code === undefined || state === undefined) {
    return failure('That Spotify link did not work. Try connecting again.');
  }

  try {
    const result = await apiFetch<{ artistCount: number }>({
      forward: await forwardedFromHeaders(),
      method: 'POST',
      path: '/me/profile/spotify/connect',
      body: { code, state },
      accessToken: guarded.token,
    });
    revalidateProfile();
    return success(result);
  } catch (error) {
    // A `state` that does not match, or that expired after ten minutes, is a
    // 401 — and it means "start again", not "sign in again".
    if (error instanceof ApiError && error.status === 401) {
      return failure('That Spotify link expired. Try connecting again.', { code: 'expired' });
    }
    return fromApi(error, 'Spotify could not be connected.');
  }
}

/** `DELETE /me/profile/spotify` — disconnect, which removes the artist list. */
export async function disconnectSpotify(
  _previous: ActionResult<{ disconnected: true }> | undefined,
  form: FormData,
): Promise<ActionResult<{ disconnected: true }>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;

  try {
    await apiFetch({
      forward: await forwardedFromHeaders(),
      method: 'DELETE',
      path: '/me/profile/spotify',
      accessToken: guarded.token,
    });
    revalidateProfile();
    return success({ disconnected: true });
  } catch (error) {
    return fromApi(error, 'Spotify could not be disconnected.');
  }
}

/**
 * Include a key only when it has a value.
 *
 * `{ bio: undefined }` and `{}` are different to a `.strict()` schema whose
 * field is `.nullish()`: the first is an explicit `undefined` the parser sees.
 */
function pick(name: string, value: string | null | undefined): Record<string, unknown> {
  return value === undefined ? {} : { [name]: value };
}

/* ---------------------------------------------------------------------- AI */

/**
 * `POST /me/profile/ai-guidance` and `POST /me/profile/ai-photo-insights` —
 * `PROF-4`'s guidance, photo feedback and Best Photo (P84c's routes, drawn by
 * P84e).
 *
 * **Both are asked for, never read on page load**, which is why they are
 * actions at all. Each calls a model synchronously — the photo one with
 * *pixels*, billed per image — so reading either while rendering the preview
 * would bill a vendor for every visit to somebody's own profile (P83b's rule).
 *
 * They are `POST` on the API for the same reason: a `GET` is what a browser
 * prefetches.
 *
 * Every way the model can fail to help is one empty answer (`available:
 * false`) rather than a throw: `photo.insights` is a **boolean** capability,
 * so `RequiresGuard` spent nothing that only a throw could hand back — the
 * opposite of the two event routes, and the asymmetry is the quota
 * (ADR-096 §3).
 *
 * A **403 is not one of them**, and keeps `can()`'s step as the failure's
 * `code`. On a fresh deployment the `ai_photo_feedback` flag ships off, so
 * the step is `flag` and "not available here" is what almost everybody sees;
 * once an operator turns it on it becomes `plan`, because no plan grants the
 * key (PRD §12 q33) — and *that* is something the reader can act on, which is
 * why the two are not one sentence (the P72 rule).
 */
export async function profileGuidance(
  _previous: ActionResult<ProfileGuidance> | undefined,
  form: FormData,
): Promise<ActionResult<ProfileGuidance>> {
  return askForInsights(
    form,
    '/me/profile/ai-guidance',
    ProfileGuidanceSchema,
    PROFILE_GUIDANCE_UNAVAILABLE,
    'No tips could be written just now.',
  );
}

export async function profilePhotoInsights(
  _previous: ActionResult<PhotoInsights> | undefined,
  form: FormData,
): Promise<ActionResult<PhotoInsights>> {
  return askForInsights(
    form,
    '/me/profile/ai-photo-insights',
    PhotoInsightsSchema,
    PHOTO_INSIGHTS_UNAVAILABLE,
    'Your photos could not be looked at just now.',
  );
}

async function askForInsights<T>(
  form: FormData,
  path: string,
  schema: z.ZodType<T>,
  unavailable: T,
  fallback: string,
): Promise<ActionResult<T>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;

  try {
    const answered = await apiFetch<unknown>({
      method: 'POST',
      path,
      accessToken: guarded.token,
      forward: await forwardedFromHeaders(),
    });
    const parsed = schema.safeParse(answered);
    return success(parsed.success ? parsed.data : unavailable);
  } catch (error) {
    if (error instanceof ApiError && error.status === 503) return success(unavailable);
    // This module's `fromApi` keeps the envelope's `code` (`forbidden`), which
    // every other profile write wants; a refusal here needs the **step**, so
    // the one case that carries one is read directly.
    if (error instanceof ApiError && error.status === 403) {
      return failure(error.envelope.message || fallback, {
        code: error.denyReason ?? error.code,
      });
    }
    return fromApi(error, fallback);
  }
}
