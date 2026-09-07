/**
 * Turnstile, hCaptcha and reCAPTCHA — one adapter, three endpoints.
 *
 * All three implement the same protocol: POST `secret` and `response` as form
 * data to a verification URL, receive `{"success": …, "error-codes": [...]}`.
 * Writing three near-identical classes would put the *shared* risk — the
 * timeout, the JSON parsing, the "did it actually say success" check — in three
 * places, so the vendor differences live in a table instead.
 *
 * Two of those differences matter:
 *
 * - **The field name for the token.** reCAPTCHA and Turnstile call it
 *   `response`; hCaptcha also accepts `response`, so one name serves all three.
 * - **reCAPTCHA v3 returns a score**, and `success: true` on its own means only
 *   "the token parsed". A score below the threshold is a bot that solved
 *   nothing. The threshold is a constant rather than a config row, for the
 *   reason the throttle buckets are: it is a security control, and 0.5 is
 *   Google's own documented default.
 *
 * **`fetch` with an explicit timeout.** Node's global `fetch` has none, so a
 * provider that accepts the connection and never answers would hold a
 * registration request open until the client gives up. `AbortSignal.timeout`
 * turns that into a refusal in a bounded time — and, because this fails closed,
 * into a refusal an operator sees rather than a hang they have to diagnose.
 */

import { Logger } from '@nestjs/common';
import type { CaptchaProviderName } from '@jeiger/contracts';

import type {
  CaptchaProvider,
  CaptchaVerdict,
  CaptchaVerification,
  SiteVerifyResponse,
} from './captcha.types.js';

/** Each vendor's published verification endpoint. */
export const SITEVERIFY_URLS: Readonly<Record<Exclude<CaptchaProviderName, 'none'>, string>> = {
  turnstile: 'https://challenges.cloudflare.com/turnstile/v0/siteverify',
  hcaptcha: 'https://api.hcaptcha.com/siteverify',
  recaptcha: 'https://www.google.com/recaptcha/api/siteverify',
};

/**
 * reCAPTCHA v3's pass mark.
 *
 * Google documents 0.5 as the default threshold for "likely a human". A v2
 * token has no score at all, and an absent score is treated as a pass — the
 * `success` flag is the whole verdict there.
 */
export const RECAPTCHA_MIN_SCORE = 0.5;

/** How long a verification may take before it is treated as a failure. */
export const SITEVERIFY_TIMEOUT_MS = 5_000;

/** The slice of `fetch` this adapter uses; the tests supply a two-line fake. */
export type FetchLike = (
  input: string,
  init: { method: string; body: URLSearchParams; signal: AbortSignal },
) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;

export class SiteVerifyCaptchaProvider implements CaptchaProvider {
  private readonly logger = new Logger(SiteVerifyCaptchaProvider.name);

  constructor(
    readonly name: Exclude<CaptchaProviderName, 'none'>,
    private readonly secret: string | undefined,
    private readonly fetchImpl: FetchLike = globalThis.fetch as unknown as FetchLike,
  ) {}

  isConfigured(): boolean {
    return this.secret !== undefined && this.secret.length > 0;
  }

  async verify(verification: CaptchaVerification): Promise<CaptchaVerdict> {
    if (this.secret === undefined) return { ok: false, errors: ['missing-secret'] };

    const body = new URLSearchParams({
      secret: this.secret,
      response: verification.token,
    });
    if (verification.remoteIp !== undefined) body.set('remoteip', verification.remoteIp);

    const response = await this.fetchImpl(SITEVERIFY_URLS[this.name], {
      method: 'POST',
      body,
      signal: AbortSignal.timeout(SITEVERIFY_TIMEOUT_MS),
    });

    if (!response.ok) {
      return { ok: false, errors: [`http-${response.status}`] };
    }

    const payload = (await response.json()) as SiteVerifyResponse;
    return this.judge(payload, verification.action);
  }

  private judge(payload: SiteVerifyResponse, expectedAction: string | undefined): CaptchaVerdict {
    const errors = Array.isArray(payload['error-codes'])
      ? payload['error-codes'].map(String)
      : undefined;

    if (payload.success !== true) {
      return errors === undefined ? { ok: false } : { ok: false, errors };
    }

    // A score is only present on reCAPTCHA v3 and Turnstile's enterprise mode.
    // Absent means "this provider does not score", which is a pass, not a zero.
    if (typeof payload.score === 'number' && payload.score < RECAPTCHA_MIN_SCORE) {
      this.logger.debug(`${this.name} scored ${payload.score}, below ${RECAPTCHA_MIN_SCORE}`);
      return { ok: false, errors: ['low-score'] };
    }

    // The action is only checked when the provider echoed one *and* the caller
    // stated one. Requiring it unconditionally would refuse every v2 token,
    // which carries no action at all.
    if (
      expectedAction !== undefined &&
      typeof payload.action === 'string' &&
      payload.action !== expectedAction
    ) {
      return { ok: false, errors: ['action-mismatch'] };
    }

    return { ok: true };
  }
}
