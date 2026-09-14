/**
 * "What may be said about these people, in aggregate?" — `PROFILE_ATTRIBUTES`
 * (P48 · `RSVP-1`; feature map §14 "first-timers, shared interests, age/gender
 * insights"; ADR-056).
 *
 * An event's attendee insights count ages, genders and interests across the
 * people who said Yes. Those answers are `profile_field_values`, which only this
 * module may read, and each carries the visibility its owner chose. So the port
 * answers with **public answers only**: an answer shared with matches, or
 * hidden, is absent — it never becomes a count, because a count over five people
 * in a room is a disclosure about somebody in it.
 *
 * Deliberately narrow, the `PROFILE_NAMES` argument:
 *
 * - **three facts**, the three §14 names, and never the birthdate itself — an
 *   age in whole years is all an aggregate needs;
 * - **batched**, because an attendee list is fifty ids;
 * - **no aggregation here.** The minimum cohort is `rsvp.insights_min_cohort`,
 *   an RSVP rule; this port supplies raw public answers and the caller is the
 *   one that must suppress. Its tests prove it does.
 *
 * `ownInterestsOf` is the viewer's *own* interests whatever their visibility:
 * a person comparing themselves with a room is reading their own profile.
 */

export interface PublicProfileAttributes {
  /** Whole years, from a public birthdate. */
  readonly ageYears?: number;
  /** The catalogue key of a public gender answer. */
  readonly gender?: string;
  /** Catalogue keys from a public `interests` answer; empty otherwise. */
  readonly interests: readonly string[];
}

export interface ProfileAttributeLookup {
  /**
   * Public attributes keyed by user id. An account with no public answer to any
   * of the three is absent from the map.
   */
  publicAttributesOf(
    userIds: readonly string[],
    now?: Date,
  ): Promise<ReadonlyMap<string, PublicProfileAttributes>>;
  /** This account's own interest keys, whatever their visibility. */
  ownInterestsOf(userId: string): Promise<readonly string[]>;
}

export const PROFILE_ATTRIBUTES = Symbol.for('jeiger:profile:attributes');
