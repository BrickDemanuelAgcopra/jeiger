/**
 * `ACCOUNT_CONTACTS` — an account's own **verified** email address and
 * language, for the one sender allowed to email accounts by id (P90d ·
 * TASK-090d; PRD §12 q731, q247).
 *
 * The notification engine sends email only to an address its caller supplies,
 * and no module may decrypt `users.email` — which is why every `{ userId }`
 * recipient has been push-and-inbox only (q247, still open for every other
 * family). The product owner decided on 2026-09-26 that **marketing
 * campaigns** reach accounts by email, and only they: so this port has exactly
 * one caller, `MarketingCampaignService`'s fan-out, and a second caller is a
 * decision q247 has not made.
 *
 * Closed like `CONTACT_VAULT`: a caller names accounts and gets back an
 * address **only when it is verified** (`AUTH-3`) and the account is
 * `active` — never a phone number, never a blind index, never an unverified
 * address somebody typed and never proved. An account it does not answer for
 * is simply absent from the map.
 *
 * The addresses it returns travel on the recipient of one notification trigger
 * (the same path every address-bearing trigger already takes) and are hashed
 * by the dispatcher for suppression; nothing stores them.
 */

export interface AccountContact {
  /** The verified address; absent from the map when there is none. */
  readonly email: string;
  /** `users.locale`, the ladder a template is looked up at; `null` when unset. */
  readonly locale: string | null;
}

export interface AccountContactsPort {
  /**
   * Verified addresses for the active accounts among `userIds`.
   *
   * Throws on a failed read: a fan-out that read an outage as "nobody has an
   * address" would send its page by push alone and never retry the email.
   */
  verifiedContactsOf(userIds: readonly string[]): Promise<ReadonlyMap<string, AccountContact>>;
}

export const ACCOUNT_CONTACTS = Symbol.for('jeiger:identity:account-contacts');
