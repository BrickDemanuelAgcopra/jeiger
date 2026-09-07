import { createHmac } from 'node:crypto';

import { describe, expect, it } from 'vitest';

import {
  createUnsubscribeToken,
  verifyUnsubscribeToken,
  type UnsubscribePayload,
} from '../../../src/modules/notification/unsubscribe-token.js';

const SECRET = 'unsubscribe-secret';
const payload: UnsubscribePayload = {
  addressHash: 'a'.repeat(64),
  channel: 'email',
  templateKey: 'dating.profile_activity',
  userId: '3f2504e0-4f89-41d3-9a0c-0305e82c3301',
};

describe('createUnsubscribeToken', () => {
  it('round-trips', () => {
    const token = createUnsubscribeToken(payload, SECRET);
    expect(verifyUnsubscribeToken(token, SECRET)).toEqual(payload);
  });

  it('is URL-safe and unpadded, so it survives a mail client rewriting the link', () => {
    const token = createUnsubscribeToken(payload, SECRET);
    expect(token).toMatch(/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/u);
  });

  it('carries no address, only its hash', () => {
    const token = createUnsubscribeToken(payload, SECRET);
    const body = Buffer.from(token.split('.')[0] ?? '', 'base64url').toString('utf8');
    expect(body).not.toContain('@');
    expect(body).toContain(payload.addressHash);
  });

  it('works for a recipient with no account', () => {
    const { userId: _ignored, ...anonymous } = payload;
    const token = createUnsubscribeToken(anonymous, SECRET);
    expect(verifyUnsubscribeToken(token, SECRET)).toEqual(anonymous);
  });
});

describe('verifyUnsubscribeToken', () => {
  it('rejects a token signed with another secret', () => {
    const token = createUnsubscribeToken(payload, SECRET);
    expect(verifyUnsubscribeToken(token, 'a-different-secret')).toBeUndefined();
  });

  it('rejects a tampered payload', () => {
    const token = createUnsubscribeToken(payload, SECRET);
    const forged = createUnsubscribeToken({ ...payload, addressHash: 'b'.repeat(64) }, SECRET);
    const spliced = `${forged.split('.')[0] ?? ''}.${token.split('.')[1] ?? ''}`;
    expect(verifyUnsubscribeToken(spliced, SECRET)).toBeUndefined();
  });

  it.each([
    ['no separator', 'abcdef'],
    ['empty body', '.signature'],
    ['empty signature', 'body.'],
    ['empty string', ''],
    ['a signature of the wrong length', `${Buffer.from('{}').toString('base64url')}.AA`],
  ])('rejects %s', (_name, token) => {
    expect(verifyUnsubscribeToken(token, SECRET)).toBeUndefined();
  });

  it('rejects a validly signed body that is not a payload', () => {
    // Signing is necessary but not sufficient: the shape is checked too, so a
    // token from an older format cannot become a partially-populated payload.
    for (const body of [
      'null',
      '"a string"',
      '{}',
      JSON.stringify({ ...payload, addressHash: 'not-a-hash' }),
      JSON.stringify({ ...payload, channel: 'voice' }),
      JSON.stringify({ ...payload, templateKey: '' }),
      JSON.stringify({ ...payload, userId: 42 }),
      'not json at all',
    ]) {
      const encoded = Buffer.from(body).toString('base64url');
      const signature = createUnsubscribeToken(payload, SECRET);
      // Re-sign the arbitrary body with the real secret.
      const resigned = `${encoded}.${signRaw(encoded)}`;
      expect(verifyUnsubscribeToken(resigned, SECRET), body).toBeUndefined();
      expect(signature).not.toBe(resigned);
    }
  });

  it('has no expiry, because a lapsed unsubscribe link is a complaint', () => {
    const token = createUnsubscribeToken(payload, SECRET);
    const body = JSON.parse(
      Buffer.from(token.split('.')[0] ?? '', 'base64url').toString('utf8'),
    ) as Record<string, unknown>;
    expect(body['exp']).toBeUndefined();
    expect(body['iat']).toBeUndefined();
  });
});

/** The same HMAC the module computes, so a forged body can be signed correctly. */
function signRaw(body: string): string {
  return createHmac('sha256', SECRET).update(body).digest('base64url');
}
