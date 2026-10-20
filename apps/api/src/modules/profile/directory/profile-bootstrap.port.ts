/**
 * "This account was just created; give it a profile row" (TASK-125, PRD §12
 * q678, q684).
 *
 * `POST /auth/register` writes `users.display_name` and, until this port, no
 * `profiles` row: rows were created lazily on the first profile edit. Every
 * surface that names a person reads `PROFILE_NAMES`, which reads
 * `profiles.display_name`, so a fresh account was "The organizer" in its own
 * invitations and `null` in a recommendation link (q678), and `/u/:userId` was
 * "Page not found" (q684).
 *
 * ## A port identity calls, not a domain event profile hears
 *
 * `user.registered` deliberately carries no display name, because the bus is
 * persisted (`identity.events.ts`). The name is in identity's hands at the
 * moment the account commits, so identity hands it to this port then, and
 * `modules/profile` still never reads `users`.
 *
 * Idempotent: an account that already has a row keeps it untouched, name and
 * privacy included.
 */

export const PROFILE_BOOTSTRAP = Symbol.for('jeiger:profile:bootstrap');

export interface ProfileBootstrapPort {
  /**
   * Create the account's row with the name it registered with and
   * `NEW_ACCOUNT_PROFILE_PRIVACY`, unless a row exists. `null` is a row with no
   * name, which still makes the profile page answer.
   */
  createFor(userId: string, displayName: string | null): Promise<void>;
}
