/**
 * `ACCOUNT_EMAIL_PROOF` — whether an address someone typed is the account's
 * own **verified** address (TASK-254 · `BIZ-2`).
 *
 * A merchant who signed up with an address and proved it, then typed that same
 * address as their business contact, was mailed a second link to prove it
 * again — and an approval pressed before they clicked it was refused. Google
 * Business Profile and Yelp do not ask an owner to re-prove the address their
 * account already proved; neither should this.
 *
 * Built to `ACCOUNT_STANDING`'s rule: it answers **a boolean**, never a row or
 * an address. The address is compared by its blind index, so nothing is
 * decrypted and a caller learns nothing it did not already type.
 */

export interface AccountEmailProofPort {
  /**
   * `true` only when the account is active, not pending deletion, has a
   * verified address, and `email` is that address (compared as the blind index
   * normalises it). Throws when `users` cannot be read.
   */
  isVerifiedEmailOf(userId: string, email: string): Promise<boolean>;
}

export const ACCOUNT_EMAIL_PROOF = Symbol.for('jeiger:identity:account-email-proof');
