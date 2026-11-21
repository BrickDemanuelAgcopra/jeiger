/**
 * Argon2id password hashing (CLAUDE.md, Auth: "Argon2id passwords").
 *
 * Three things this file is careful about.
 *
 * **A miss costs the same as a hit.** `verify()` on a non-existent account
 * still hashes the supplied password against a stored dummy. Without that,
 * "unknown address" answers in microseconds and "wrong password" answers in
 * ~50ms, and the login endpoint becomes an account-existence oracle that no
 * amount of identical JSON in the response body can close.
 *
 * **Parameters travel with the hash.** Argon2's PHC string carries `m`, `t`,
 * `p` and the version, so raising the cost later does not invalidate a single
 * row: `needsRehash` compares a stored hash's parameters against the current
 * policy and the next successful login upgrades it in place.
 *
 * **The minimum length is a config row; the cost is not.** `security.
 * password_min_length` is a product rule an administrator tunes (PDD §21's
 * pattern). The Argon2 parameters are a security control and live in
 * `identity.constants.ts` — see the note there.
 */

import { hash, parseOptions, verify } from '@node-rs/argon2';
import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import {
  DISPLAY_NAME_REVEALS_PASSWORD_MESSAGE,
  PASSWORD_MAX_LENGTH,
  PASSWORD_MIN_LENGTH_FLOOR,
  displayNameRevealsPassword,
} from '@jeiger/contracts';

import { ConfigStore } from '../../config/config-store.service.js';
import { BREACHED_PASSWORD_CHECK, type BreachedPasswordCheck } from './breached-passwords.js';
import {
  ARGON2_ALGORITHM_ID,
  ARGON2_PARAMETERS,
  ARGON2_VERSION_ID,
} from '../identity.constants.js';

/** Raised when a password does not satisfy the configured policy. */
export class PasswordPolicyError extends Error {
  constructor(readonly minLength: number) {
    super(
      `Password must be between ${String(minLength)} and ${String(PASSWORD_MAX_LENGTH)} characters.`,
    );
    this.name = 'PasswordPolicyError';
  }
}

/**
 * The password is long enough and has appeared in a known breach (ASVS 2.1.7,
 * PRD §12 q180). A 400, like the length rule: the body is a password nobody
 * should use, and the person can choose another.
 */
export class BreachedPasswordError extends Error {
  constructor() {
    super('This password has appeared in a data breach. Please choose a different one.');
    this.name = 'BreachedPasswordError';
  }
}

/**
 * The display name would show the password to everyone who sees it (AUTH-1, owner
 * 2026-11-21: a suggested password landed in the name box on prod). A 400 on the
 * name, like the password rules.
 */
export class DisplayNameRevealsPasswordError extends Error {
  constructor() {
    super(DISPLAY_NAME_REVEALS_PASSWORD_MESSAGE);
    this.name = 'DisplayNameRevealsPasswordError';
  }
}

/** Refuse a registration whose display name contains its password. */
export function assertDisplayNameHidesPassword(
  displayName: string | null | undefined,
  password: string,
): void {
  if (displayNameRevealsPassword(displayName, password)) {
    throw new DisplayNameRevealsPasswordError();
  }
}

@Injectable()
export class PasswordHasher {
  private readonly logger = new Logger(PasswordHasher.name);

  /**
   * A hash of a random string, computed once, used to burn the same CPU on a
   * login for an address that does not exist. Its plaintext is never retained,
   * so it cannot accidentally become a valid credential.
   */
  private dummyHash?: Promise<string>;

  constructor(
    private readonly config: ConfigStore,
    // Optional so a root without the identity module's provider — and every
    // unit test that builds a hasher by hand — keeps the length rule alone.
    @Optional()
    @Inject(BREACHED_PASSWORD_CHECK)
    private readonly breached: BreachedPasswordCheck | null = null,
  ) {}

  /**
   * The effective minimum length: the configured value, but never below the
   * NIST floor the contract declares. A config row may tighten the policy and
   * may not weaken it — the schema enforces that too, and this is the second
   * line, because a row written before the schema tightened would still be
   * served.
   */
  async minimumLength(): Promise<number> {
    const configured = await this.config.get('security.password_min_length');
    return Math.max(configured, PASSWORD_MIN_LENGTH_FLOOR);
  }

  /** Check a password against the policy, throwing {@link PasswordPolicyError}. */
  async assertPolicy(password: string): Promise<void> {
    const minLength = await this.minimumLength();
    if (password.length < minLength || password.length > PASSWORD_MAX_LENGTH) {
      throw new PasswordPolicyError(minLength);
    }
    // Only `true` refuses: `null` (the lookup could not answer) is accepted —
    // the owner's fail-open decision, q180.
    if ((await this.breached?.isBreached(password)) === true) {
      throw new BreachedPasswordError();
    }
  }

  /** Hash a password that has already been checked against the policy. */
  async hash(password: string): Promise<string> {
    return hash(password, { ...ARGON2_PARAMETERS });
  }

  /** Check the policy and hash, which is what every caller actually wants. */
  async hashNew(password: string): Promise<string> {
    await this.assertPolicy(password);
    return this.hash(password);
  }

  /**
   * Verify a password against a stored hash.
   *
   * A malformed stored hash answers `false` rather than throwing: it is a
   * corrupt row, and the right outcome is a failed login the user can recover
   * from with a password reset, not a 500 on every attempt.
   */
  async verify(storedHash: string, password: string): Promise<boolean> {
    try {
      return await verify(storedHash, password);
    } catch (error) {
      this.logger.error(
        `stored password hash could not be parsed: ${
          error instanceof Error ? error.message : 'unknown error'
        }`,
      );
      return false;
    }
  }

  /**
   * Spend the same time as a real verification would, for an account that does
   * not exist. Always answers `false`.
   */
  async verifyAgainstDummy(password: string): Promise<false> {
    this.dummyHash ??= hash(randomPassword(), { ...ARGON2_PARAMETERS });
    await this.verify(await this.dummyHash, password);
    return false;
  }

  /**
   * True when a stored hash was produced with parameters that are no longer the
   * policy — a different algorithm, version, or any of the four cost knobs.
   *
   * A hash this cannot parse counts as needing a rehash: whatever it is, it is
   * not what this code produces.
   */
  needsRehash(storedHash: string): boolean {
    try {
      const options = parseOptions(storedHash);
      return (
        (options.algorithm as number) !== ARGON2_ALGORITHM_ID ||
        (options.version as number) !== ARGON2_VERSION_ID ||
        options.memoryCost !== ARGON2_PARAMETERS.memoryCost ||
        options.timeCost !== ARGON2_PARAMETERS.timeCost ||
        options.parallelism !== ARGON2_PARAMETERS.parallelism ||
        options.outputLen !== ARGON2_PARAMETERS.outputLen
      );
    } catch {
      return true;
    }
  }
}

/** 32 random bytes as base64url — long enough that nothing can guess it. */
function randomPassword(): string {
  return Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('base64url');
}
