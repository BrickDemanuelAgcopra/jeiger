/**
 * P99a · `AIP-1` — the Twilio Programmable Voice adapter over the real SDK:
 * TwiML rendered by `VoiceResponse` (escaping included), signatures checked by
 * the SDK's own `validateRequest` against signatures the SDK computes, webhook
 * parameters read into events, and the REST calls a number and a recording
 * need — through a fake client, so nothing reaches Twilio.
 */

import twilio from 'twilio';
import { describe, expect, it, vi } from 'vitest';

import { TelephonyRegistry } from '../../../../src/modules/ai/receptionist/telephony/telephony.port.js';
import {
  TwilioVoiceAdapter,
  type RecordingFetch,
  type TwilioVoiceClient,
} from '../../../../src/modules/ai/receptionist/telephony/twilio-voice.adapter.js';
import { FakeConfigStore } from '../../business/support/fakes.js';

const BASE = 'https://api.jeiger.test/api/v1/webhooks/voice/twilio';
const TOKEN = 'twilio-auth-token';
const RECORDING = 'RE0123456789abcdef0123456789abcdef';
const NUMBER_SID = 'PN0123456789abcdef0123456789abcdef';

function env(values: Record<string, string | undefined> = {}) {
  const all: Record<string, string | undefined> = {
    TWILIO_ACCOUNT_SID: 'AC123',
    TWILIO_AUTH_TOKEN: TOKEN,
    TWILIO_VOICE_WEBHOOK_BASE_URL: BASE,
    ...values,
  };
  return {
    get: (key: string) => all[key] ?? '',
    optional: (key: string) => all[key],
  };
}

function fakeClient() {
  const removed: string[] = [];
  const created: unknown[] = [];
  const listed: unknown[] = [];
  const incomingPhoneNumbers = Object.assign(
    (sid: string) => ({
      remove: async () => {
        removed.push(sid);
        return true;
      },
    }),
    {
      create: async (options: unknown) => {
        created.push(options);
        return { sid: NUMBER_SID, phoneNumber: '+14155550000' };
      },
    },
  );
  const client: TwilioVoiceClient = {
    availablePhoneNumbers: (country: string) => ({
      local: {
        list: async (options) => {
          listed.push({ country, ...options });
          return country === 'US' ? [{ phoneNumber: '+14155550000' }] : [];
        },
      },
    }),
    incomingPhoneNumbers,
    recordings: (sid: string) => ({
      remove: async () => {
        if (sid === 'RE00000000000000000000000000000404') {
          throw Object.assign(new Error('not found'), { status: 404 });
        }
        removed.push(sid);
        return true;
      },
    }),
  };
  return { client, removed, created, listed };
}

function adapter(values?: Record<string, string | undefined>, download?: RecordingFetch) {
  const fake = fakeClient();
  const registry = new TelephonyRegistry(new FakeConfigStore() as never);
  const voice = new TwilioVoiceAdapter(env(values) as never, registry, () => fake.client, download);
  voice.onModuleInit();
  return { voice, registry, ...fake };
}

describe('the Twilio voice adapter (P99a · AIP-1)', () => {
  it('registers itself and is configured only with the public webhook base', () => {
    const { voice, registry } = adapter();
    expect(registry.byName('twilio')).toBe(voice);
    expect(voice.isConfigured()).toBe(true);
    expect(voice.webhookUrl('turn')).toBe(`${BASE}/turn`);
    expect(adapter({ TWILIO_VOICE_WEBHOOK_BASE_URL: undefined }).voice.isConfigured()).toBe(false);
  });

  it('says which half is missing — the credentials or the public webhook base (P99d)', () => {
    expect(adapter().voice.readiness()).toEqual({ credentials: true, webhookBase: true });
    expect(adapter({ TWILIO_VOICE_WEBHOOK_BASE_URL: undefined }).voice.readiness()).toEqual({
      credentials: true,
      webhookBase: false,
    });
    const unsigned = adapter({ TWILIO_ACCOUNT_SID: '' }).voice;
    expect(unsigned.readiness()).toEqual({ credentials: false, webhookBase: true });
    expect(unsigned.isConfigured()).toBe(false);
  });

  it('renders speech gathering with the voice and the call id, escaping what the model said', () => {
    const { voice } = adapter();
    const { contentType, body } = voice.render(
      [
        { type: 'record' },
        {
          type: 'gather',
          input: 'speech',
          locale: 'en-US',
          prompt: [{ text: 'Hi <Dial>+1999</Dial> & welcome', locale: 'en-US' }],
          timeoutSeconds: 6,
        },
      ],
      {
        callId: 'c-1',
        voiceFor: (locale) => (locale === 'en-US' ? 'Polly.Joanna-Neural' : undefined),
      },
    );
    expect(contentType).toBe('text/xml');
    expect(body).toContain(
      `<Start><Recording recordingStatusCallback="${BASE}/recording?call=c-1" recordingStatusCallbackMethod="POST" recordingStatusCallbackEvent="completed" track="both"/></Start>`,
    );
    expect(body).toContain(`action="${BASE}/turn?call=c-1"`);
    expect(body).toContain('input="speech"');
    expect(body).toContain('language="en-US"');
    expect(body).toContain('<Say language="en-US" voice="Polly.Joanna-Neural">');
    expect(body).toContain('Hi &lt;Dial&gt;+1999&lt;/Dial&gt; &amp; welcome');
    expect(body).not.toContain('<Dial>');
  });

  it('renders a keypad menu, a transfer, a hangup and a rejection', () => {
    const { voice } = adapter();
    const { body } = voice.render(
      [
        {
          type: 'gather',
          input: 'dtmf',
          locale: 'en-US',
          prompt: [],
          timeoutSeconds: 5,
          numDigits: 1,
        },
        { type: 'dial', number: '+14155559999', timeoutSeconds: 20 },
        { type: 'hangup' },
        { type: 'reject' },
      ],
      { callId: 'c-2', voiceFor: () => undefined },
    );
    expect(body).toContain('input="dtmf"');
    expect(body).toContain('numDigits="1"');
    expect(body).toContain(
      `<Dial action="${BASE}/dial?call=c-2" method="POST" timeout="20" answerOnBridge="true"><Number>+14155559999</Number></Dial>`,
    );
    expect(body).toContain('<Hangup/>');
    expect(body).toContain('<Reject reason="rejected"/>');
  });

  it('verifies only Twilio’s own signature over the exact URL', () => {
    const { voice } = adapter();
    const params = { CallSid: 'CA1', From: '+14155551234', To: '+14155550000' };
    const url = `${BASE}/incoming`;
    const signature = twilio.getExpectedTwilioSignature(TOKEN, url, params);
    expect(voice.verify(url, params, { 'x-twilio-signature': signature })).toBe(true);
    expect(voice.verify(url, params, {})).toBe(false);
    expect(voice.verify(`${url}?call=x`, params, { 'x-twilio-signature': signature })).toBe(false);
    expect(
      voice.verify(url, { ...params, From: '+10000000000' }, { 'x-twilio-signature': signature }),
    ).toBe(false);
    expect(
      voice.verify(url, params, {
        'x-twilio-signature': twilio.getExpectedTwilioSignature('other', url, params),
      }),
    ).toBe(false);
  });

  it('reads webhook parameters into events', () => {
    const { voice } = adapter();
    expect(
      voice.parse('incoming', { CallSid: 'CA1', From: '+14155551234', To: '+14155550000' }),
    ).toEqual({
      type: 'incoming',
      callRef: 'CA1',
      from: '+14155551234',
      to: '+14155550000',
    });
    expect(
      voice.parse('incoming', { CallSid: 'CA1', From: 'Anonymous', To: '+14155550000' }),
    ).toMatchObject({
      from: null,
    });
    expect(voice.parse('incoming', { From: '+14155551234' })).toBeNull();
    expect(voice.parse('turn', { SpeechResult: 'hello', Digits: '' })).toEqual({
      type: 'turn',
      speech: 'hello',
      digits: null,
    });
    expect(voice.parse('turn', { Digits: '2' })).toEqual({
      type: 'turn',
      speech: null,
      digits: '2',
    });
    expect(voice.parse('dial', { DialCallStatus: 'completed' })).toEqual({
      type: 'dial',
      answered: true,
    });
    expect(voice.parse('dial', { DialCallStatus: 'no-answer' })).toEqual({
      type: 'dial',
      answered: false,
    });
    expect(
      voice.parse('status', { CallSid: 'CA1', CallStatus: 'completed', CallDuration: '42' }),
    ).toEqual({
      type: 'status',
      callRef: 'CA1',
      ended: true,
      durationSeconds: 42,
    });
    expect(voice.parse('status', { CallSid: 'CA1', CallStatus: 'in-progress' })).toMatchObject({
      ended: false,
    });
    expect(
      voice.parse('recording', {
        CallSid: 'CA1',
        RecordingSid: RECORDING,
        RecordingStatus: 'completed',
      }),
    ).toEqual({ type: 'recording', callRef: 'CA1', recordingRef: RECORDING, completed: true });
    expect(voice.parse('recording', { CallSid: 'CA1', RecordingSid: '../../x' })).toBeNull();
  });

  it('buys a local voice number pointed at the webhooks, and releases it', async () => {
    const { voice, created, listed, removed } = adapter();
    const bought = await voice.provisionNumber({
      country: 'US',
      areaCode: 415,
      voiceUrl: `${BASE}/incoming`,
      statusUrl: `${BASE}/status`,
    });
    expect(bought).toEqual({ number: '+14155550000', providerRef: NUMBER_SID });
    expect(listed).toEqual([{ country: 'US', areaCode: 415, voiceEnabled: true, limit: 1 }]);
    expect(created).toEqual([
      {
        phoneNumber: '+14155550000',
        voiceUrl: `${BASE}/incoming`,
        voiceMethod: 'POST',
        statusCallback: `${BASE}/status`,
        statusCallbackMethod: 'POST',
      },
    ]);
    await voice.releaseNumber(NUMBER_SID);
    expect(removed).toEqual([NUMBER_SID]);
    await expect(
      voice.provisionNumber({ country: 'GB', voiceUrl: 'x', statusUrl: 'y' }),
    ).rejects.toThrow(/No number is available in GB/u);
    await expect(voice.releaseNumber('not-a-sid')).rejects.toThrow();
  });

  it('fetches a recording by its id with the account’s credentials, never from a webhook URL', async () => {
    const download = vi.fn<RecordingFetch>(async () => ({
      ok: true,
      status: 200,
      arrayBuffer: async () => new TextEncoder().encode('mp3').buffer as ArrayBuffer,
    }));
    const { voice } = adapter(undefined, download);
    const audio = await voice.fetchRecording(RECORDING);
    expect(audio).toEqual({ data: Buffer.from('mp3'), mimeType: 'audio/mpeg' });
    expect(download).toHaveBeenCalledWith(
      `https://api.twilio.com/2010-04-01/Accounts/AC123/Recordings/${RECORDING}.mp3`,
      { headers: { authorization: `Basic ${Buffer.from(`AC123:${TOKEN}`).toString('base64')}` } },
    );
    await expect(voice.fetchRecording('https://evil.test/x')).rejects.toThrow();
  });

  it('deletes a recording, and one already gone is done', async () => {
    const { voice, removed } = adapter();
    await voice.deleteRecording(RECORDING);
    await voice.deleteRecording('RE00000000000000000000000000000404');
    expect(removed).toEqual([RECORDING]);
  });
});
