/**
 * One HMAC signature shape for every body JEIGER signs for somebody else to
 * verify — the CMS revalidation push (ADR-116 §4) and, since P91c, outbound
 * webhooks (ADR-120). Not part of the barrel: it runs on `node:crypto`, and the
 * barrel is imported by browser bundles. Each caller has its own subpath
 * (`@jeiger/contracts/cms-crypto`, `@jeiger/contracts/webhook-crypto`) that
 * names its tolerance, so a receiver never has to know that the two share this.
 *
 * `t=<unix seconds>,v1=<hex HMAC-SHA256(secret, "<t>.<body>")>` — Stripe's
 * arrangement: the timestamp is inside the MAC, so a captured request cannot
 * be replayed after the tolerance, and the body is the exact bytes sent, so a
 * re-serialised JSON document cannot be substituted.
 */

import { createHmac, timingSafeEqual } from 'node:crypto';

function mac(secret: string, timestamp: number, body: string): string {
  return createHmac('sha256', secret).update(`${timestamp}.${body}`).digest('hex');
}

/** The header value for `body`, signed at `now`. */
export function signPayload(secret: string, body: string, now: Date): string {
  const timestamp = Math.floor(now.getTime() / 1_000);
  return `t=${timestamp},v1=${mac(secret, timestamp, body)}`;
}

/**
 * Does `header` sign `body` with `secret`, recently enough?
 *
 * Constant-time on the MAC; `false` — never a throw — for anything malformed,
 * so a receiver has one branch.
 */
export function verifyPayload(
  secret: string,
  body: string,
  header: string | null | undefined,
  now: Date,
  toleranceSeconds: number,
): boolean {
  if (secret.length === 0 || header === null || header === undefined) return false;
  const parts = new Map(
    header.split(',').map((part) => {
      const index = part.indexOf('=');
      return index === -1
        ? ([part.trim(), ''] as const)
        : ([part.slice(0, index).trim(), part.slice(index + 1).trim()] as const);
    }),
  );
  const timestamp = Number(parts.get('t'));
  const signature = parts.get('v1') ?? '';
  if (!Number.isSafeInteger(timestamp) || !/^[0-9a-f]{64}$/u.test(signature)) return false;
  if (Math.abs(Math.floor(now.getTime() / 1_000) - timestamp) > toleranceSeconds) return false;

  const expected = Buffer.from(mac(secret, timestamp, body), 'hex');
  return timingSafeEqual(expected, Buffer.from(signature, 'hex'));
}
