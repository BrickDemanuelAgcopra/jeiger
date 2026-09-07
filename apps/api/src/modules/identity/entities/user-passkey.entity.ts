/**
 * `user_passkeys` — one registered WebAuthn credential (`AUTH-4`).
 *
 * Nothing here is a secret. A passkey's private half never leaves the
 * authenticator, so the row holds a *public* key and a counter, and a database
 * disclosure yields no way to sign an assertion. That is the whole reason PRD
 * `AUTH-4` names passkeys alongside 2FA: there is no shared secret to steal, to
 * phish or to encrypt.
 *
 * **`credential_id` is UNIQUE across the table, not per user.** A WebAuthn
 * credential id is globally unique by construction, and an assertion arrives
 * carrying only that id — the discoverable-credential sign-in flow names no
 * account at all. So the id is how the account is *found*, and two rows sharing
 * one would make "who is signing in" ambiguous at the exact moment it must not
 * be.
 *
 * **`sign_count` is cloning detection.** An authenticator that reports a
 * counter is expected to increase it on every assertion; a value at or below
 * what we last saw means either a cloned credential or a broken authenticator,
 * and the assertion is refused. Many modern authenticators (Apple's, and most
 * passkeys generally) report a constant `0` — the check is therefore "a
 * non-zero counter must move", not "the counter must move".
 *
 * **`device_type` and `backed_up` are the biometric-fallback semantics.** They
 * come from the authenticator's own BE/BS flags:
 *
 * - `single_device` — the credential lives in one authenticator's secure
 *   element. A fingerprint on a laptop; it dies with the hardware.
 * - `multi_device` + `backed_up` — the platform has synced it into a keychain,
 *   so a replacement device gets it back.
 *
 * The distinction is not decoration: an account whose only way in is a
 * single-device passkey is one dropped phone away from being unrecoverable, so
 * `MfaService` refuses to leave an account in that state (`last_factor`), the
 * settings screen shows which kind each one is, and a user who has only that
 * keeps their password.
 *
 * `label` is user-facing and user-editable ("MacBook Touch ID"). The `aaguid`
 * is the authenticator *model* identifier, kept because it is what a support
 * agent uses to say "that is your YubiKey, not your phone" — and because the
 * FIDO MDS can turn it into a name, which P70's verification work may want.
 */

import { Column, CreateDateColumn, Entity, Index, PrimaryColumn } from 'typeorm';

/** Mirrors `PasskeySummarySchema.deviceType` in `@jeiger/contracts`. */
export const PASSKEY_DEVICE_TYPES = ['single_device', 'multi_device'] as const;
export type PasskeyDeviceType = (typeof PASSKEY_DEVICE_TYPES)[number];

/** How the authenticator is attached. `null` when the browser did not say. */
export const PASSKEY_ATTACHMENTS = ['platform', 'cross-platform'] as const;
export type PasskeyAttachment = (typeof PASSKEY_ATTACHMENTS)[number];

@Entity({ name: 'user_passkeys' })
@Index('user_passkeys_user_idx', ['userId'])
export class UserPasskey {
  @PrimaryColumn({ type: 'uuid', default: () => 'gen_random_uuid()' })
  id!: string;

  @Column({ name: 'user_id', type: 'uuid' })
  userId!: string;

  /** Base64url, as the browser sends it. UNIQUE — see the header. */
  @Index('user_passkeys_credential_id_key', { unique: true })
  @Column({ name: 'credential_id', type: 'text' })
  credentialId!: string;

  /** COSE-encoded public key. Not a secret; stored raw. */
  @Column({ name: 'public_key', type: 'bytea' })
  publicKey!: Buffer;

  /** Last signature counter seen. `0` from an authenticator that reports none. */
  @Column({ name: 'sign_count', type: 'bigint', default: 0 })
  signCount!: string;

  /** Authenticator model id, as 32 hex characters. All zeroes means "anonymous". */
  @Column({ type: 'text', nullable: true })
  aaguid!: string | null;

  @Column({ name: 'device_type', type: 'text' })
  deviceType!: PasskeyDeviceType;

  @Column({ name: 'backed_up', type: 'boolean', default: false })
  backedUp!: boolean;

  @Column({ type: 'text', nullable: true })
  attachment!: PasskeyAttachment | null;

  /** `usb`, `nfc`, `internal`, `hybrid`… Advisory; used to hint the next prompt. */
  @Column({ type: 'text', array: true, default: () => "'{}'::text[]" })
  transports!: string[];

  /** What the user calls it. Defaulted from the attachment at registration. */
  @Column({ type: 'text' })
  label!: string;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @Column({ name: 'last_used_at', type: 'timestamptz', nullable: true })
  lastUsedAt!: Date | null;
}
