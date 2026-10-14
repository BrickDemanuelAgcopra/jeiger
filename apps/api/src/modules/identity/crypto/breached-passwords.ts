/**
 * Has this password appeared in a known breach? (ASVS 4.0.3 2.1.7, PRD §12
 * q180, TASK-109a2.)
 *
 * **Decided (owner, 2026-10-14):** the Have I Been Pwned range API, by
 * k-anonymity, failing open.
 *
 * - **k-anonymity.** The password's SHA-1 is computed here; only its first five
 *   hex characters leave JEIGER (`GET /range/<prefix>`), and the suffix is
 *   matched against the answer locally. `Add-Padding: true` makes every answer
 *   the same size, so even the response length says nothing about the prefix.
 * - **Failing open.** A lookup that errors, times out or answers anything but
 *   200 is `null` — unknown — and the caller accepts the password. Refusing
 *   instead would make somebody else's outage an outage of registration and
 *   password reset here. Each failure is logged so a long one is visible.
 * - **Off unless configured.** `PWNED_PASSWORDS_URL` is unset locally, in CI
 *   and in every test, so nothing sends even a prefix off a developer's machine;
 *   the chart sets it for staging and prod.
 */

import { createHash } from 'node:crypto';

import { Injectable, Logger } from '@nestjs/common';

import { EnvService } from '../../../env/env.service.js';

/** Long enough for a healthy lookup, short enough that a slow one is not a slow sign-up. */
export const BREACH_LOOKUP_TIMEOUT_MS = 2_000;

/** The injection token `PasswordHasher` takes the check by. */
export const BREACHED_PASSWORD_CHECK = Symbol('BREACHED_PASSWORD_CHECK');

/** The port `PasswordHasher` depends on, so a unit test supplies an answer. */
export interface BreachedPasswordCheck {
  /** `true` breached, `false` not found, `null` the lookup could not answer. */
  isBreached(password: string): Promise<boolean | null>;
}

/** Whether a range answer (`SUFFIX:COUNT` per line) names this suffix with a count above zero. */
export function rangeNamesSuffix(body: string, suffix: string): boolean {
  for (const line of body.split('\n')) {
    const [candidate, count] = line.trim().split(':');
    // Padding lines carry a count of 0 (`Add-Padding: true`); they are not hits.
    if (candidate?.toUpperCase() === suffix && Number(count) > 0) return true;
  }
  return false;
}

@Injectable()
export class PwnedPasswordsChecker implements BreachedPasswordCheck {
  private readonly logger = new Logger(PwnedPasswordsChecker.name);
  private readonly baseUrl: string | undefined;

  constructor(env: EnvService) {
    this.baseUrl = env.optional('PWNED_PASSWORDS_URL')?.replace(/\/+$/u, '');
  }

  async isBreached(password: string): Promise<boolean | null> {
    if (this.baseUrl === undefined) return null;

    const digest = createHash('sha1').update(password, 'utf8').digest('hex').toUpperCase();
    const prefix = digest.slice(0, 5);
    const suffix = digest.slice(5);

    try {
      const response = await fetch(`${this.baseUrl}/range/${prefix}`, {
        headers: { 'Add-Padding': 'true', 'User-Agent': 'jeiger-api' },
        signal: AbortSignal.timeout(BREACH_LOOKUP_TIMEOUT_MS),
      });
      if (response.status !== 200) {
        this.logger.warn(`Breached-password lookup answered ${String(response.status)}; accepted.`);
        return null;
      }
      return rangeNamesSuffix(await response.text(), suffix);
    } catch (error) {
      this.logger.warn(
        `Breached-password lookup failed (${error instanceof Error ? error.name : 'unknown'}); accepted.`,
      );
      return null;
    }
  }
}
