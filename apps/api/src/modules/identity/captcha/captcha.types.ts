/**
 * The CAPTCHA port (`AUTH-4`, feature map §1 "CAPTCHA provider/settings").
 *
 * Three vendors, one shape, because the difference between them is a URL and
 * two field names — and because the setting that chooses one is a `config` row
 * an administrator edits, so the code that consumes it cannot know which is in
 * force. A narrow port is also what lets the guard's tests run without a
 * network: they supply an object with two methods.
 */

/** What a provider is asked. The token comes from the client's widget. */
export interface CaptchaVerification {
  readonly token: string;
  /**
   * The caller's IP, when known.
   *
   * Every provider accepts it and uses it as corroboration — a token solved on
   * one address and replayed from another is the signal it exists to catch. It
   * is passed **unhashed**, because that is what the provider compares against,
   * and it goes no further than that request.
   */
  readonly remoteIp?: string | undefined;
  /**
   * The action the token was issued for, where the provider supports it
   * (reCAPTCHA v3, Turnstile). A token minted on a marketing page and replayed
   * against registration fails this check.
   */
  readonly action?: string | undefined;
}

export interface CaptchaVerdict {
  readonly ok: boolean;
  /** Provider error codes, for the log line. Never returned to the caller. */
  readonly errors?: readonly string[];
}

export interface CaptchaProvider {
  /** Matches a `CaptchaProviderName`, so the config row selects by this. */
  readonly name: string;
  /** False when the verification secret is not deployed. */
  isConfigured(): boolean;
  verify(verification: CaptchaVerification): Promise<CaptchaVerdict>;
}

/**
 * The response shape all three providers share.
 *
 * Turnstile, hCaptcha and reCAPTCHA all answer a `siteverify`-style POST with
 * `{"success": boolean, "error-codes": [...]}`. reCAPTCHA v3 adds `score` and
 * `action`; the extra fields are read where they exist and ignored where they
 * do not, which is why one interface covers all three.
 */
export interface SiteVerifyResponse {
  readonly success?: unknown;
  readonly score?: unknown;
  readonly action?: unknown;
  readonly 'error-codes'?: unknown;
}
