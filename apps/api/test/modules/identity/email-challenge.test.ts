/**
 * The email challenge (TASK-173 · `RSVP-7`; PRD §12 q1262, q1275): the OTP's
 * code, limits and template, addressed to an email for one purpose.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { BlindIndex } from '../../../src/modules/identity/crypto/blind-index.js';
import { RequestFingerprint } from '../../../src/modules/identity/crypto/request-fingerprint.js';
import { PiiCipher } from '../../../src/modules/identity/crypto/pii-cipher.js';
import { EmailChallengeService } from '../../../src/modules/identity/otp/email-challenge.service.js';
import { OtpStore } from '../../../src/modules/identity/otp/otp-store.js';
import { OtpThrottle } from '../../../src/modules/identity/otp/otp-throttle.js';
import { FakeConfig, FakeOtpRedis, realKeyMaterial } from './support/fakes.js';

const EMAIL = 'ana@example.com';
const PURPOSE = 'meetup_guest:5b0e8a0e-8a52-4a4e-9b4e-2d6f1d1c2a11' as const;
const OTHER = 'meetup_guest:7d2e3f4a-5b6c-4d7e-9f80-1a2b3c4d5e6f' as const;

interface TriggerCall {
  templateKey: string;
  channels?: string[];
  variables: { code: string; expiresInMinutes: number };
  recipients: { email?: string }[];
}

async function build(overrides: Partial<Record<string, unknown>> = {}) {
  const { keys, ready } = realKeyMaterial();
  await ready;
  const redis = new FakeOtpRedis();
  const trigger = vi.fn((_call: TriggerCall) =>
    Promise.resolve({ notificationId: 'n', enqueued: 1 }),
  );
  const service = new EmailChallengeService(
    redis as never,
    new OtpStore(redis as never, keys, new PiiCipher(keys)),
    new OtpThrottle(redis as never),
    new BlindIndex(keys),
    new FakeConfig(overrides as never) as never,
    { trigger } as never,
    new RequestFingerprint(keys),
  );
  const lastCode = (): string => trigger.mock.calls.at(-1)?.[0].variables.code ?? '';
  return { service, redis, trigger, lastCode };
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-10-24T12:00:00.000Z'));
});

afterEach(() => {
  vi.useRealTimers();
});

describe('the email challenge', () => {
  it('sends the OTP template by email only, with a six-digit code', async () => {
    const { service, trigger, lastCode } = await build();
    expect(
      await service.start({ email: EMAIL, purpose: PURPOSE, displayName: 'Ana', ip: undefined }),
    ).toEqual({ kind: 'sent', expiresInMinutes: 10 });
    expect(trigger).toHaveBeenCalledWith(
      expect.objectContaining({
        templateKey: 'account.otp',
        channels: ['email'],
        recipients: [{ email: EMAIL, displayName: 'Ana' }],
      }),
    );
    expect(lastCode()).toMatch(/^\d{6}$/u);
  });

  it('accepts the code once, for that purpose and address only', async () => {
    const { service, lastCode } = await build();
    await service.start({ email: EMAIL, purpose: PURPOSE, ip: undefined });
    const code = lastCode();
    expect(await service.verify({ email: EMAIL, purpose: OTHER, code })).toBe('expired');
    expect(await service.verify({ email: 'ben@example.com', purpose: PURPOSE, code })).toBe(
      'expired',
    );
    // An address is matched as identity matches it: case and spaces aside.
    expect(await service.verify({ email: ' ANA@example.com ', purpose: PURPOSE, code })).toBe('ok');
    expect(await service.verify({ email: EMAIL, purpose: PURPOSE, code })).toBe('expired');
  });

  it('ends the challenge after too many wrong codes', async () => {
    const { service, lastCode } = await build({ 'auth.otp_max_attempts': 3 });
    await service.start({ email: EMAIL, purpose: PURPOSE, ip: undefined });
    const right = lastCode();
    const wrong = right === '000000' ? '111111' : '000000';
    expect(await service.verify({ email: EMAIL, purpose: PURPOSE, code: wrong })).toBe('wrong');
    expect(await service.verify({ email: EMAIL, purpose: PURPOSE, code: wrong })).toBe('wrong');
    expect(await service.verify({ email: EMAIL, purpose: PURPOSE, code: wrong })).toBe(
      'too_many_attempts',
    );
    expect(await service.verify({ email: EMAIL, purpose: PURPOSE, code: right })).toBe('expired');
  });

  it('expires the code on time', async () => {
    const { service, lastCode } = await build();
    await service.start({ email: EMAIL, purpose: PURPOSE, ip: undefined });
    vi.setSystemTime(new Date('2026-10-24T12:10:01.000Z'));
    expect(await service.verify({ email: EMAIL, purpose: PURPOSE, code: lastCode() })).toBe(
      'expired',
    );
  });

  it('holds a resend to the cooldown and the limit, and a new code replaces the old', async () => {
    const { service, trigger, lastCode } = await build({ 'auth.otp_resend_limit': 1 });
    await service.start({ email: EMAIL, purpose: PURPOSE, ip: undefined });
    const first = lastCode();
    expect(await service.start({ email: EMAIL, purpose: PURPOSE, ip: undefined })).toMatchObject({
      kind: 'throttled',
    });
    vi.setSystemTime(new Date('2026-10-24T12:01:01.000Z'));
    expect(await service.start({ email: EMAIL, purpose: PURPOSE, ip: undefined })).toMatchObject({
      kind: 'sent',
    });
    const second = lastCode();
    expect(trigger).toHaveBeenCalledTimes(2);
    if (second !== first) {
      expect(await service.verify({ email: EMAIL, purpose: PURPOSE, code: first })).toBe('wrong');
    }
    vi.setSystemTime(new Date('2026-10-24T12:02:02.000Z'));
    expect(await service.start({ email: EMAIL, purpose: PURPOSE, ip: undefined })).toMatchObject({
      kind: 'throttled',
    });
    expect(await service.verify({ email: EMAIL, purpose: PURPOSE, code: second })).toBe('ok');
  });

  it('caps the codes one address may be sent per hour, across purposes', async () => {
    const { service } = await build({ 'auth.otp_max_per_email_per_hour': 2 });
    const purposes = [PURPOSE, OTHER, 'meetup_guest:third'] as const;
    const results = [];
    for (const purpose of purposes) {
      // oxlint-disable-next-line no-await-in-loop -- one after another, as a person would
      results.push(await service.start({ email: EMAIL, purpose, ip: undefined }));
    }
    expect(results.map((result) => result.kind)).toEqual(['sent', 'sent', 'throttled']);
  });

  it('never keys Redis by the address itself', async () => {
    const { service, redis } = await build();
    await service.start({ email: EMAIL, purpose: PURPOSE, ip: '203.0.113.7' });
    expect(redis.liveKeys().length).toBeGreaterThan(0);
    for (const key of redis.liveKeys()) expect(key.toLowerCase()).not.toContain('ana@example.com');
  });
});
