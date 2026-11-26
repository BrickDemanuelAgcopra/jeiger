/**
 * Column-level encryption for PII (PDD §15, CLAUDE.md Security).
 *
 * **Why application-level and not pgcrypto.** With pgcrypto the key travels in
 * the SQL statement, which means it lands in `pg_stat_statements`, in the
 * server's own log when a statement is slow enough to be logged, and in the
 * memory of a process JEIGER does not control. Encrypting in the API means the
 * database server never sees a key or a plaintext, so a stolen backup, a
 * replica and a `SELECT *` by a support engineer all yield the same thing:
 * bytes.
 *
 * **The envelope.** `version(1) || iv(12) || tag(16) || ciphertext`, stored in a
 * `bytea`. The version byte is there from the first row so a future algorithm
 * change is a decode branch rather than an un-decryptable table.
 *
 * **AAD is the column's name.** `users.email` is authenticated alongside the
 * ciphertext but not stored, so a value lifted from one column and pasted into
 * another fails to decrypt rather than silently succeeding. It costs nothing
 * and it is what turns "someone can write to the database" from "someone can
 * swap two users' addresses" into "someone can corrupt a row".
 *
 * The one thing this file cannot do is answer "which user has this address?" —
 * AES-GCM is randomised, so the same address encrypts differently every time.
 * That is what `blind-index.ts` is for.
 */

import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

import { Injectable } from '@nestjs/common';

import { PII_ENVELOPE_VERSION, PII_IV_BYTES, PII_TAG_BYTES } from '../identity.constants.js';
import { KeyMaterial } from './key-material.js';

const ALGORITHM = 'aes-256-gcm';

/**
 * The column a ciphertext belongs to, used as additional authenticated data.
 *
 * A closed union rather than a free string: a typo would produce a value that
 * encrypts fine and can never be decrypted by the code that reads the column.
 */
export type PiiField =
  | 'users.email'
  | 'users.phone'
  /**
   * P12, `AUTH-4`. The one entry here that is not an identifier: a TOTP shared
   * secret is encrypted rather than hashed because the server has to recompute
   * codes from it, and it gets its own AAD so a secret can never be read back
   * out of — or written into — an address column.
   */
  | 'user_totp.secret'
  /** P12, `AUTH-6`. The identifier a support-recovery request claimed. */
  | 'data_requests.subject'
  /**
   * P30, `AUTH-3`. The address a change-of-email link will move the account
   * to, held on the token row until it is confirmed.
   *
   * Its own AAD rather than `users.email` precisely because it is *not* the
   * account's address yet: a ciphertext written here must not be readable as —
   * or writable into — the column that decides who can reset the password.
   */
  | 'user_tokens.payload'
  /**
   * P43, `EVT-6`. An event participant's contact details: somebody the
   * organizer typed in, who may have no account at all. Sealed through
   * `CONTACT_VAULT` rather than by `modules/event` holding this class, and each
   * has its own AAD so an invitee's address can never be read back out of — or
   * written into — `users.email`.
   */
  | 'event_participants.email'
  | 'event_participants.phone'
  /**
   * TASK-173, `RSVP-7`. A Meetup share-link guest's address, proved by an
   * email code (q1262): no account. Sealed through `CONTACT_VAULT`, with an
   * AAD of its own for the reason the participant columns give.
   */
  | 'event_guests.email'
  /**
   * P69, `DATE-6`. A Share Date trusted contact: somebody a dater named to be
   * sent the link, who has no reason to be an account. Sealed through
   * `CONTACT_VAULT`, with AADs of their own for the reason the participant
   * columns give.
   */
  | 'date_share_contacts.email'
  | 'date_share_contacts.phone'
  /**
   * P76, `HOME-5`. A gift's recipient when the sender addressed it by email
   * or phone rather than to an account. Sealed through `CONTACT_VAULT`, with
   * AADs of their own for the reason the participant columns give.
   */
  | 'gifts.recipient_email'
  | 'gifts.recipient_phone'
  /**
   * P81, `RST-1`. A reservation's and a waitlist party's contact details: the
   * number the guest gave for SMS updates and reminders (a walk-in at a kiosk
   * has no account), and the address a booking confirmation may go to. Sealed
   * through `CONTACT_VAULT`, with AADs of their own for the reason the
   * participant columns give.
   */
  | 'reservations.guest_phone'
  | 'reservations.guest_email'
  | 'waitlist_parties.guest_phone'
  /**
   * P97b, `RST-2`. The address a guest left a restaurant with their consent
   * (the Guest Manager's email capture), and the number a to-go order is
   * texted at. Sealed through `CONTACT_VAULT`, with AADs of their own for the
   * reason the participant columns give.
   */
  | 'restaurant_guests.email'
  | 'to_go_orders.guest_phone'
  /**
   * P99a, `AIP-1`. The number a caller rang the AI receptionist from (a person
   * who may never have agreed to be on JEIGER), and the number a business has
   * the receptionist transfer to — often somebody's own mobile. Sealed through
   * `CONTACT_VAULT`.
   */
  | 'receptionist_calls.caller_phone'
  | 'receptionist_settings.transfer_phone'
  /**
   * TASK-244i, `TRN-4`. The address a tournament captain typed to invite a
   * doubles partner who may have no account (PRD §12 q1366). Sealed through
   * `CONTACT_VAULT`, held only while the invitation stands.
   */
  | 'tournament_entry_members.email'
  /**
   * P49, `EVT-8`/`EVT-9`. A Zoom or Google Calendar OAuth token a person
   * connected, sealed through `CREDENTIAL_VAULT`. One AAD per token kind, so an
   * access token can never be replayed as a refresh token by moving bytes.
   */
  | 'event_integration_connections.access_token'
  | 'event_integration_connections.refresh_token'
  /**
   * P91c, `INT-1`. A catalogued provider's credential where its secret source is
   * `vault`, and an outbound webhook's signing secret — both through
   * `CREDENTIAL_VAULT`, both needed again in clear (to call the vendor, to sign
   * a delivery), so encrypted rather than hashed.
   */
  | 'integration_providers.credential'
  | 'webhook_endpoints.secret'
  /** P101d, `ADS-3`. A Conversion API key's secret, needed in clear to verify each report. */
  | 'ad_conversion_keys.secret'
  /**
   * TASK-177, `EVT-18`. A Canva connection's OAuth tokens (q1286), sealed
   * through `CREDENTIAL_VAULT`; one AAD per token kind, as for P49's.
   */
  | 'canva_connections.access_token'
  | 'canva_connections.refresh_token'
  /**
   * TASK-174, `NOT-3`. A Meetup guest's invitation-link token (q1277): its
   * SHA-256 is what matches, this copy is opened only to show the hosts the
   * same link again and to put it in a reminder. Sealed through
   * `CREDENTIAL_VAULT`.
   */
  | 'event_guests.invite_token';

/** Raised when a ciphertext cannot be authenticated. */
export class PiiDecryptionError extends Error {
  constructor(field: PiiField, reason: string) {
    super(`Could not decrypt ${field}: ${reason}`);
    this.name = 'PiiDecryptionError';
  }
}

@Injectable()
export class PiiCipher {
  constructor(private readonly keys: KeyMaterial) {}

  /** Encrypt one value for one column. */
  encrypt(field: PiiField, plaintext: string): Buffer {
    const iv = randomBytes(PII_IV_BYTES);
    const cipher = createCipheriv(ALGORITHM, this.keys.encryption, iv, {
      authTagLength: PII_TAG_BYTES,
    });
    cipher.setAAD(Buffer.from(field, 'utf8'));

    const body = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
    return Buffer.concat([Buffer.from([PII_ENVELOPE_VERSION]), iv, cipher.getAuthTag(), body]);
  }

  /**
   * Decrypt one value.
   *
   * Throws rather than returning `null` on a failure: a tampered or
   * wrong-column ciphertext is not a missing value, and a caller that treated
   * it as one would show a user's page with a blank email address instead of
   * reporting that something is badly wrong.
   */
  decrypt(field: PiiField, envelope: Buffer): string {
    if (envelope.length < 1 + PII_IV_BYTES + PII_TAG_BYTES) {
      throw new PiiDecryptionError(field, 'envelope is too short to contain an IV and a tag');
    }

    const version = envelope[0];
    if (version !== PII_ENVELOPE_VERSION) {
      throw new PiiDecryptionError(field, `unknown envelope version ${String(version)}`);
    }

    const iv = envelope.subarray(1, 1 + PII_IV_BYTES);
    const tag = envelope.subarray(1 + PII_IV_BYTES, 1 + PII_IV_BYTES + PII_TAG_BYTES);
    const body = envelope.subarray(1 + PII_IV_BYTES + PII_TAG_BYTES);

    const decipher = createDecipheriv(ALGORITHM, this.keys.encryption, iv, {
      authTagLength: PII_TAG_BYTES,
    });
    decipher.setAAD(Buffer.from(field, 'utf8'));
    decipher.setAuthTag(tag);

    try {
      return Buffer.concat([decipher.update(body), decipher.final()]).toString('utf8');
    } catch (error) {
      // GCM's own message ("Unsupported state or unable to authenticate data")
      // says nothing useful; the field and the fact of failure do.
      throw new PiiDecryptionError(
        field,
        error instanceof Error ? error.message : 'authentication failed',
      );
    }
  }

  /** Decrypt a nullable column without every call site writing the same guard. */
  decryptOptional(field: PiiField, envelope: Buffer | null): string | null {
    return envelope === null ? null : this.decrypt(field, envelope);
  }
}
