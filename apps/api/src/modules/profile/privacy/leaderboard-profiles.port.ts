/**
 * What a leaderboard may say about a person — `RPS-7`'s seam into this
 * module (P64, ADR-072).
 *
 * Two answers, both batched and both about *people*, which is why they are
 * profile's to give and not the game's to read:
 *
 * - **`hiddenAmong`** — who must not be listed. The opt-out
 *   (`privacy.hideFromLeaderboard`) unioned with every
 *   `LeaderboardVisibilityRegistry` contributor (P71's Incognito). Only a
 *   decision hides: an account with no profile row yet has made none, is
 *   listed under the display-name fallback (which names nobody), and is told
 *   "not on this board yet" rather than "you chose not to appear".
 * - **`regionsOf`** — the ISO country of each account's home location, for
 *   the regional boards (PRD §12 q362). An account with no home location, or
 *   one whose location has no country above it, is absent from the map and
 *   appears on the global board only.
 *
 * A token rather than the class, so the game's unit test supplies two methods
 * instead of a repository — the `PROFILE_NAMES` argument. The consumer injects
 * it `@Optional()` and treats absence as "hide everyone": a process that has
 * the game module without this one must never publish a name.
 */

export interface LeaderboardProfilesPort {
  hiddenAmong(userIds: readonly string[]): Promise<ReadonlySet<string>>;
  regionsOf(userIds: readonly string[]): Promise<ReadonlyMap<string, string>>;
}

export const LEADERBOARD_PROFILES = Symbol.for('jeiger:profile:leaderboard-profiles');
