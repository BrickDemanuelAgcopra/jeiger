import 'server-only';

/**
 * The dating surface, as this app reads it — `DATE-1`…`DATE-7`, feature map §15
 * (P72 · TASK-072).
 *
 * ## Every answer is parsed, never cast
 *
 * These routes carry decisions a screen renders as controls — whether Backtrack
 * may be pressed, who may write first, whether the Liked You grid is blurred. A
 * shape this app does not recognise is thrown here as a named route rather than
 * drawn as a control that lies (the P51 rule: a schema nothing parses with
 * drifts silently).
 *
 * ## A refusal is a section, not an error page
 *
 * A read the API refuses comes back as a `Refused` with the pipeline's own
 * reason (`mode`, `flag`, `plan`…) so the page can say "turn Date Mode on" or
 * draw the upgrade prompt; a 404 is `null` (the section is missing). Anything
 * else is thrown to the error boundary, because a 500 rendered as "nobody is
 * nearby" is a lie about the product.
 */

import {
  BeeHomeSchema,
  BeeProposalPageSchema,
  dateModeRequirementOf,
  DatingCandidatePageSchema,
  DatingDiscoverPageSchema,
  DatingFiltersViewSchema,
  DatingLikedYouPageSchema,
  DatingMatchPageSchema,
  DatingMatchSchema,
  DatingSpotlightStatusSchema,
  DatingSwipeStatusSchema,
  DatingVisibilitySchema,
  DateShareSchema,
  MyTravelSchema,
  MyVerificationSchema,
  OpeningMoveSchema,
  TravelCityListSchema,
  WalletViewSchema,
  OrganizerVerificationListSchema,
  type BeeHome,
  type BeeProposalPage,
  type CatalogItem,
  type DateModeRequirement,
  type DatingCandidatePage,
  type DatingDiscoverPage,
  type DatingFiltersView,
  type DatingLikedYouPage,
  type DatingMatch,
  type DatingMatchPage,
  type DatingSpotlightStatus,
  type DatingSwipeStatus,
  type DatingVisibility,
  type DateShare,
  type MyTravel,
  type MyVerification,
  type TravelCity,
  type WalletView,
  type OrganizerVerification,
} from '@jeiger/contracts';
import { z } from 'zod';

import { ApiError, apiFetch } from '@/lib/server/api-client';
import { forwardedFromHeaders } from '@/lib/server/bff';
import type { PersonCard } from '@/lib/dating-view';
import { toResolvedImage } from '@/lib/server/media';
import { catalogItems, profile, profileMedia } from '@/lib/server/profile';
import { accessToken } from '@/lib/server/session';

/** A read the API refused on the `can()` pipeline or a dating rule. */
export interface Refused {
  readonly refused: true;
  readonly status: number;
  /** `can()`'s step (`mode`, `flag`, `plan`…) or the dating rule's own reason. */
  readonly reason: string | undefined;
  readonly message: string;
  /** What a `mode` refusal needs besides the switch (PRD §12 q453). */
  readonly requires?: DateModeRequirement | undefined;
}

export type Read<T> = T | Refused | null;

export function isRefused<T>(value: Read<T>): value is Refused {
  return typeof value === 'object' && value !== null && 'refused' in value;
}

/**
 * One authenticated read, parsed.
 *
 * `route` names the endpoint for the thrown error, never the path: a path can
 * carry an id somebody would rather not see in a log line.
 */
async function read<T>(route: string, path: string, schema: z.ZodType<T>): Promise<Read<T>> {
  const token = await accessToken();
  if (token === undefined) return null;

  let payload: unknown;
  try {
    payload = await apiFetch<unknown>({
      path,
      accessToken: token,
      forward: await forwardedFromHeaders(),
    });
  } catch (error) {
    if (!(error instanceof ApiError)) throw error;
    if (error.status === 404 || error.status === 400) return null;
    if (error.status === 403 || error.status === 409 || error.status === 503) {
      return {
        refused: true,
        status: error.status,
        reason: error.denyReason,
        message: error.envelope.message,
        requires: dateModeRequirementOf(error.envelope.details),
      };
    }
    throw error;
  }

  const parsed = schema.safeParse(payload);
  if (!parsed.success) {
    throw new Error(`The API answered ${route} with a shape this app does not recognise.`);
  }
  return parsed.data;
}

/* ------------------------------------------------------------------ deck */

export async function candidates(cursor?: string): Promise<Read<DatingCandidatePage>> {
  const params = new URLSearchParams({ limit: '10' });
  if (cursor !== undefined) params.set('cursor', cursor);
  return read(
    'GET /me/dating/candidates',
    `/me/dating/candidates?${params.toString()}`,
    DatingCandidatePageSchema,
  );
}

export async function swipeStatus(): Promise<Read<DatingSwipeStatus>> {
  return read('GET /me/dating/swipes', '/me/dating/swipes', DatingSwipeStatusSchema);
}

export async function wallet(): Promise<Read<WalletView>> {
  return read('GET /me/wallet', '/me/wallet', WalletViewSchema);
}

export async function spotlight(): Promise<Read<DatingSpotlightStatus>> {
  return read('GET /me/dating/spotlight', '/me/dating/spotlight', DatingSpotlightStatusSchema);
}

export async function discover(): Promise<Read<DatingDiscoverPage>> {
  return read('GET /me/dating/discover', '/me/dating/discover', DatingDiscoverPageSchema);
}

/* ------------------------------------------------------------------ Bee */

/**
 * `GET /me/dating/bee` — whether Bee is offered to this person (DATE-7,
 * TASK-105c). The API asks the `bee_pilot` experiment for the person reading
 * and records that exposure itself, whichever arm they are in (ADR-161 §2) —
 * so this is read only where an arm is drawn: the People deck and Bee's page.
 */
export async function beeHome(): Promise<Read<BeeHome>> {
  return read('GET /me/dating/bee', '/me/dating/bee', BeeHomeSchema);
}

/** `GET /me/dating/bee/proposals` — the first read of a UTC day draws them. */
export async function beeProposals(): Promise<Read<BeeProposalPage>> {
  return read('GET /me/dating/bee/proposals', '/me/dating/bee/proposals', BeeProposalPageSchema);
}

/** The Liked You grid. `query` is the basic filter form, already validated by the page. */
export async function likedYou(query: URLSearchParams): Promise<Read<DatingLikedYouPage>> {
  return read(
    'GET /me/dating/liked-you',
    `/me/dating/liked-you${query.size === 0 ? '' : `?${query.toString()}`}`,
    DatingLikedYouPageSchema,
  );
}

export async function filters(): Promise<Read<DatingFiltersView>> {
  return read('GET /me/dating/filters', '/me/dating/filters', DatingFiltersViewSchema);
}

/* --------------------------------------------------------------- matches */

export async function matches(cursor?: string): Promise<Read<DatingMatchPage>> {
  const params = new URLSearchParams({ limit: '30' });
  if (cursor !== undefined) params.set('cursor', cursor);
  return read(
    'GET /me/dating/matches',
    `/me/dating/matches?${params.toString()}`,
    DatingMatchPageSchema,
  );
}

export async function match(matchId: string): Promise<Read<DatingMatch>> {
  return read(
    'GET /me/dating/matches/:matchId',
    `/me/dating/matches/${encodeURIComponent(matchId)}`,
    DatingMatchSchema,
  );
}

/* ------------------------------------------------------------ visibility */

export async function visibility(): Promise<Read<DatingVisibility>> {
  return read('GET /me/dating/visibility', '/me/dating/visibility', DatingVisibilitySchema);
}

export async function travel(): Promise<Read<MyTravel>> {
  return read('GET /me/dating/travel', '/me/dating/travel', MyTravelSchema);
}

/** The catalogued destinations, enabled ones only — a disabled city cannot be chosen. */
export async function travelCities(): Promise<readonly TravelCity[]> {
  const list = await read('GET /geo/travel-cities', '/geo/travel-cities', TravelCityListSchema);
  if (list === null || isRefused(list)) return [];
  return list.items.filter((city) => city.enabled);
}

/**
 * `snooze_statuses` as `key → label`, for the Away status a match shows and the
 * snooze picker. The catalogue ships empty, so an empty map is ordinary and a
 * key it misses renders as nothing rather than as the key.
 */
export async function snoozeStatusLabels(): Promise<ReadonlyMap<string, string>> {
  const items: readonly CatalogItem[] = await catalogItems('snooze_statuses');
  return new Map(
    items.filter((item) => item.status === 'active').map((item) => [item.key, item.label]),
  );
}

/* ---------------------------------------------------------- verification */

export async function myVerification(): Promise<Read<MyVerification>> {
  return read('GET /me/verification', '/me/verification', MyVerificationSchema);
}

/**
 * TASK-094b · `VER-2` — the organizer verification requests this account
 * filed about itself (P70), newest first. Beside `myVerification` because the
 * two are one page's reads, and a person's standing is the same `read()`.
 */
export async function myOrganizerVerifications(): Promise<Read<OrganizerVerification[]>> {
  return read(
    'GET /me/verification/organizer',
    '/me/verification/organizer',
    OrganizerVerificationListSchema,
  );
}

/* ------------------------------------------------------------ share date */

/** The live share of a Date Event, or `null`. Never the link: only its hash is stored. */
export async function dateShare(eventId: string): Promise<Read<DateShare>> {
  return read(
    'GET /events/:eventId/share-date',
    `/events/${encodeURIComponent(eventId)}/share-date`,
    DateShareSchema,
  );
}

/* ----------------------------------------------------------------- cards */

/**
 * The people a page shows, hydrated for a card: the public profile (only what
 * survives the privacy rules — `GET /profiles/:id`) and the first approved
 * photo of their gallery.
 *
 * Candidate, Discover and match rows carry **ids only** (the P65 shape), and
 * there is no batch profile read (PRD §12, P30's gap), so a page resolves the
 * handful it draws concurrently. A person whose profile will not resolve
 * (blocked since, deleted, restricted) is left out rather than drawn blank.
 */
export async function personCards(
  people: readonly {
    readonly userId: string;
    readonly distanceKm?: number | null;
    readonly relaxed?: boolean;
  }[],
): Promise<readonly PersonCard[]> {
  const cards = await Promise.all(
    people.map(async (person): Promise<PersonCard | null> => {
      const [view, media] = await Promise.all([
        profile(person.userId),
        profileMedia(person.userId),
      ]);
      if (view === null) return null;
      const photo = media
        .filter((item) => item.kind === 'image' && item.status === 'approved')
        .flatMap((item) => {
          const image = toResolvedImage(item);
          return image === undefined ? [] : [{ mediaId: item.id, image }];
        })
        .at(0);
      const openingMoves = view.fields.find((entry) => entry.fieldKey === 'opening_moves')?.value;
      return {
        userId: person.userId,
        name: view.displayName,
        bio: view.bio,
        badges: view.badges.map((badge) => badge.label),
        verified: view.badges.some((badge) =>
          ['photo_verified', 'id_verified'].includes(badge.badgeKey),
        ),
        photo:
          photo === undefined
            ? null
            : {
                mediaId: photo.mediaId,
                url: photo.image.url,
                srcSet: photo.image.srcSet,
                sensitive: photo.image.sensitive,
                previewUrl: photo.image.previewUrl,
              },
        distanceKm: person.distanceKm ?? null,
        relaxed: person.relaxed ?? false,
        openingMoves: openingMovesOf(openingMoves),
      };
    }),
  );
  return cards.filter((card): card is PersonCard => card !== null);
}

/** `opening_moves` answers (`{prompt, message}` pairs), or none when the value is not that shape. */
function openingMovesOf(value: unknown): PersonCard['openingMoves'] {
  const parsed = z.array(OpeningMoveSchema).safeParse(value);
  return parsed.success ? parsed.data : [];
}
