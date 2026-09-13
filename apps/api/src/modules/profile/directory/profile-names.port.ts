/**
 * "What is this account called?" — the one thing about a profile that other
 * modules keep needing and cannot read.
 *
 * `profiles.display_name` is `PROF-1`'s, and CLAUDE.md's module rule means
 * nobody else may select it. Almost everything that wants it wants it for the
 * same reason: a message *about* somebody has to name them. P42's
 * `events.join_request` says "{{requesterName}} asked to join {{groupName}}",
 * and the alternative — "Someone asked to join" — is a notification an
 * organizer cannot act on without opening the queue to find out who.
 *
 * Deliberately the narrowest thing that answers that:
 *
 * - **Names only.** Not the bio, not the photo, not the privacy settings, not
 *   a `ProfileView`. A caller that needs any of those is looking at a profile,
 *   which is a route, not a lookup.
 * - **Batched.** A member directory or a fan-out notification asks about
 *   twenty accounts at once, and twenty round trips for twenty strings is the
 *   shape a port exists to avoid.
 * - **No viewer.** This applies no privacy, because a display name is what
 *   every surface already shows beside every action somebody takes — it is the
 *   public half of a profile by construction. A caller must still not use it to
 *   assert that an account *exists*: an id with no profile row is simply
 *   absent from the map.
 *
 * A token rather than the class, so a unit test elsewhere supplies one method
 * instead of a repository — the argument `MESSAGING_POLICY` and
 * `PEOPLE_DISCOVERY` each make.
 */

export interface ProfileNameLookup {
  /**
   * Display names for these accounts, keyed by user id.
   *
   * An account with no profile row, or one whose name is unset, is **absent
   * from the map** rather than present with a null: a caller then falls back to
   * whatever it wants to say instead, and cannot accidentally render "null".
   */
  displayNamesOf(userIds: readonly string[]): Promise<ReadonlyMap<string, string>>;
}

export const PROFILE_NAMES = Symbol.for('jeiger:profile:names');
