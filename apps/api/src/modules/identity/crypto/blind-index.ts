/**
 * Deterministic blind indexes, and the normalisation they depend on.
 *
 * `PiiCipher` makes the email column unreadable, which also makes it
 * unsearchable — AES-GCM is randomised, so "log in as this address" cannot be a
 * `WHERE email_encrypted = $1`. The blind index is the answer: a keyed hash of
 * the *normalised* value, stored in its own column with a UNIQUE constraint.
 *
 * Three properties matter and each shapes the code below.
 *
 *  - **Keyed, not plain.** `HMAC-SHA256(indexKey, value)`, never
 *    `sha256(value)`. An unkeyed hash of an email address is reversible by
 *    anyone with a wordlist and a weekend; the space of real addresses is far
 *    too small for a bare digest to protect anything. The key is a subkey
 *    derived for this purpose alone, so it cannot decrypt the column it
 *    indexes.
 *  - **Deterministic, and therefore leaky by design.** Two rows with the same
 *    index hold the same address. That is exactly what makes the UNIQUE
 *    constraint work, and the trade-off is accepted knowingly: without it a
 *    duplicate account per address becomes undetectable.
 *  - **Normalised once, in one place.** `Alice@Example.com ` and
 *    `alice@example.com` are the same account, so they must produce the same
 *    index — and if two call sites normalise differently, one of them creates
 *    an account nobody can log into. Hence `normaliseEmail` and
 *    `normalisePhone` live here rather than at the call sites.
 */

import { createHmac, timingSafeEqual } from 'node:crypto';

import { Injectable } from '@nestjs/common';

import { KeyMaterial } from './key-material.js';

/**
 * Normalise an email address for indexing.
 *
 * Trim, then lower-case. Deliberately *nothing else*: no dot-stripping, no
 * `+tag` removal. Those are one provider's local-part rules, RFC 5321 says the
 * local part is the receiving server's business, and applying Gmail's
 * conventions to every domain would merge two genuinely different accounts at
 * a provider that treats dots as significant. Lower-casing the domain is
 * unambiguously correct; lower-casing the local part is technically a
 * narrowing, and it is the one every mail provider in practice implements —
 * accepting it is what stops `Alice@` and `alice@` becoming two accounts.
 */
export function normaliseEmail(email: string): string {
  return email.trim().toLowerCase();
}

/**
 * Normalise a phone number for indexing.
 *
 * E.164: a leading `+` and digits. Everything a person types around that —
 * spaces, dashes, brackets, a leading `00` — is stripped so that one number is
 * one row. P11 owns the phone flow proper and will validate the number against
 * a country before it ever reaches here; this exists now so the column, the
 * index and the uniqueness rule all ship with the table rather than needing a
 * migration later.
 */
export function normalisePhone(phone: string): string {
  const digits = phone.replace(/[^\d+]/gu, '');
  const withoutInternationalPrefix = digits.startsWith('00') ? `+${digits.slice(2)}` : digits;
  return withoutInternationalPrefix.startsWith('+')
    ? withoutInternationalPrefix
    : `+${withoutInternationalPrefix}`;
}

@Injectable()
export class BlindIndex {
  constructor(private readonly keys: KeyMaterial) {}

  /** The index for an email address, as stored in `users.email_index`. */
  forEmail(email: string): string {
    return this.digest(`email:${normaliseEmail(email)}`);
  }

  /** The index for a phone number, as stored in `users.phone_index`. */
  forPhone(phone: string): string {
    return this.digest(`phone:${normalisePhone(phone)}`);
  }

  /**
   * Compare two indexes in constant time.
   *
   * Not needed for a database lookup — the index goes into a parameterised
   * `WHERE` — but it is needed wherever code compares an index it just computed
   * against one it loaded, and a `===` on a hex string leaks its prefix through
   * timing.
   */
  static equals(left: string, right: string): boolean {
    if (left.length !== right.length) return false;
    return timingSafeEqual(Buffer.from(left, 'utf8'), Buffer.from(right, 'utf8'));
  }

  /**
   * The value is prefixed with its kind before hashing, so an email address and
   * a phone number that somehow normalised to the same string still produce
   * different indexes — and so a value can never be moved between the two
   * columns, the same reasoning as `PiiCipher`'s AAD.
   */
  private digest(labelled: string): string {
    return createHmac('sha256', this.keys.blindIndex).update(labelled, 'utf8').digest('hex');
  }
}
