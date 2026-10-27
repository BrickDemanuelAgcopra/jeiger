/**
 * One-time codes — the five limits, the voice fallback, and what is stored
 * (`AUTH-1` phone path, `AUTH-2`).
 *
 * Everything here runs against a fake Redis that honours TTLs against the fake
 * timer, which is what lets "the code expired" be an assertion rather than a
 * ten-minute wait. `KeyMaterial` is real — the code hash is a keyed HMAC and a
 * fake would be asserting that a function was called rather than that a wrong
 * code is refused.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { BlindIndex } from '../../../src/modules/identity/crypto/blind-index.js';
import { PiiCipher } from '../../../src/modules/identity/crypto/pii-cipher.js';
import { OtpRejectedError } from '../../../src/modules/identity/identity.types.js';
import { OtpService } from '../../../src/modules/identity/otp/otp.service.js';
import { OtpStore } from '../../../src/modules/identity/otp/otp-store.js';
import { OtpThrottle } from '../../../src/modules/identity/otp/otp-throttle.js';
import { FakeConfig, FakeOtpRedis, realKeyMaterial } from './support/fakes.js';

const PHONE = '+14155550123';
const IP_HASH = 'a'.repeat(64);

/** What `NotificationsService.trigger` is handed, typed so `mock.calls` is too. */
interface TriggerCall {
  templateKey: string;
  channels?: string[];
  variables?: Record<string, unknown>;
  recipients: { phone?: string }[];
}

interface VoiceCall {
  to: string;
  code: string;
  expiresInMinutes: number;
}

async function build(
  overrides: Partial<Record<string, unknown>> = {},
  voice: { available?: boolean; placed?: boolean } = {},
) {
  const { keys, ready } = realKeyMaterial();
  await ready;

  const redis = new FakeOtpRedis();
  const config = new FakeConfig(overrides as never);
  const store = new OtpStore(redis as never, keys, new PiiCipher(keys));
  const throttle = new OtpThrottle(redis as never);
  const blindIndex = new BlindIndex(keys);

  const trigger = vi.fn((_call: TriggerCall) =>
    Promise.resolve({ notificationId: 'n', enqueued: 1 }),
  );
  const call = vi.fn((_request: VoiceCall) =>
    Promise.resolve(
      voice.placed === false
        ? ({ placed: false, reason: 'no_caller_id' } as const)
        : ({ placed: true, provider: 'telnyx-voice' } as const),
    ),
  );
  const voiceService = { available: () => voice.available !== false, call };

  const service = new OtpService(
    config as never,
    store,
    throttle,
    blindIndex,
    { trigger } as never,
    voiceService as never,
  );

  return { service, store, redis, trigger, call, config };
}

/** The code that was actually sent, read out of the SMS trigger. */
function sentCode(trigger: { mock: { calls: [TriggerCall][] } }): string {
  const last = trigger.mock.calls.at(-1)?.[0];
  if (last === undefined) throw new Error('nothing was sent');
  return String(last.variables?.['code']);
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-09-07T12:00:00.000Z'));
});

afterEach(() => {
  vi.useRealTimers();
});

describe('issuing a code', () => {
  it('sends it by SMS and nothing else', async () => {
    // `account.otp` also has an email row. Firing it would send a login code to
    // an address that may not belong to whoever is holding the phone.
    const { service, trigger } = await build();
    await service.start({ phone: PHONE, purpose: 'register', ipHash: IP_HASH });

    const call = trigger.mock.calls[0]?.[0];
    expect(call?.templateKey).toBe('account.otp');
    expect(call?.channels).toEqual(['sms']);
    expect(call?.recipients[0]?.phone).toBe(PHONE);
  });

  it('never returns the code, and reports the limits so a client need not discover them', async () => {
    const { service } = await build();
    const challenge = await service.start({ phone: PHONE, purpose: 'register', ipHash: IP_HASH });

    expect(JSON.stringify(challenge)).not.toContain('code');
    expect(challenge.attemptsRemaining).toBe(5);
    expect(challenge.resendsRemaining).toBe(3);
    expect(challenge.resendAvailableInSeconds).toBe(60);
    expect(challenge.channel).toBe('sms');
  });

  it('honours a configured length', async () => {
    const { service, trigger } = await build({ 'auth.otp_length': 8 });
    await service.start({ phone: PHONE, purpose: 'register', ipHash: IP_HASH });
    expect(sentCode(trigger)).toMatch(/^\d{8}$/u);
  });

  it('stores a hash, never the digits, and keys nothing by the number', async () => {
    const { service, store, redis, trigger } = await build();
    const challenge = await service.start({ phone: PHONE, purpose: 'register', ipHash: IP_HASH });
    const code = sentCode(trigger);

    // Nothing readable survives a snapshot: not the code, not the number, and
    // no key named after either.
    const dump = JSON.stringify([...redis.store.entries()]);
    expect(dump).not.toContain(code);
    expect(dump).not.toContain(PHONE.slice(1));
    expect(redis.liveKeys().every((key) => !key.includes(PHONE.slice(1)))).toBe(true);

    // …and the challenge still knows the number, because a resend has to send
    // somewhere. Encrypted at rest, decrypted on read.
    expect((await store.find(challenge.challengeId))?.phone).toBe(PHONE);
  });
});

describe('verifying a code', () => {
  it('accepts the right one exactly once', async () => {
    const { service, trigger } = await build();
    const challenge = await service.start({ phone: PHONE, purpose: 'register', ipHash: IP_HASH });

    const verified = await service.verify(challenge.challengeId, sentCode(trigger));
    expect(verified.phone).toBe(PHONE);
    expect(verified.purpose).toBe('register');

    // Spent: a replay finds nothing, and answers as an expiry rather than
    // confirming the id was once real.
    await expect(service.verify(challenge.challengeId, sentCode(trigger))).rejects.toMatchObject({
      reason: 'expired',
    });
  });

  it('refuses a wrong code and says so, so the form can ask again', async () => {
    const { service } = await build();
    const challenge = await service.start({ phone: PHONE, purpose: 'register', ipHash: IP_HASH });

    await expect(service.verify(challenge.challengeId, '000000')).rejects.toMatchObject({
      reason: 'invalid',
    });
  });

  it('expires after auth.otp_expiry_minutes', async () => {
    const { service, trigger } = await build({ 'auth.otp_expiry_minutes': 10 });
    const challenge = await service.start({ phone: PHONE, purpose: 'register', ipHash: IP_HASH });
    const code = sentCode(trigger);

    vi.advanceTimersByTime(9 * 60 * 1_000);
    // Still valid a minute before the window closes.
    await expect(service.verify(challenge.challengeId, code)).resolves.toMatchObject({
      phone: PHONE,
    });

    const second = await service.start({ phone: PHONE, purpose: 'register', ipHash: IP_HASH });
    vi.advanceTimersByTime(10 * 60 * 1_000 + 1);
    await expect(service.verify(second.challengeId, sentCode(trigger))).rejects.toMatchObject({
      reason: 'expired',
    });
  });

  it('destroys the challenge after auth.otp_max_attempts wrong codes', async () => {
    const { service, trigger, redis } = await build({ 'auth.otp_max_attempts': 3 });
    const challenge = await service.start({ phone: PHONE, purpose: 'register', ipHash: IP_HASH });

    await expect(service.verify(challenge.challengeId, '000001')).rejects.toMatchObject({
      reason: 'invalid',
    });
    await expect(service.verify(challenge.challengeId, '000002')).rejects.toMatchObject({
      reason: 'invalid',
    });
    // The third wrong guess is the last one, and it kills the code rather than
    // leaving it guessable by a caller who simply stops asking.
    await expect(service.verify(challenge.challengeId, '000003')).rejects.toMatchObject({
      reason: 'attempts_exhausted',
    });

    expect(redis.liveKeys().some((key) => key.includes(challenge.challengeId))).toBe(false);
    // Even the correct code is gone.
    await expect(service.verify(challenge.challengeId, sentCode(trigger))).rejects.toMatchObject({
      reason: 'expired',
    });
  });

  it('counts concurrent guesses separately, so parallelism buys no extra tries', async () => {
    // A read-modify-write on the record would let both of these read "0 used"
    // and both write "1". `INCR` is what makes two requests two attempts.
    const { service, trigger } = await build({ 'auth.otp_max_attempts': 2 });
    const challenge = await service.start({ phone: PHONE, purpose: 'register', ipHash: IP_HASH });

    const outcomes = await Promise.allSettled([
      service.verify(challenge.challengeId, '000001'),
      service.verify(challenge.challengeId, '000002'),
    ]);
    expect(outcomes.every((outcome) => outcome.status === 'rejected')).toBe(true);

    // Two wrong guesses is the whole allowance, so even the right code is gone.
    await expect(service.verify(challenge.challengeId, sentCode(trigger))).rejects.toMatchObject({
      reason: 'expired',
    });
  });
});

describe('resending', () => {
  it('refuses a second send inside the cooldown and says how long is left', async () => {
    const { service } = await build({ 'auth.otp_resend_cooldown_seconds': 60 });
    const challenge = await service.start({ phone: PHONE, purpose: 'register', ipHash: IP_HASH });

    await expect(service.resend(challenge.challengeId, 'sms', IP_HASH)).rejects.toMatchObject({
      reason: 'cooldown',
      retryAfterSeconds: 60,
    });
  });

  it('caps copies of one challenge at auth.otp_resend_limit', async () => {
    const { service } = await build({
      'auth.otp_resend_limit': 2,
      'auth.otp_resend_cooldown_seconds': 1,
      // High enough that the hourly ceiling is not what refuses these.
      'auth.otp_max_per_phone_per_hour': 50,
    });
    const challenge = await service.start({ phone: PHONE, purpose: 'register', ipHash: IP_HASH });

    for (let index = 0; index < 2; index += 1) {
      vi.advanceTimersByTime(2_000);
      // Sequential by design: each resend has to observe the counter the
      // previous one incremented.
      // oxlint-disable-next-line no-await-in-loop
      await expect(service.resend(challenge.challengeId, 'sms', IP_HASH)).resolves.toMatchObject({
        channel: 'sms',
      });
    }

    vi.advanceTimersByTime(2_000);
    await expect(service.resend(challenge.challengeId, 'sms', IP_HASH)).rejects.toMatchObject({
      reason: 'resend_limit',
    });
  });

  it('does not extend the code’s life, so a resend is a copy and not a reprieve', async () => {
    const { service, trigger } = await build({
      'auth.otp_expiry_minutes': 10,
      'auth.otp_resend_cooldown_seconds': 1,
    });
    const challenge = await service.start({ phone: PHONE, purpose: 'register', ipHash: IP_HASH });

    vi.advanceTimersByTime(9 * 60 * 1_000);
    const resent = await service.resend(challenge.challengeId, 'sms', IP_HASH);
    expect(resent.expiresAt).toBe(challenge.expiresAt);

    vi.advanceTimersByTime(61 * 1_000);
    await expect(service.verify(challenge.challengeId, sentCode(trigger))).rejects.toMatchObject({
      reason: 'expired',
    });
  });

  it('invalidates the previous code, so only the newest one works', async () => {
    const { service, trigger } = await build({ 'auth.otp_resend_cooldown_seconds': 1 });
    const challenge = await service.start({ phone: PHONE, purpose: 'register', ipHash: IP_HASH });
    const first = sentCode(trigger);

    vi.advanceTimersByTime(2_000);
    await service.resend(challenge.challengeId, 'sms', IP_HASH);
    const second = sentCode(trigger);
    expect(second).not.toBe(first);

    await expect(service.verify(challenge.challengeId, first)).rejects.toMatchObject({
      reason: 'invalid',
    });
    await expect(service.verify(challenge.challengeId, second)).resolves.toMatchObject({
      phone: PHONE,
    });
  });
});

describe('the voice fallback (AUTH-2)', () => {
  it('places a call with the freshly minted code and reports the channel', async () => {
    const { service, call } = await build({ 'auth.otp_resend_cooldown_seconds': 1 });
    const challenge = await service.start({ phone: PHONE, purpose: 'register', ipHash: IP_HASH });

    vi.advanceTimersByTime(2_000);
    const resent = await service.resend(challenge.challengeId, 'voice', IP_HASH);

    expect(resent.channel).toBe('voice');
    expect(call).toHaveBeenCalledTimes(1);
    expect(call.mock.calls[0]?.[0]).toMatchObject({ to: PHONE, expiresInMinutes: 10 });
    // And the code that was spoken is the one that now verifies.
    await expect(
      service.verify(challenge.challengeId, String(call.mock.calls[0]?.[0].code)),
    ).resolves.toMatchObject({ phone: PHONE });
  });

  it('falls back to an SMS when the call cannot be placed, rather than failing', async () => {
    const { service, call, trigger } = await build(
      { 'auth.otp_resend_cooldown_seconds': 1 },
      { placed: false },
    );
    const challenge = await service.start({ phone: PHONE, purpose: 'register', ipHash: IP_HASH });

    vi.advanceTimersByTime(2_000);
    const resent = await service.resend(challenge.challengeId, 'voice', IP_HASH);

    expect(call).toHaveBeenCalledTimes(1);
    expect(resent.channel).toBe('sms');
    await expect(service.verify(challenge.challengeId, sentCode(trigger))).resolves.toMatchObject({
      phone: PHONE,
    });
  });

  it('refuses voice outright when no caller id is deployed, so the client offers a resend', async () => {
    const { service } = await build(
      { 'auth.otp_resend_cooldown_seconds': 1 },
      { available: false },
    );
    const challenge = await service.start({ phone: PHONE, purpose: 'register', ipHash: IP_HASH });
    expect(challenge.voiceAvailable).toBe(false);

    vi.advanceTimersByTime(2_000);
    await expect(service.resend(challenge.challengeId, 'voice', IP_HASH)).rejects.toMatchObject({
      reason: 'unavailable',
    });
  });

  it('refuses voice when the product switch is off, even where a caller id exists', async () => {
    const { service } = await build({
      'auth.otp_voice_fallback_enabled': false,
      'auth.otp_resend_cooldown_seconds': 1,
    });
    const challenge = await service.start({ phone: PHONE, purpose: 'register', ipHash: IP_HASH });
    expect(challenge.voiceAvailable).toBe(false);

    vi.advanceTimersByTime(2_000);
    await expect(service.resend(challenge.challengeId, 'voice', IP_HASH)).rejects.toMatchObject({
      reason: 'unavailable',
    });
  });
});

describe('the per-phone and per-IP ceilings (PDD §15)', () => {
  it('bounds messages to one number across challenges, which the resend cap cannot', async () => {
    // The point of this limit: starting a fresh challenge resets the resend
    // counter, so without it "three resends" means "three, and challenges are
    // free" — an unbounded SMS bill.
    const { service } = await build({ 'auth.otp_max_per_phone_per_hour': 2 });

    await service.start({ phone: PHONE, purpose: 'register', ipHash: IP_HASH });
    await service.start({ phone: PHONE, purpose: 'register', ipHash: IP_HASH });
    await expect(
      service.start({ phone: PHONE, purpose: 'register', ipHash: IP_HASH }),
    ).rejects.toMatchObject({ reason: 'throttled' });
  });

  it('rolls over with the hour and says how long that is', async () => {
    const { service } = await build({ 'auth.otp_max_per_phone_per_hour': 1 });
    await service.start({ phone: PHONE, purpose: 'register', ipHash: IP_HASH });

    const refused = await service
      .start({ phone: PHONE, purpose: 'register', ipHash: IP_HASH })
      .catch((error: unknown) => error);
    expect(refused).toBeInstanceOf(OtpRejectedError);
    expect((refused as OtpRejectedError).retryAfterSeconds).toBeGreaterThan(0);

    vi.advanceTimersByTime(3_600_000);
    await expect(
      service.start({ phone: PHONE, purpose: 'register', ipHash: IP_HASH }),
    ).resolves.toMatchObject({ channel: 'sms' });
  });

  it('bounds one origin across different numbers', async () => {
    const { service } = await build({
      'auth.otp_max_per_ip_per_hour': 2,
      'auth.otp_max_per_phone_per_hour': 50,
    });

    await service.start({ phone: '+14155550001', purpose: 'register', ipHash: IP_HASH });
    await service.start({ phone: '+14155550002', purpose: 'register', ipHash: IP_HASH });
    await expect(
      service.start({ phone: '+14155550003', purpose: 'register', ipHash: IP_HASH }),
    ).rejects.toMatchObject({ reason: 'throttled' });
  });

  it('counts a resend against both ceilings, not just the number', async () => {
    // A resend *is* a message. Leaving the origin out would make the per-IP
    // ceiling bypassable by anyone willing to press "resend" instead of "start".
    const { service } = await build({
      'auth.otp_max_per_ip_per_hour': 2,
      'auth.otp_max_per_phone_per_hour': 50,
      'auth.otp_resend_cooldown_seconds': 1,
      'auth.otp_resend_limit': 5,
    });
    const challenge = await service.start({ phone: PHONE, purpose: 'register', ipHash: IP_HASH });

    vi.advanceTimersByTime(2_000);
    await service.resend(challenge.challengeId, 'sms', IP_HASH);

    vi.advanceTimersByTime(2_000);
    await expect(service.resend(challenge.challengeId, 'sms', IP_HASH)).rejects.toMatchObject({
      reason: 'throttled',
    });
  });

  it('lets a caller whose origin is unknown through, and still counts the number', async () => {
    // An unidentifiable origin is not evidence of abuse, and the per-phone
    // ceiling still applies to it.
    const { service } = await build({
      'auth.otp_max_per_ip_per_hour': 1,
      'auth.otp_max_per_phone_per_hour': 2,
    });

    await service.start({ phone: PHONE, purpose: 'register', ipHash: null });
    await service.start({ phone: PHONE, purpose: 'register', ipHash: null });
    await expect(
      service.start({ phone: PHONE, purpose: 'register', ipHash: null }),
    ).rejects.toMatchObject({ reason: 'throttled' });
  });

  it('refuses rather than waving through when Redis cannot be consulted', async () => {
    // The opposite of the notification throttle, and deliberate: a failed check
    // here costs real money to an attacker's benefit.
    const { service, redis } = await build();
    redis.failing = true;

    await expect(
      service.start({ phone: PHONE, purpose: 'register', ipHash: IP_HASH }),
    ).rejects.toMatchObject({ reason: 'throttled' });
  });
});

describe('the purpose is part of the code’s identity', () => {
  it('carries it through verification, so a caller can refuse the wrong one', async () => {
    const { service, trigger } = await build();
    const challenge = await service.start({
      phone: PHONE,
      purpose: 'verify_phone',
      userId: 'u1',
      ipHash: IP_HASH,
    });

    const verified = await service.verify(challenge.challengeId, sentCode(trigger));
    expect(verified.purpose).toBe('verify_phone');
    expect(verified.userId).toBe('u1');
  });
});
