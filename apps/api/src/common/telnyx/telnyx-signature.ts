/**
 * Telnyx's webhook signature (TASK-111, ADR-175 §3) — one check for every
 * Telnyx callback JEIGER takes: inbound texts, the receptionist's TeXML calls
 * and the call-tracking numbers'.
 *
 * Telnyx signs a delivery with the account's Ed25519 key over
 * `` `${telnyx-timestamp}|${raw body}` `` and sends the signature, base64, in
 * `telnyx-signature-ed25519` (developers.telnyx.com/docs/messaging/messages/
 * receiving-webhooks; the `TelnyxWebhook.verify` source of the `telnyx` SDK
 * 7.28.0, read 2026-10-25). Three rules follow, each the SDK's own:
 *
 *  - **The exact bytes.** The body is `request.rawBody`, never a parsed and
 *    re-serialised object: a form or JSON re-encoded is not what was signed.
 *  - **A window, both ways.** A timestamp more than
 *    {@link TELNYX_SIGNATURE_TOLERANCE_SECONDS} from now is refused, so a
 *    captured delivery cannot be replayed later; one inside the window is
 *    answered by each handler's idempotency.
 *  - **Shapes first.** A key that is not 32 bytes or a signature that is not
 *    64 is a refusal, not an exception.
 *
 * Unlike Twilio's scheme, the URL is not signed — which is why no
 * `…_INBOUND_URL` setting exists any more.
 */

import { createPublicKey, verify, type KeyObject } from 'node:crypto';

/** "Reject webhooks where `telnyx-timestamp` is more than 5 minutes old" — and the SDK's `> 300`. */
export const TELNYX_SIGNATURE_TOLERANCE_SECONDS = 300;

export const TELNYX_SIGNATURE_HEADER = 'telnyx-signature-ed25519';
export const TELNYX_TIMESTAMP_HEADER = 'telnyx-timestamp';

const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/u;

/** The account's public key as `node:crypto` wants it, or `null` when it is not 32 bytes of base64. */
export function telnyxPublicKey(base64: string): KeyObject | null {
  if (!BASE64.test(base64)) return null;
  const raw = Buffer.from(base64, 'base64');
  if (raw.length !== 32) return null;
  return createPublicKey({
    key: { kty: 'OKP', crv: 'Ed25519', x: raw.toString('base64url') },
    format: 'jwk',
  });
}

/** One header, case-insensitively, as Express or a test hands them over. */
function header(
  headers: Readonly<Record<string, string | readonly string[] | undefined>>,
  name: string,
): string | undefined {
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === name) return typeof value === 'string' ? value : undefined;
  }
  return undefined;
}

/**
 * `true` when the delivery is Telnyx's: a well-formed signature over
 * `timestamp|body` under `publicKey`, with the timestamp inside the window.
 */
export function verifyTelnyxSignature(
  publicKey: KeyObject,
  headers: Readonly<Record<string, string | readonly string[] | undefined>>,
  rawBody: Buffer | undefined,
  nowMs: number = Date.now(),
): boolean {
  if (rawBody === undefined) return false;
  const signature = header(headers, TELNYX_SIGNATURE_HEADER);
  const timestamp = header(headers, TELNYX_TIMESTAMP_HEADER);
  if (signature === undefined || timestamp === undefined) return false;
  if (!/^\d{1,15}$/u.test(timestamp)) return false;
  if (Math.abs(Math.floor(nowMs / 1000) - Number(timestamp)) > TELNYX_SIGNATURE_TOLERANCE_SECONDS) {
    return false;
  }
  if (!BASE64.test(signature)) return false;
  const bytes = Buffer.from(signature, 'base64');
  if (bytes.length !== 64) return false;
  const signed = Buffer.concat([Buffer.from(`${timestamp}|`, 'utf8'), rawBody]);
  try {
    return verify(null, signed, publicKey, bytes);
  } catch {
    return false;
  }
}
