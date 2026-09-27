import 'server-only';

/**
 * The profile, as this app reads it — `PROF-1`, `PROF-2`, `PROF-4`, `PROF-5`,
 * feature map §2.
 *
 * ## Two shapes, and the reason they are not one
 *
 * `GET /me/profile` answers everything, including each field's visibility,
 * because the owner is editing them. `GET /profiles/:userId` answers only what
 * survives the privacy rules, with no `visibility` on any field and no
 * `privacy` block at all — because "this profile has an ethnicity you cannot
 * see" is itself a disclosure. They are separate types here for the same reason
 * they are separate schemas in `apps/api`: so a page cannot render the private
 * one by accident.
 *
 * ## Preview-as-others is the public route, not a second rendering
 *
 * `preview()` calls `GET /me/profile/preview`, which the API answers by running
 * the *public* path against the owner's own id. So the preview cannot disagree
 * with what a stranger actually sees — a second rendering that tried to
 * reproduce the privacy rules would be a second implementation of them.
 *
 * ## The profile is not public
 *
 * `GET /profiles/:userId` requires authentication (PRD §12 question 51): the
 * profile carries dating answers, and shipping it open is the direction that
 * cannot be taken back. A signed-out visitor asking for one gets `null` here
 * and the sign-in prompt on the page, not an error.
 */

import type {
  CatalogItem,
  MediaView,
  ProfileCompletion,
  ProfilePreview,
  ProfileView,
  UserBadge,
} from '@jeiger/contracts';

import type { CatalogueField } from '@/lib/profile-form';
import { ApiError, apiFetch } from '@/lib/server/api-client';
import { forwardedFromHeaders } from '@/lib/server/bff';
import { accessToken } from '@/lib/server/session';

/** `GET /me/profile` — the owner's view, with every answer and its visibility. */
export async function myProfile(): Promise<ProfileView | null> {
  const token = await accessToken();
  if (token === undefined) return null;

  try {
    return await apiFetch<ProfileView>({
      forward: await forwardedFromHeaders(),
      path: '/me/profile',
      accessToken: token,
    });
  } catch {
    return null;
  }
}

/**
 * `GET /profiles/:userId` — somebody else's profile, or `null`.
 *
 * 400 as well as 403/404: an id the API will not parse names nobody, and the
 * right page for it is "not found" rather than an error boundary. The same rule
 * `collection()` follows.
 */
export async function profile(userId: string): Promise<ProfilePreview | null> {
  const token = await accessToken();
  if (token === undefined) return null;

  try {
    return await apiFetch<ProfilePreview>({
      forward: await forwardedFromHeaders(),
      path: `/profiles/${encodeURIComponent(userId)}`,
      accessToken: token,
    });
  } catch (error) {
    if (error instanceof ApiError && [400, 403, 404].includes(error.status)) return null;
    throw error;
  }
}

/** `GET /me/profile/preview` — the same rendering a stranger gets (`PROF-4`). */
export async function preview(): Promise<ProfilePreview | null> {
  const token = await accessToken();
  if (token === undefined) return null;

  try {
    return await apiFetch<ProfilePreview>({
      forward: await forwardedFromHeaders(),
      path: '/me/profile/preview',
      accessToken: token,
    });
  } catch {
    return null;
  }
}

/**
 * `GET /me/profile/completion` — the percentage and what is left (`PROF-4`).
 *
 * Separate from the profile read even though `ProfileView` carries a
 * `completion` too, because the editor re-reads it after every save and the
 * whole profile is a much larger answer to the same question.
 */
export async function completion(): Promise<ProfileCompletion | null> {
  const token = await accessToken();
  if (token === undefined) return null;

  try {
    return await apiFetch<ProfileCompletion>({
      forward: await forwardedFromHeaders(),
      path: '/me/profile/completion',
      accessToken: token,
    });
  } catch {
    return null;
  }
}

/**
 * `GET /profile-fields` — the catalogue, resolved for this caller's country.
 *
 * `@Public()`, and the country comes from the edge headers the BFF forwards
 * (see `forwardedFrom`). A field this country does not get is **omitted** by
 * the API rather than flagged, so everything that arrives is renderable.
 *
 * Not cached: the resolution depends on the caller's country, and a `"use cache"`
 * scope cannot read the headers that decide it — a cached catalogue would serve
 * one country's rules to every other.
 */
export async function profileFields(): Promise<readonly CatalogueField[]> {
  try {
    return await apiFetch<CatalogueField[]>({
      path: '/profile-fields',
      // The country comes from the edge headers and from nowhere else — there
      // is deliberately no query parameter, so a client cannot assert its own
      // country and unlock a regionally restricted field by asking.
      forward: await forwardedFromHeaders(),
    });
  } catch {
    return [];
  }
}

/**
 * One catalogue's items — the choices for a `source: 'catalog'` field.
 *
 * A bare array, and one that "ships empty, so a fresh installation answers `[]`
 * until an administrator writes the copy" — the endpoint's own words. An
 * unreachable catalogue is the same thing to the form as an empty one: the
 * field renders as "not catalogued yet" either way.
 */
export async function catalogItems(catalog: string): Promise<readonly CatalogItem[]> {
  try {
    return await apiFetch<CatalogItem[]>({
      forward: await forwardedFromHeaders(),
      path: `/taxonomy/catalogs/${encodeURIComponent(catalog)}`,
    });
  } catch {
    return [];
  }
}

/**
 * Every catalogue a set of fields needs, fetched concurrently.
 *
 * De-duplicated first: `interests` backs two fields and fetching it twice would
 * be two requests for one answer.
 */
export async function catalogsFor(
  fields: readonly CatalogueField[],
): Promise<Record<string, readonly CatalogItem[]>> {
  const names = [
    ...new Set(
      fields.flatMap((field) =>
        field.options.source === 'catalog' ? [field.options.catalog] : [],
      ),
    ),
  ];

  const entries = await Promise.all(
    names.map(async (name) => [name, await catalogItems(name)] as const),
  );
  return Object.fromEntries(entries);
}

/**
 * `GET /galleries/profile/:userId` — the media library (`PROF-1`).
 *
 * A **bare array** of whole `MediaView`s, not a page envelope, and every item
 * carries its variants — so `toResolvedImage` renders them with no second
 * request. The owner sees their own pending and rejected uploads here; a
 * stranger sees only what moderation approved, which the API decides.
 */
export async function profileMedia(userId: string): Promise<readonly MediaView[]> {
  try {
    return await apiFetch<MediaView[]>({
      forward: await forwardedFromHeaders(),
      path: `/galleries/profile/${encodeURIComponent(userId)}?order=position`,
      accessToken: await accessToken(),
    });
  } catch {
    return [];
  }
}

/** `GET /me/profile/spotify` — whether it is offered, and whether it is on. */
export async function spotifyStatus(): Promise<{ available: boolean; connectedAt: string | null }> {
  const token = await accessToken();
  if (token === undefined) return { available: false, connectedAt: null };

  try {
    return await apiFetch<{ available: boolean; connectedAt: string | null }>({
      forward: await forwardedFromHeaders(),
      path: '/me/profile/spotify',
      accessToken: token,
    });
  } catch {
    // A deployment with no Spotify credentials answers 503, and "not available"
    // is the honest rendering of that — not an error on a settings page.
    return { available: false, connectedAt: null };
  }
}

/**
 * The badges on a profile (`PROF-5`, feature map §2).
 *
 * Read off the profile rather than from a route of their own, because that is
 * where `publicProfileFields` puts them — the same list on the owner's view and
 * on a stranger's, which is what makes a badge a badge.
 */
export function badgesOf(view: { badges: readonly UserBadge[] } | null): readonly UserBadge[] {
  return view?.badges ?? [];
}
