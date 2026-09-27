/**
 * "What does the dating engine need to know about these people?" —
 * `DATING_PROFILES` (P65 · `DATE-2`; PDD §10; ADR-073 §2).
 *
 * The candidate document `modules/dating` builds for `people_index` is made of
 * this module's rows: `profiles` (Date Mode, display name, home location, the
 * last write), `profile_field_values` (the answers a filter reads) and
 * `user_badges` (verification). CLAUDE.md forbids the dating module to read
 * any of the three, so this is the seam — the `PROFILE_ATTRIBUTES` shape,
 * widened to what a *document* rather than an *aggregate* needs, and still
 * carrying nothing the engine does not filter or rank on: no bio, no prompts,
 * no photos.
 *
 * ## Visibility is applied here, not by the caller
 *
 * An answer enters a candidate's facts only when its owner made it **public**
 * — with two exceptions, both filter *inputs* rather than displayed values,
 * named once in `@jeiger/contracts` (`PEOPLE_FILTER_INPUT_FIELD_KEYS`): the
 * birthdate, because the age gate is enforced server-side and a person cannot
 * opt out of being an adult; and `who_i_want_to_date`, because the candidate's
 * own seeking answer is what the mutual-fit filter compares the viewer against.
 * A `matches`-only or hidden answer to anything else is absent, so nobody can
 * learn it by filtering on it. PRD §12 q366.
 *
 * `viewerFactsOf` is the other direction — the viewer's *own* answers whatever
 * their visibility, because a person querying with their own profile is
 * reading their own profile — and it is deliberately the five facts a query
 * needs and not a profile.
 *
 * ## It throws
 *
 * Unlike `PROFILE_ATTRIBUTES`, which is advisory and answers an empty map on
 * failure, a document built from a failed read would be a candidate with no
 * age and no location — indexed as matching nothing, or worse, as matching
 * everything. The indexer lets a load failure out so the message is
 * redelivered (`SearchCdcConsumer`), and the engine turns it into a 503.
 */

import type { ProfileFieldType } from '@jeiger/contracts';

/** One answer the engine may read, already visibility-filtered. */
export interface DatingProfileAnswer {
  readonly key: string;
  readonly type: ProfileFieldType;
  /** `value_json` as stored: a date string, a number, or option keys. */
  readonly value: unknown;
}

export interface DatingProfileFacts {
  readonly userId: string;
  readonly displayName: string | null;
  readonly datingEnabled: boolean;
  readonly createdAt: string;
  /** Milliseconds since the epoch of the profile row's last write. */
  readonly updatedAtMs: number;
  /**
   * Where the dater is placed: the Travel Mode destination's centroid while
   * travelling to a city the catalogue offers (P70), else the home location's,
   * or `null` with neither.
   */
  readonly location: {
    readonly lat: number;
    readonly lon: number;
    readonly locationId: string;
  } | null;
  /** ISO alpha-2 above the home location, or `null`. */
  readonly country: string | null;
  /** Public answers to filterable, active fields, plus the two filter inputs. */
  readonly answers: readonly DatingProfileAnswer[];
  /** Holds an active `photo_verified` or `id_verified` badge. */
  readonly verified: boolean;
}

export interface ViewerDatingFacts {
  readonly userId: string;
  readonly datingEnabled: boolean;
  readonly ageYears: number | undefined;
  readonly gender: string | undefined;
  /** Option keys of the viewer's `who_i_want_to_date` answer. */
  readonly seeking: readonly string[];
  readonly interests: readonly string[];
  readonly languages: readonly string[];
  readonly location: { readonly lat: number; readonly lon: number } | null;
  readonly country: string | null;
  /**
   * P94j (PRD §12 q453): set when `datingEnabled` is false only because the
   * region requires a photo verification the viewer does not hold, so the
   * refusal can say so instead of "turn Date Mode on".
   */
  readonly requires?: 'photo_verification';
}

/**
 * What the first-move rule reads about one person (P67 · `DATE-4`).
 *
 * The three `MATCH_RULE_INPUT_FIELD_KEYS` answers **whatever their
 * visibility** — like the birthdate, they are rule inputs, never displayed;
 * `orientation` is a sensitive field and leaves this port only as the input
 * to a boolean decision that the dating module stores as "who moves first".
 * `openingMoves` is a count, never the text: the bypass asks whether one
 * exists, and the profile page is where it is read.
 */
export interface MatchProfileFacts {
  readonly userId: string;
  readonly datingEnabled: boolean;
  readonly gender: string | undefined;
  readonly orientations: readonly string[];
  readonly openingMoves: number;
  /** ISO alpha-2 above the home location, or `null`. */
  readonly country: string | null;
}

/** Where a request is: the edge's country and city (never the profile's home). */
export interface ViewerPlace {
  readonly country?: string | undefined;
  readonly city?: string | undefined;
}

export interface DatingProfiles {
  /** Facts keyed by user id; an id with no profile row is absent. Throws on failure. */
  candidateFactsOf(userIds: readonly string[]): Promise<ReadonlyMap<string, DatingProfileFacts>>;
  /** The first-move rule's inputs, keyed by user id; an id with no profile row is absent. Throws on failure. */
  matchFactsOf(userIds: readonly string[]): Promise<ReadonlyMap<string, MatchProfileFacts>>;
  /**
   * The viewer's own facts, or `null` when they have no profile row. Throws on failure.
   *
   * P75: given `place` — the request's country and city — `datingEnabled` is
   * **false** where the region makes a photo verification mandatory and the
   * viewer holds none (`DateModeVerificationRule`, `VER-1`). The mode hook
   * answers that for every Date Mode *feature key*; the deck, a like, Discover,
   * Liked You and Spotlight carry no key of their own and asked only this, so
   * a dater already in Date Mode when the region opted in could go on swiping
   * (found by the Phase 3 gate's journey). Omit `place` for a question that is
   * not the viewer acting (the filters view).
   */
  viewerFactsOf(userId: string, now?: Date, place?: ViewerPlace): Promise<ViewerDatingFacts | null>;
  /**
   * Ids of profiles with Date Mode on, ascending, after `cursor` — the
   * reindex walk. A page shorter than `size` is the end.
   */
  scanDatingEnabled(cursor: string | null, size: number): Promise<readonly string[]>;
}

export const DATING_PROFILES = Symbol.for('jeiger:profile:dating-profiles');
