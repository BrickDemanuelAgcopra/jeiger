/**
 * The dating surface, as the phone reads and writes it — `DATE-1`…`DATE-7`,
 * feature map §15 (P73 · TASK-073; the web twin is `apps/web/src/lib/server/dating.ts`).
 *
 * ## Every answer is parsed, never cast
 *
 * These routes carry decisions a screen draws as controls — whether Backtrack
 * may be pressed, who writes first, whether Liked You is blurred. On a phone a
 * shape this app does not recognise inside a recycled list cell is a red
 * screen, so each response goes through its contracts schema and a mismatch is
 * an `ApiError` the screen shows as a sentence.
 *
 * ## A refusal is a section, not an error
 *
 * A read the API refuses on the `can()` pipeline or a dating rule comes back as
 * a `Refused` carrying the step (`mode`, `flag`, `plan`…), so a screen can say
 * "turn Date Mode on" or draw the upgrade notice. A 404/400 is `null` — the
 * section is missing. Anything else is thrown. Writes throw `ApiError`, and
 * `refusalOf` turns one into the same `{ code, message, resetsAt }` a screen
 * branches on — on the step, never on the wording.
 *
 * ## No `can()` before a write
 *
 * Every gated route carries `@Requires()` on the API and the spending routes
 * ask the wallet, which asks `can()`. Asking first would be a second request
 * that could only agree or be stale; the peeked decisions the reads carry
 * (`backtrack.allowed`, `extend.allowed`, the blurred page's `reason`) are what
 * a screen uses to draw an upgrade notice *instead* of a control.
 */

import {
  DatingAdvancedFiltersSchema,
  DatingBacktrackResultSchema,
  DatingBasicFiltersSchema,
  DatingCandidatePageSchema,
  DatingDiscoverPageSchema,
  DatingFiltersViewSchema,
  DatingLikedYouPageSchema,
  DatingMatchPageSchema,
  DatingMatchSchema,
  DatingNoteRequestSchema,
  DatingSignalResultSchema,
  DatingSpotlightResultSchema,
  DatingSpotlightStatusSchema,
  DatingSuperSwipeRequestSchema,
  DatingSwipeRequestSchema,
  DatingSwipeResultSchema,
  DatingSwipeStatusSchema,
  DatingUnmatchRequestSchema,
  DatingUnmatchResultSchema,
  DatingVisibilitySchema,
  EventDraftSchema,
  EventDraftWriteSchema,
  MediaViewSchema,
  MyTravelSchema,
  OpeningMoveSchema,
  ProfilePreviewSchema,
  resetsAtOf,
  SnoozeInputSchema,
  TravelCityListSchema,
  TravelSetSchema,
  WalletViewSchema,
  type DatingAdvancedFilters,
  type DatingBacktrackResult,
  type DatingBasicFilters,
  type DatingCandidatePage,
  type DatingDiscoverPage,
  type DatingFiltersView,
  type DatingLikedYouPage,
  type DatingLikedYouQuery,
  type DatingMatch,
  type DatingMatchPage,
  type DatingSignalResult,
  type DatingSpotlightResult,
  type DatingSpotlightStatus,
  type DatingSwipeResult,
  type DatingSwipeStatus,
  type DatingUnmatchRequest,
  type DatingUnmatchResult,
  type DatingVisibility,
  type EventDraft,
  type MediaView,
  type MyTravel,
  type OpeningMove,
  type SnoozeInput,
  type SwipeAction,
  type TravelCity,
  type WalletView,
} from '@jeiger/contracts';
import { z } from 'zod';

import { ApiError, api, apiVoid, NetworkError, query } from './client';

/* ---------------------------------------------------------------- shapes */

/** A read the API refused on the `can()` pipeline or a dating rule. */
export interface Refused {
  readonly refused: true;
  readonly status: number;
  /** `can()`'s step (`mode`, `flag`, `plan`…) or the dating rule's own reason. */
  readonly reason: string | undefined;
  readonly message: string;
}

export type Read<T> = T | Refused | null;

export function isRefused<T>(value: Read<T>): value is Refused {
  return typeof value === 'object' && value !== null && 'refused' in value;
}

/** What a failed write tells a screen: the step or rule reason, the sentence, a quota's reset. */
export interface Refusal {
  /** `can()`'s step, the dating rule's own reason, or the envelope code. */
  readonly code: string;
  readonly message: string;
  readonly resetsAt: string | undefined;
}

export function refusalOf(caught: unknown, fallback: string): Refusal {
  if (caught instanceof ApiError) {
    return {
      code: caught.denyReason ?? caught.code,
      message: caught.message.length > 0 ? caught.message : fallback,
      resetsAt: resetsAtOf(caught.envelope.details),
    };
  }
  if (caught instanceof NetworkError) {
    return { code: 'network', message: caught.message, resetsAt: undefined };
  }
  return { code: 'unknown', message: fallback, resetsAt: undefined };
}

/**
 * One authenticated read, parsed, with the refusal statuses turned into a
 * value. A schema mismatch stays an `ApiError` (thrown by `api`).
 */
async function read<T>(path: string, schema: z.ZodType<T>): Promise<Read<T>> {
  try {
    return await api({ path }, schema);
  } catch (caught) {
    if (!(caught instanceof ApiError)) throw caught;
    if (caught.status === 404 || caught.status === 400) return null;
    if (caught.status === 403 || caught.status === 409 || caught.status === 503) {
      return {
        refused: true,
        status: caught.status,
        reason: caught.denyReason,
        message: caught.message,
      };
    }
    throw caught;
  }
}

const matchPath = (matchId: string, segment?: string): string =>
  `/me/dating/matches/${encodeURIComponent(matchId)}${segment === undefined ? '' : `/${segment}`}`;

/* ------------------------------------------------------------------ deck */

export async function candidates(cursor?: string): Promise<Read<DatingCandidatePage>> {
  return read(`/me/dating/candidates${query({ limit: 10, cursor })}`, DatingCandidatePageSchema);
}

export async function swipeStatus(): Promise<Read<DatingSwipeStatus>> {
  return read('/me/dating/swipes', DatingSwipeStatusSchema);
}

/** `POST /me/dating/swipes` — like (right) or pass (left). */
export async function swipe(targetId: string, action: SwipeAction): Promise<DatingSwipeResult> {
  const body = DatingSwipeRequestSchema.parse({ targetId, action });
  return api({ method: 'POST', path: '/me/dating/swipes', body }, DatingSwipeResultSchema);
}

/** `POST /me/dating/swipes/backtrack` — undo the last pass. */
export async function backtrack(): Promise<DatingBacktrackResult> {
  return api(
    { method: 'POST', path: '/me/dating/swipes/backtrack', body: {} },
    DatingBacktrackResultSchema,
  );
}

/** `POST /me/dating/superswipes` — a like carrying a SuperSwipe, spent from the wallet. */
export async function superSwipe(targetId: string): Promise<DatingSignalResult> {
  const body = DatingSuperSwipeRequestSchema.parse({ targetId });
  return api({ method: 'POST', path: '/me/dating/superswipes', body }, DatingSignalResultSchema);
}

/** `POST /me/dating/notes` — a like carrying a Note, spent from the wallet. */
export async function sendNote(targetId: string, text: string): Promise<DatingSignalResult> {
  const body = DatingNoteRequestSchema.parse({ targetId, text, anchor: null });
  return api({ method: 'POST', path: '/me/dating/notes', body }, DatingSignalResultSchema);
}

export async function spotlight(): Promise<Read<DatingSpotlightStatus>> {
  return read('/me/dating/spotlight', DatingSpotlightStatusSchema);
}

/** `POST /me/dating/spotlight` — one credit, one window (queued behind a running one). */
export async function startSpotlight(): Promise<DatingSpotlightResult> {
  return api(
    { method: 'POST', path: '/me/dating/spotlight', body: {} },
    DatingSpotlightResultSchema,
  );
}

export async function wallet(): Promise<Read<WalletView>> {
  return read('/me/wallet', WalletViewSchema);
}

/* ------------------------------------------------ discover, liked you */

export async function discover(): Promise<Read<DatingDiscoverPage>> {
  return read('/me/dating/discover', DatingDiscoverPageSchema);
}

/** The Liked You grid, with the basic filters as query parameters. */
export async function likedYou(
  options: Pick<DatingLikedYouQuery, 'minAge' | 'maxAge' | 'maxDistanceKm' | 'verifiedOnly'> = {},
): Promise<Read<DatingLikedYouPage>> {
  return read(`/me/dating/liked-you${query({ ...options })}`, DatingLikedYouPageSchema);
}

/* --------------------------------------------------------------- filters */

export async function filters(): Promise<Read<DatingFiltersView>> {
  return read('/me/dating/filters', DatingFiltersViewSchema);
}

/** `PUT /me/dating/filters` — never gated. */
export async function saveBasicFilters(input: DatingBasicFilters): Promise<void> {
  const body = DatingBasicFiltersSchema.parse(input);
  await api({ method: 'PUT', path: '/me/dating/filters', body }, z.unknown());
}

/** `PUT /me/dating/filters/advanced` — `@Requires('filters.advanced')`. */
export async function saveAdvancedFilters(input: DatingAdvancedFilters): Promise<void> {
  const advanced = DatingAdvancedFiltersSchema.parse(input);
  await api(
    { method: 'PUT', path: '/me/dating/filters/advanced', body: { filters: advanced } },
    z.unknown(),
  );
}

/* --------------------------------------------------------------- matches */

export async function matches(cursor?: string): Promise<Read<DatingMatchPage>> {
  return read(`/me/dating/matches${query({ limit: 30, cursor })}`, DatingMatchPageSchema);
}

export async function match(matchId: string): Promise<Read<DatingMatch>> {
  return read(matchPath(matchId), DatingMatchSchema);
}

/** `POST …/extend` — `@Requires('dating.extend')`. */
export async function extendMatch(matchId: string): Promise<DatingMatch> {
  return api({ method: 'POST', path: matchPath(matchId, 'extend'), body: {} }, DatingMatchSchema);
}

/** `POST …/rematch` — `@Requires('dating.rematch')`. */
export async function rematch(matchId: string): Promise<DatingMatch> {
  return api({ method: 'POST', path: matchPath(matchId, 'rematch'), body: {} }, DatingMatchSchema);
}

/** `POST …/unmatch`, optionally filing a report in the same act. */
export async function unmatch(
  matchId: string,
  input: DatingUnmatchRequest = {},
): Promise<DatingUnmatchResult> {
  const body = DatingUnmatchRequestSchema.parse(input);
  return api(
    { method: 'POST', path: matchPath(matchId, 'unmatch'), body },
    DatingUnmatchResultSchema,
  );
}

/** `POST …/verification-request` — "ask to verify" (P70, once per match). */
export async function askToVerify(matchId: string): Promise<void> {
  await api(
    { method: 'POST', path: matchPath(matchId, 'verification-request'), body: {} },
    z.unknown(),
  );
}

/** Suggest a Date (P69 · `DATE-6`): a Date Event draft seeded from the match. */
export async function suggestDate(matchId: string): Promise<EventDraft> {
  const body = EventDraftWriteSchema.parse({ type: 'date', matchId });
  return api({ method: 'POST', path: '/events/drafts', body }, EventDraftSchema);
}

/**
 * The report reasons catalogued for a person (`TS-1`), for the unmatch sheet.
 * **Ships empty** (the web's note): an empty list means the sheet offers the
 * free-text note alone. A failed read is the same empty list — reporting is
 * optional here, and unmatching must not wait on it.
 */
export async function userReportReasons(): Promise<readonly { key: string; label: string }[]> {
  try {
    const { items } = await api(
      { path: '/report-reasons?entityType=user' },
      z.object({ items: z.array(z.looseObject({ key: z.string(), label: z.string() })) }).loose(),
    );
    return items.map((item) => ({ key: item.key, label: item.label }));
  } catch {
    return [];
  }
}

/* ------------------------------------------ snooze, incognito, travel */

export async function visibility(): Promise<Read<DatingVisibility>> {
  return read('/me/dating/visibility', DatingVisibilitySchema);
}

/** `PUT /me/dating/snooze` — one of the offered durations; `null` is indefinite. */
export async function snooze(input: SnoozeInput): Promise<DatingVisibility> {
  const body = SnoozeInputSchema.parse(input);
  return api({ method: 'PUT', path: '/me/dating/snooze', body }, DatingVisibilitySchema);
}

/** `DELETE /me/dating/snooze` — waking is never gated. */
export async function wake(): Promise<DatingVisibility> {
  return api({ method: 'DELETE', path: '/me/dating/snooze' }, DatingVisibilitySchema);
}

/** `PUT`/`DELETE /me/dating/incognito` — on is `@Requires('dating.incognito')`, off never gated. */
export async function setIncognito(on: boolean): Promise<DatingVisibility> {
  return api(
    on
      ? { method: 'PUT', path: '/me/dating/incognito', body: {} }
      : { method: 'DELETE', path: '/me/dating/incognito' },
    DatingVisibilitySchema,
  );
}

export async function travel(): Promise<Read<MyTravel>> {
  return read('/me/dating/travel', MyTravelSchema);
}

/** The catalogued destinations, enabled ones only — a disabled city cannot be chosen. */
export async function travelCities(): Promise<readonly TravelCity[]> {
  const list = await read('/geo/travel-cities', TravelCityListSchema);
  if (list === null || isRefused(list)) return [];
  return list.items.filter((city) => city.enabled);
}

/** `PUT /me/dating/travel` — `@Requires('geo.travel_mode')`. */
export async function startTravel(locationId: string): Promise<MyTravel> {
  const body = TravelSetSchema.parse({ locationId });
  return api({ method: 'PUT', path: '/me/dating/travel', body }, MyTravelSchema);
}

/** `DELETE /me/dating/travel` — coming home is never gated. */
export async function endTravel(): Promise<void> {
  await apiVoid({ method: 'DELETE', path: '/me/dating/travel' });
}

/* ----------------------------------------------------------------- cards */

/**
 * One person as a dating card draws them — the public profile (only what
 * survives the privacy rules) and the first approved photo. The web's
 * `PersonCard`, minus `srcSet`: a phone picks one variant for its width.
 */
export interface PersonCard {
  readonly userId: string;
  readonly name: string | null;
  readonly bio: string | null;
  readonly badges: readonly string[];
  readonly verified: boolean;
  readonly photoUrl: string | null;
  readonly distanceKm: number | null;
  readonly relaxed: boolean;
  readonly openingMoves: readonly OpeningMove[];
}

/** The badge keys that mean "verified" — the P65 index reads the same pair. */
const VERIFIED_BADGES: ReadonlySet<string> = new Set(['photo_verified', 'id_verified']);

/** The largest image rung this card needs, with somewhere to fetch it from. */
export function photoUrlOf(media: readonly MediaView[]): string | null {
  for (const item of media) {
    if (item.kind !== 'image' || item.status !== 'approved') continue;
    for (const rung of ['medium', 'large', 'small', 'thumb'] as const) {
      const variant = item.variants[rung];
      const url = variant?.url ?? variant?.signedUrl;
      if (url !== undefined) return url;
    }
  }
  return null;
}

/**
 * The people a screen shows, hydrated. Candidate, Discover and match rows
 * carry **ids only** (P65) and there is no batch profile read, so the handful a
 * screen draws are resolved concurrently. Somebody whose profile will not
 * resolve (blocked since, deleted, restricted) is left out rather than drawn
 * blank — the web's rule.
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
        api({ path: `/profiles/${encodeURIComponent(person.userId)}` }, ProfilePreviewSchema).catch(
          () => null,
        ),
        api(
          { path: `/galleries/profile/${encodeURIComponent(person.userId)}?order=position` },
          z.array(MediaViewSchema),
        ).catch(() => [] as MediaView[]),
      ]);
      if (view === null) return null;
      const moves = z
        .array(OpeningMoveSchema)
        .safeParse(view.fields.find((entry) => entry.fieldKey === 'opening_moves')?.value);
      return {
        userId: person.userId,
        name: view.displayName,
        bio: view.bio,
        badges: view.badges.map((badge) => badge.label),
        verified: view.badges.some((badge) => VERIFIED_BADGES.has(badge.badgeKey)),
        photoUrl: photoUrlOf(media),
        distanceKm: person.distanceKm ?? null,
        relaxed: person.relaxed ?? false,
        openingMoves: moves.success ? moves.data : [],
      };
    }),
  );
  return cards.filter((card): card is PersonCard => card !== null);
}
