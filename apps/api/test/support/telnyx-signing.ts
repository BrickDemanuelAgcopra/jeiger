/**
 * A Telnyx signing key of the test's own (TASK-111, ADR-175 §3): an Ed25519
 * pair made up per process, so a test signs a delivery exactly as Telnyx does —
 * `` `${timestamp}|${raw body}` ``, base64, in `telnyx-signature-ed25519` — and
 * the code under test verifies it against a public key nobody else holds.
 */

import { generateKeyPairSync, sign, type KeyObject } from 'node:crypto';

export interface TelnyxTestKey {
  /** `TELNYX_PUBLIC_KEY`'s shape: base64 of the 32 raw bytes. */
  readonly publicKeyBase64: string;
  readonly privateKey: KeyObject;
}

export function telnyxTestKey(): TelnyxTestKey {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const jwk = publicKey.export({ format: 'jwk' });
  if (typeof jwk.x !== 'string') throw new Error('no raw public key');
  return { publicKeyBase64: Buffer.from(jwk.x, 'base64url').toString('base64'), privateKey };
}

/** The two headers Telnyx sends with `body`, signed at `atSeconds` (Unix seconds). */
export function telnyxHeaders(
  key: TelnyxTestKey,
  body: Buffer | string,
  atSeconds: number = Math.floor(Date.now() / 1000),
): Record<string, string> {
  const timestamp = String(atSeconds);
  const bytes = typeof body === 'string' ? Buffer.from(body, 'utf8') : body;
  const signature = sign(
    null,
    Buffer.concat([Buffer.from(`${timestamp}|`, 'utf8'), bytes]),
    key.privateKey,
  );
  return {
    'telnyx-signature-ed25519': signature.toString('base64'),
    'telnyx-timestamp': timestamp,
  };
}

/** A `message.received` delivery, the shape of Telnyx's `inboundMessage` example. */
export function inboundMessageBody(over: {
  readonly id: string;
  readonly from: string;
  readonly text: string;
  readonly eventType?: string;
}): Buffer {
  return Buffer.from(
    JSON.stringify({
      data: {
        record_type: 'event',
        id: `event-${over.id}`,
        event_type: over.eventType ?? 'message.received',
        occurred_at: '2026-10-25T10:05:00.000Z',
        payload: {
          record_type: 'message',
          direction: 'inbound',
          id: over.id,
          type: 'SMS',
          from: { phone_number: over.from },
          to: [{ phone_number: '+447700900000' }],
          text: over.text,
        },
      },
      meta: { attempt: 1 },
    }),
    'utf8',
  );
}
