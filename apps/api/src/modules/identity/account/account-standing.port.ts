/**
 * `ACCOUNT_STANDING` — whether an account id names somebody who can be reached
 * (TASK-170 · `EVT-6`, the #146 review).
 *
 * Another module that is handed an account id by a client — an organizer adding
 * a participant by account — has to know the id is a live account before it
 * writes it down, and `users` is this module's. So this is one more narrow port
 * beside `ACCOUNT_SIGNALS` and `ACCOUNT_CONTACTS`, built to the same rule: it
 * answers **a boolean**, never a row. A caller cannot tell "no such account"
 * from "suspended" from "pending deletion", because a caller that could would
 * eventually say which, and that is somebody else's account state.
 *
 * A token rather than the class, so a unit test supplies one line instead of a
 * database.
 */

export interface AccountStandingPort {
  /**
   * `true` only for an account that exists, is `active` and is not pending
   * deletion. Throws when `users` cannot be read — a caller deciding a write
   * must not read an outage as an answer either way.
   */
  isActive(userId: string): Promise<boolean>;
}

export const ACCOUNT_STANDING = Symbol.for('jeiger:identity:account-standing');
