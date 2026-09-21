/**
 * The profile, its catalogue-driven fields, and Date Mode
 * (`PROF-1`, `PROF-2`, `PROF-3`, `PROF-5`, `AUTH-5`).
 *
 * ## The editor is built from the catalogue, not from a form
 *
 * `GET /profile-fields` answers with the fields this account may fill in **for
 * its country**: the type, the options, whether it is required here, and the
 * limits. `PROF-3` is exactly that — a field catalogue an administrator edits —
 * and `GEO-2`'s region rules are why the list differs between countries
 * (Opening Moves is mandatory in Canada). So the editor screen renders controls
 * from data.
 *
 * A hard-coded form would be wrong in three separate ways at once: it would
 * miss a field added in the admin console, it would show a field restricted to
 * another country, and it would enforce its own idea of "required". The last is
 * the dangerous one — the *server* refuses the save, so the client's opinion
 * only ever produces a form that cannot be submitted or one that submits and
 * fails.
 *
 * ## Visibility is per field, and is a separate call
 *
 * `PROF-5`'s privacy is `PATCH /me/profile/fields/:key/visibility`, distinct
 * from writing the value. That is not an accident of the API: hiding a field is
 * something a user does *without* changing what it says, and folding the two
 * into one write would make "hide my height" a re-save of the height.
 */

import {
  DatingModeResponseSchema,
  DatingModeUpdateRequestSchema,
  ProfileCompletionSchema,
  ProfileFieldSchema,
  ProfileFieldValueViewSchema,
  ProfileFieldValueWriteSchema,
  MediaViewSchema,
  ProfilePreviewSchema,
  ProfileSchema,
  ProfileUpdateSchema,
  type DatingModeResponse,
  type DatingModeUpdateRequest,
  type ProfileView,
  type ProfileCompletion,
  type ProfileFieldValueView,
  type ProfileFieldValueWrite,
  type ProfileFieldVisibility,
  type MediaView,
  type ProfilePreview,
  type ProfileUpdate,
} from '@jeiger/contracts';
import { z } from 'zod';

import { api, ApiError, apiVoid, query } from './client';

/* --------------------------------------------------------------- the field catalogue */

/**
 * One catalogued field, as the *editor* sees it.
 *
 * `ProfileFieldForCountryResponse` extends the catalogue row with `visible` —
 * always true, because a field hidden in this country is omitted rather than
 * flagged — and narrows `required` to "the catalogue flag, **or** a `requiredIn`
 * rule for this country". Both are on the response and neither is in
 * `ProfileFieldSchema`, so the extension is declared here rather than pretended
 * away.
 */
export const CatalogueFieldSchema = ProfileFieldSchema.loose().extend({
  visible: z.boolean(),
  required: z.boolean(),
});
export type CatalogueField = z.infer<typeof CatalogueFieldSchema>;

/**
 * `GET /profile-fields` — the fields to render, for this caller's country.
 *
 * A bare array, not `{ items }`.
 */
export async function profileFieldCatalogue(): Promise<readonly CatalogueField[]> {
  return api({ path: '/profile-fields' }, z.array(CatalogueFieldSchema));
}

/* -------------------------------------------------------------------- the profile */

/** `GET /me/profile`. */
export async function myProfile(): Promise<ProfileView> {
  return api({ path: '/me/profile' }, ProfileSchema.loose());
}

/** `PATCH /me/profile` — the non-catalogue fields: display name, bio, privacy. */
export async function updateMyProfile(input: ProfileUpdate): Promise<ProfileView> {
  const body = ProfileUpdateSchema.parse(input);
  return api({ method: 'PATCH', path: '/me/profile', body }, ProfileSchema.loose());
}

/**
 * `GET /me/profile/completion` — `PROF-2`'s percentage.
 *
 * Computed server-side, and the screen shows what it is told. The same number
 * gates things elsewhere (a profile below a threshold is not shown in dating
 * discovery), so a client that computed its own would disagree with the
 * platform about whether the user is done.
 */
export async function profileCompletion(): Promise<ProfileCompletion> {
  return api({ path: '/me/profile/completion' }, ProfileCompletionSchema.loose());
}

/**
 * `GET /me/profile/preview` — what other people see (`PROF-5`).
 *
 * The privacy check that matters: a field the owner hid is **absent** from this
 * response rather than present and flagged, so the preview cannot accidentally
 * render it and the test can assert its absence.
 */
export async function profilePreview(): Promise<ProfilePreview> {
  return api({ path: '/me/profile/preview' }, ProfilePreviewSchema.loose());
}

/**
 * `GET /profiles/:userId` — somebody else's profile (P84f).
 *
 * The **same shape** the preview returns, because the preview is this route
 * answered with the owner's own id: "as others see it" is literally the public
 * rendering rather than a second one that could disagree. `viewerRelation` is
 * what tells the two apart, and it is the reason gift ideas can be kept off
 * your own page.
 *
 * `null` for a blocked, deleted, privacy-restricted or non-existent account
 * alike — the API answers one 404 for all four deliberately, because telling
 * them apart would confirm the account exists.
 */
export async function publicProfile(userId: string): Promise<ProfilePreview | null> {
  try {
    return await api(
      { path: `/profiles/${encodeURIComponent(userId)}` },
      ProfilePreviewSchema.loose(),
    );
  } catch (caught) {
    if (caught instanceof ApiError && caught.status === 404) return null;
    throw caught;
  }
}

/**
 * `GET /galleries/profile/:userId` — somebody's photographs, in their order.
 *
 * Read by the photo-feedback panel so a note can be shown beside the picture
 * it is about, and so the ask is not offered at all when there is nothing to
 * look at.
 */
export async function profileGallery(userId: string): Promise<readonly MediaView[]> {
  return api(
    { path: `/galleries/profile/${encodeURIComponent(userId)}${query({ order: 'position' })}` },
    z.array(MediaViewSchema.loose()),
  );
}

/* ---------------------------------------------------------------- field values */

/** `PUT /me/profile/fields/:fieldKey`. */
export async function setProfileField(
  fieldKey: string,
  input: ProfileFieldValueWrite,
): Promise<ProfileFieldValueView> {
  const body = ProfileFieldValueWriteSchema.parse(input);
  return api(
    { method: 'PUT', path: `/me/profile/fields/${encodeURIComponent(fieldKey)}`, body },
    ProfileFieldValueViewSchema.loose(),
  );
}

/** `PATCH /me/profile/fields/:fieldKey/visibility` — `PROF-5`. */
export async function setFieldVisibility(
  fieldKey: string,
  visibility: ProfileFieldVisibility,
): Promise<ProfileFieldValueView> {
  return api(
    {
      method: 'PATCH',
      path: `/me/profile/fields/${encodeURIComponent(fieldKey)}/visibility`,
      body: { visibility },
    },
    ProfileFieldValueViewSchema.loose(),
  );
}

/** `DELETE /me/profile/fields/:fieldKey` — clear an answer entirely. */
export async function clearProfileField(fieldKey: string): Promise<void> {
  await apiVoid({
    method: 'DELETE',
    path: `/me/profile/fields/${encodeURIComponent(fieldKey)}`,
  });
}

/* ------------------------------------------------------------------ Date Mode */

/**
 * `GET /me/mode/dating` — `AUTH-5`.
 *
 * The response carries the *effects* of turning it off as well as the state,
 * because those are a `dating.mode_off_effects` config row rather than
 * something a client knows. So the settings screen's confirmation copy is
 * whatever an administrator decided, and adding a fifth effect does not need a
 * store release.
 */
export async function datingMode(): Promise<DatingModeResponse> {
  return api({ path: '/me/mode/dating' }, DatingModeResponseSchema.loose());
}

/**
 * `PUT /me/mode/dating`.
 *
 * Turning it **on** needs a verified phone (`AUTH-2`), and the refusal arrives
 * as `403 { reason: 'mode' }` from the `can()` pipeline — not as a client-side
 * check. That is deliberate: the precondition is the platform's, and a client
 * that pre-empted it would be a second copy of a rule that can change.
 */
export async function setDatingMode(input: DatingModeUpdateRequest): Promise<DatingModeResponse> {
  const body = DatingModeUpdateRequestSchema.parse(input);
  return api({ method: 'PUT', path: '/me/mode/dating', body }, DatingModeResponseSchema.loose());
}
