/**
 * The outbound webhook signature (P91c · `INT-1`; ADR-120) —
 * `@jeiger/contracts/webhook-crypto`.
 *
 * The CMS push's shape (`signed-payload.ts`), under the webhook's own
 * tolerance: `t=<unix seconds>,v1=<hex HMAC-SHA256(secret, "<t>.<body>")>` in
 * `x-jeiger-signature`. `api-worker` signs with it; an integrator written in
 * TypeScript can verify with it, and anybody else reads the four lines of
 * `signed-payload.ts` and writes their own.
 */

import { WEBHOOK_SIGNATURE_TOLERANCE_SECONDS } from './outbound-webhooks.js';
import { signPayload, verifyPayload } from './signed-payload.js';

/** The header value for `body`, signed at `now`. */
export function signWebhookPayload(secret: string, body: string, now: Date): string {
  return signPayload(secret, body, now);
}

/** Does `header` sign `body` with `secret`, recently enough? Never throws. */
export function verifyWebhookSignature(
  secret: string,
  body: string,
  header: string | null | undefined,
  now: Date,
  toleranceSeconds: number = WEBHOOK_SIGNATURE_TOLERANCE_SECONDS,
): boolean {
  return verifyPayload(secret, body, header, now, toleranceSeconds);
}
