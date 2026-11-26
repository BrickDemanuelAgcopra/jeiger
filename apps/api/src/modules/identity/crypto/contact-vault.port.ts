/**
 * `CONTACT_VAULT` — the one way a module outside `identity` may store somebody's
 * email address or phone number (`EVT-6`, CLAUDE.md "PII column-encrypted").
 *
 * `PiiCipher` has been deliberately unexported since P10, and P24's device
 * tokens and P19's business contact email each recorded why they are *not*
 * `PiiCipher` columns. An event participant is different on both counts: the
 * value is a person's own address or number, typed in by somebody else, for a
 * person who may never have agreed to be on JEIGER. That is the data CLAUDE.md
 * names as non-negotiable, so P43 needed encryption — and exporting the cipher
 * would hand every module a free choice of AAD, which is the one property that
 * stops a ciphertext being moved between columns.
 *
 * So the port is **closed over its fields**. A caller names a `ContactField`,
 * which is the column, and gets back an envelope and a blind index. It cannot
 * seal into `users.email`, it cannot open `user_totp.secret`, and a module that
 * needs a third column comes back here and adds it — with a reason.
 *
 * **The blind index is the same one `users.email_index` uses.** That is on
 * purpose: it is what lets P46 answer "is this invitee already a JEIGER
 * account?" without decrypting anything, and what lets an event refuse the
 * same address twice. It also means an index here is an account lookup key,
 * so it must never leave the database in a response — the event module's
 * presenters never select it.
 *
 * A token rather than the class, so a unit test supplies a four-line fake
 * instead of key material.
 */

/** The columns this vault may seal. One per `PiiField` entry it is allowed to use. */
export type ContactField =
  | 'event_participants.email'
  | 'event_participants.phone'
  // TASK-173 · a Meetup share-link guest's proved address (q1262).
  | 'event_guests.email'
  // P69 · Share Date's trusted contacts: typed in by a dater, never accounts.
  | 'date_share_contacts.email'
  | 'date_share_contacts.phone'
  // P76 · a gift addressed to an address or a number rather than an account.
  | 'gifts.recipient_email'
  | 'gifts.recipient_phone'
  // P81 · a reservation's and a waitlist party's contact: the guest's own, for SMS updates.
  | 'reservations.guest_phone'
  | 'reservations.guest_email'
  | 'waitlist_parties.guest_phone'
  // P97b · the address a guest left a restaurant (email capture), and a to-go order's number.
  | 'restaurant_guests.email'
  | 'to_go_orders.guest_phone'
  // P99a · the AI receptionist: who called, and the business's transfer number.
  | 'receptionist_calls.caller_phone'
  | 'receptionist_settings.transfer_phone'
  // TASK-244i · a tournament partner invited by email (q1366), until the invitation is answered.
  | 'tournament_entry_members.email';

/** What a sealed value is stored as. */
export interface SealedContact {
  /** `version || iv || tag || ciphertext`, for a `bytea` column. */
  readonly envelope: Buffer;
  /**
   * Keyed HMAC of the normalised value. Equal for equal addresses, so a unique
   * index can refuse a duplicate and a lookup can find an account.
   */
  readonly index: string;
}

export interface ContactVault {
  /** Encrypt an address or number for its column, and index it. */
  seal(field: ContactField, value: string): SealedContact;
  /**
   * Decrypt one stored value.
   *
   * Throws on a tampered or wrong-column envelope, for the reason `PiiCipher`
   * gives: a corrupted address is not a missing one.
   */
  open(field: ContactField, envelope: Buffer): string;
}

export const CONTACT_VAULT = Symbol.for('jeiger:identity:contact-vault');
