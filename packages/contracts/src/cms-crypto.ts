/**
 * The CMS revalidation signature (`CMS-1`; ADR-116 §4) — `@jeiger/contracts/cms-crypto`.
 *
 * Not part of the barrel, for `rps-crypto.ts`'s reason: it runs on
 * `node:crypto`, and the barrel is imported by browser bundles. The sender is
 * `api-worker`; the receiver is a Next.js route handler on the Node runtime.
 * Both import this file, so there is one definition of what is signed.
 *
 * The shape itself is `signed-payload.ts`'s, which outbound webhooks (P91c,
 * ADR-120) sign with too.
 */

import { CMS_SIGNATURE_TOLERANCE_SECONDS } from './cms.js';
import { signPayload, verifyPayload } from './signed-payload.js';

/** The header value for `body`, signed at `now`. */
export function signCmsRevalidation(secret: string, body: string, now: Date): string {
  return signPayload(secret, body, now);
}

/**
 * Does `header` sign `body` with `secret`, recently enough?
 *
 * Constant-time on the MAC; `false` — never a throw — for anything malformed,
 * so a receiver has one branch.
 */
export function verifyCmsRevalidation(
  secret: string,
  body: string,
  header: string | null | undefined,
  now: Date,
  toleranceSeconds: number = CMS_SIGNATURE_TOLERANCE_SECONDS,
): boolean {
  return verifyPayload(secret, body, header, now, toleranceSeconds);
}
