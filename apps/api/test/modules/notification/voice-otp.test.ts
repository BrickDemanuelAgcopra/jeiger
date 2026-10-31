/**
 * The spoken one-time code (`AUTH-2`, "voice fallback").
 *
 * Three claims are worth holding: the digits are spaced so text-to-speech
 * reads them out one at a time, the copy comes from the administrator's
 * `account.otp` SMS template rather than from a string in the code, and every
 * outcome — including each refusal — reaches `notification_log`, because "the
 * call never came" is exactly the question support gets.
 */

import { describe, expect, it, vi } from 'vitest';

import { addressHash } from '../../../src/modules/notification/address.js';
import {
  VoiceOtpService,
  spellOut,
} from '../../../src/modules/notification/providers/voice-otp.service.js';

const PHONE = '+14155550123';

interface LogEntry {
  templateKey: string;
  channel: string;
  provider: string;
  outcome: string;
  recipientKey: string;
  error?: string;
  address?: string;
}

function build(
  options: {
    canCall?: boolean;
    body?: string | undefined;
    callResult?: 'ok' | 'undefined' | 'throws';
    /** What `notification.voice_otp_ring_seconds` resolves to; the catalogue default is 60. */
    ringSeconds?: number;
  } = {},
) {
  const record = vi.fn((_entry: LogEntry) => Promise.resolve());

  const resolve = vi.fn(async (_key: string, _channel: string, _locale: string | undefined) =>
    options.body === undefined
      ? undefined
      : { key: 'account.otp', channel: 'sms', locale: 'en', version: 3, body: options.body },
  );

  const call = vi.fn(async (_message: { to: string; message: string; ringSeconds: number }) => {
    if (options.callResult === 'throws') throw new Error('telnyx is down');
    return options.callResult === 'undefined'
      ? undefined
      : { provider: 'telnyx', messageId: 'v3:call-1' };
  });

  const get = vi.fn(async (_key: string) => options.ringSeconds ?? 60);

  const service = new VoiceOtpService(
    { resolve } as never,
    { canCall: () => options.canCall !== false, call } as never,
    { record } as never,
    { get } as never,
  );

  return { service, record, resolve, call, get };
}

const DEFAULT_BODY =
  '{{code}} is your {{siteName}} code. It expires in {{expiresInMinutes}} minutes.';

const request = { to: PHONE, code: '123456', expiresInMinutes: 10 };

describe('spellOut', () => {
  it('spaces the digits, because <Say> reads 123456 as a number otherwise', () => {
    expect(spellOut('123456')).toBe('1 2 3 4 5 6');
    expect(spellOut('0007')).toBe('0 0 0 7');
  });
});

describe('placing the call', () => {
  it('speaks the administrator’s template, with the digits spaced', async () => {
    const { service, call, resolve } = build({ body: DEFAULT_BODY });

    expect(await service.call(request)).toEqual({ placed: true, provider: 'telnyx-voice' });
    // The same key, channel and locale ladder the SMS uses — one piece of copy,
    // edited in one place.
    expect(resolve).toHaveBeenCalledWith('account.otp', 'sms', undefined);
    expect(call.mock.calls[0]?.[0]).toEqual({
      to: PHONE,
      message: '1 2 3 4 5 6 is your JEIGER code. It expires in 10 minutes.',
      ringSeconds: 60,
    });
  });

  it('rings for notification.voice_otp_ring_seconds, read per call (TASK-111c)', async () => {
    const { service, call, get } = build({ body: DEFAULT_BODY, ringSeconds: 90 });
    await service.call(request);
    expect(get).toHaveBeenCalledWith('notification.voice_otp_ring_seconds');
    expect(call.mock.calls[0]?.[0]).toMatchObject({ ringSeconds: 90 });
  });

  it('resolves the template at the recipient’s locale', async () => {
    const { service, resolve } = build({ body: DEFAULT_BODY });
    await service.call({ ...request, locale: 'fr-CA' });
    expect(resolve).toHaveBeenCalledWith('account.otp', 'sms', 'fr-CA');
  });

  it('logs the send against the user, and hashes the number', async () => {
    const { service, record } = build({ body: DEFAULT_BODY });
    await service.call({ ...request, userId: 'u1' });

    const entry = record.mock.calls[0]?.[0];
    expect(entry).toMatchObject({
      templateKey: 'account.otp',
      channel: 'sms',
      provider: 'telnyx-voice',
      outcome: 'sent',
      recipientKey: 'u1',
      providerMessageId: 'v3:call-1',
    });
    // The log service hashes it; what reaches it is the raw destination and
    // nothing else. `notification-log.service.ts` is where that is enforced.
    expect(entry?.address).toBe(PHONE);
  });

  it('keys an anonymous recipient by a hash, never by the number', async () => {
    const { service, record } = build({ body: DEFAULT_BODY });
    await service.call(request);

    expect(record.mock.calls[0]?.[0].recipientKey).toBe(`addr:${addressHash('sms', PHONE)}`);
  });
});

describe('when the call cannot be placed', () => {
  it('reports no caller id, without calling the provider', async () => {
    const { service, record, call } = build({ canCall: false, body: DEFAULT_BODY });

    expect(await service.call(request)).toEqual({ placed: false, reason: 'no_caller_id' });
    expect(service.available()).toBe(false);
    expect(call).not.toHaveBeenCalled();
    expect(record.mock.calls[0]?.[0]).toMatchObject({ outcome: 'failed' });
  });

  it('refuses rather than speaking a hard-coded sentence when the copy is missing', async () => {
    // The copy is the administrator's; a fallback string here would be a
    // second, unreviewed version of it.
    const { service, record, call } = build({ body: undefined });

    expect(await service.call(request)).toEqual({ placed: false, reason: 'no_template' });
    expect(call).not.toHaveBeenCalled();
    expect(record.mock.calls[0]?.[0]).toMatchObject({ outcome: 'no_template' });
  });

  it('treats a caller id that vanished mid-flight as the same refusal', async () => {
    const { service, record } = build({ body: DEFAULT_BODY, callResult: 'undefined' });

    expect(await service.call(request)).toEqual({ placed: false, reason: 'no_caller_id' });
    expect(record.mock.calls[0]?.[0]).toMatchObject({ outcome: 'failed' });
  });

  it('logs a provider failure and reports it, so the caller can send an SMS instead', async () => {
    const { service, record } = build({ body: DEFAULT_BODY, callResult: 'throws' });

    expect(await service.call(request)).toEqual({ placed: false, reason: 'provider_failed' });
    expect(record.mock.calls[0]?.[0]).toMatchObject({
      outcome: 'failed',
      error: 'telnyx is down',
    });
  });
});
