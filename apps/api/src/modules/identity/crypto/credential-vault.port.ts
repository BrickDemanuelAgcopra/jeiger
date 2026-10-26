/**
 * `CREDENTIAL_VAULT` — the one way a module outside `identity` may keep a
 * third-party credential it must use again later (`EVT-8`, `EVT-9`; CLAUDE.md
 * "PII column-encrypted", "No hardcoded secrets").
 *
 * P49's Zoom and Google Calendar connections act for a person after the
 * request that connected them is long gone — a meeting is moved when the event
 * is, a calendar is kept in step every night — so, unlike P18's Spotify
 * connection, their OAuth tokens have to be stored. A bearer token in a
 * plaintext column is a password in a plaintext column, so they are sealed
 * with the same AES-256-GCM envelope and key as `users.email`.
 *
 * **Closed over its columns**, for the reason `CONTACT_VAULT` is: the AAD is the
 * column, so a token sealed for `access_token` cannot be read back out of — or
 * written into — any other column, and a module that needs a new one comes back
 * here and adds it with a reason. **No blind index**: nothing is ever looked up
 * by a token.
 */

/** The columns this vault may seal. One per `PiiField` entry it is allowed to use. */
export type CredentialField =
  | 'event_integration_connections.access_token'
  | 'event_integration_connections.refresh_token'
  /** P91c: a provider's secret where no environment variable exists for it (ADR-120). */
  | 'integration_providers.credential'
  /** P91c: an outbound webhook's signing secret — sealed, not hashed, because every delivery signs with it. */
  | 'webhook_endpoints.secret'
  /** P101d: an organization's Conversion API key — sealed, because every report is verified with it. */
  | 'ad_conversion_keys.secret'
  /** TASK-177: a Canva connection's OAuth tokens (q1286), used again to export a design. */
  | 'canva_connections.access_token'
  | 'canva_connections.refresh_token'
  /** TASK-174: a Meetup guest's invitation-link token — sealed, not only hashed, because the hosts copy the link again (q1277). */
  | 'event_guests.invite_token';

export interface CredentialVault {
  /** `version || iv || tag || ciphertext`, for a `bytea` column. */
  seal(field: CredentialField, value: string): Buffer;
  /** Decrypt one stored value. Throws on a tampered or wrong-column envelope. */
  open(field: CredentialField, envelope: Buffer): string;
}

export const CREDENTIAL_VAULT = Symbol.for('jeiger:identity:credential-vault');
