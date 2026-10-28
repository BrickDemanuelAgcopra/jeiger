/**
 * TASK-111 · `AIP-1` — the Telnyx TeXML adapter (ADR-175 §5): TeXML rendered
 * by hand (escaping included), Ed25519 signatures checked against a key the
 * test made up, webhook parameters read into events, and the REST calls a
 * number and a recording need — through a fake `fetch`, so nothing reaches
 * Telnyx.
 */

import { describe, expect, it, vi } from 'vitest';

import { TelnyxApiError, type TelnyxFetch } from '../../../../src/common/telnyx/telnyx-api.js';
import { TelephonyRegistry } from '../../../../src/modules/ai/receptionist/telephony/telephony.port.js';
import {
  TelnyxVoiceAdapter,
  type RecordingFetch,
} from '../../../../src/modules/ai/receptionist/telephony/telnyx-voice.adapter.js';
import { telnyxHeaders, telnyxTestKey } from '../../../support/telnyx-signing.js';
import { FakeConfigStore } from '../../business/support/fakes.js';

const BASE = 'https://api.jeiger.test/api/v1/webhooks/voice/telnyx';
const KEY = telnyxTestKey();
const NOW = Date.parse('2026-10-25T10:00:00.000Z');
const ACCOUNT = 'f5586561-8ff0-4291-a51b-c7dfe4139ff9';
const RECORDING = '35094891-3290-4142-b2c2-b2eda57534cf';
const GONE = '00000000-0000-4000-8000-000000000404';
const APPLICATION = '1293384261075731499';

function env(values: Record<string, string | undefined> = {}) {
  const all: Record<string, string | undefined> = {
    TELNYX_API_KEY: 'KEY-test',
    TELNYX_PUBLIC_KEY: KEY.publicKeyBase64,
    TELNYX_OUTBOUND_VOICE_PROFILE_ID: 'ovp-1',
    TELNYX_VOICE_WEBHOOK_BASE_URL: BASE,
    ...values,
  };
  return { optional: (key: string) => all[key] };
}

interface Seen {
  readonly method: string;
  readonly url: string;
  readonly body: unknown;
  readonly authorization: string | undefined;
}

/** One answer of the fake `fetch`: `null` is an empty body (a 204). */
function reply(status: number, json: unknown) {
  return {
    ok: status < 300,
    status,
    text: async () => (json === null ? '' : JSON.stringify(json)),
  };
}

/** Answers like Telnyx for the handful of paths the adapter calls; records each request. */
function fakeTelnyx(options: { readonly orderStatus?: string } = {}) {
  const seen: Seen[] = [];
  const fetchFn: TelnyxFetch = async (url, init) => {
    const body = init.body === undefined ? undefined : (JSON.parse(init.body) as unknown);
    seen.push({ method: init.method, url, body, authorization: init.headers['authorization'] });
    const path = new URL(url).pathname.replace(/^\/v2/u, '');
    if (init.method === 'GET' && path === '/available_phone_numbers') {
      const country = new URL(url).searchParams.get('filter[country_code]');
      return reply(200, { data: country === 'US' ? [{ phone_number: '+14155550000' }] : [] });
    }
    if (init.method === 'POST' && path === '/texml_applications') {
      return reply(201, { data: { id: APPLICATION } });
    }
    if (init.method === 'POST' && path === '/number_orders') {
      return reply(200, { data: { id: 'order-1', status: options.orderStatus ?? 'pending' } });
    }
    if (init.method === 'GET' && path === '/phone_numbers') {
      return reply(200, { data: [{ id: '42', phone_number: '+14155550000' }] });
    }
    if (init.method === 'GET' && path.endsWith(`${RECORDING}.json`)) {
      return reply(200, { sid: RECORDING, media_url: 'https://storage.telnyx.test/r.mp3' });
    }
    if (init.method === 'DELETE' && path.includes(GONE)) {
      return reply(404, { errors: [{ code: '10005', title: 'Resource not found' }] });
    }
    if (init.method === 'DELETE') return reply(204, null);
    return reply(500, { errors: [{ code: 'unexpected', title: path }] });
  };
  return { fetchFn, seen };
}

function adapter(
  values?: Record<string, string | undefined>,
  download?: RecordingFetch,
  order?: { readonly orderStatus?: string },
) {
  const fake = fakeTelnyx(order);
  const registry = new TelephonyRegistry(new FakeConfigStore() as never);
  const voice = new TelnyxVoiceAdapter(
    env(values) as never,
    registry,
    fake.fetchFn,
    download,
    () => NOW,
  );
  voice.onModuleInit();
  return { voice, registry, ...fake };
}

describe('the Telnyx voice adapter (TASK-111 · AIP-1)', () => {
  it('registers itself and is configured only with credentials and the public webhook base', () => {
    const { voice, registry } = adapter();
    expect(registry.byName('telnyx')).toBe(voice);
    expect(voice.isConfigured()).toBe(true);
    expect(voice.webhookUrl('turn')).toBe(`${BASE}/turn`);
    expect(voice.trackingWebhookUrl('incoming')).toBe(`${BASE}/tracking/incoming`);
    expect(adapter({ TELNYX_VOICE_WEBHOOK_BASE_URL: undefined }).voice.isConfigured()).toBe(false);
  });

  it('says which half is missing — and with no Telnyx key at all, both are (TASK-111)', () => {
    expect(adapter().voice.readiness()).toEqual({ credentials: true, webhookBase: true });
    expect(adapter({ TELNYX_VOICE_WEBHOOK_BASE_URL: undefined }).voice.readiness()).toEqual({
      credentials: true,
      webhookBase: false,
    });
    for (const missing of [
      'TELNYX_API_KEY',
      'TELNYX_PUBLIC_KEY',
      'TELNYX_OUTBOUND_VOICE_PROFILE_ID',
    ]) {
      expect(adapter({ [missing]: undefined }).voice.readiness().credentials, missing).toBe(false);
    }
    const bare = adapter({
      TELNYX_API_KEY: undefined,
      TELNYX_PUBLIC_KEY: undefined,
      TELNYX_OUTBOUND_VOICE_PROFILE_ID: undefined,
      TELNYX_VOICE_WEBHOOK_BASE_URL: undefined,
    }).voice;
    expect(bare.readiness()).toEqual({ credentials: false, webhookBase: false });
    expect(bare.isConfigured()).toBe(false);
    expect(() => bare.webhookUrl('incoming')).toThrow(/TELNYX_VOICE_WEBHOOK_BASE_URL/u);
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
        voiceFor: (locale) => (locale === 'en-US' ? 'Telnyx.Ultra.Clara' : undefined),
      },
    );
    expect(contentType).toBe('text/xml');
    expect(body.startsWith('<?xml version="1.0" encoding="UTF-8"?><Response>')).toBe(true);
    expect(body).toContain(
      `<Start><Recording recordingStatusCallback="${BASE}/recording?call=c-1" recordingStatusCallbackMethod="POST" recordingStatusCallbackEvent="completed" track="both" format="mp3"/></Start>`,
    );
    expect(body).toContain(
      `<Gather input="speech" action="${BASE}/turn?call=c-1" timeout="6" language="en-US">`,
    );
    expect(body).toContain('<Say voice="Telnyx.Ultra.Clara" language="en-US">');
    expect(body).toContain('Hi &lt;Dial&gt;+1999&lt;/Dial&gt; &amp; welcome');
    expect(body).not.toContain('<Dial>');
    // Silence is a turn too: whatever Telnyx does with an empty gather, the call comes back.
    expect(body).toContain(`</Gather><Redirect method="POST">${BASE}/turn?call=c-1</Redirect>`);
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
    expect(body).toContain(
      `<Gather input="dtmf" action="${BASE}/turn?call=c-2" timeout="5" numDigits="1"/>`,
    );
    expect(body).toContain(
      `<Dial action="${BASE}/dial?call=c-2" method="POST" timeout="20" answerOnBridge="true"><Number>+14155559999</Number></Dial>`,
    );
    expect(body).toContain('<Hangup/>');
    expect(body).toContain('<Reject reason="rejected"/>');
  });

  it('verifies only a delivery signed with the account’s key, inside the window', () => {
    const { voice } = adapter();
    const raw = Buffer.from('CallSid=v3%3Aabc&From=%2B14155551234&To=%2B14155550000', 'utf8');
    const params = { CallSid: 'v3:abc', From: '+14155551234', To: '+14155550000' };
    const delivery = (headers: Record<string, string>, rawBody: Buffer | undefined = raw) => ({
      url: `${BASE}/incoming`,
      params,
      headers,
      rawBody,
    });
    const at = Math.floor(NOW / 1000);
    expect(voice.verify(delivery(telnyxHeaders(KEY, raw, at)))).toBe(true);
    expect(voice.verify(delivery({}))).toBe(false);
    expect(voice.verify(delivery(telnyxHeaders(telnyxTestKey(), raw, at)))).toBe(false);
    expect(
      voice.verify(
        delivery(telnyxHeaders(KEY, raw, at), Buffer.from('CallSid=v3%3Aother', 'utf8')),
      ),
    ).toBe(false);
    // No bytes kept (a route without `rawBody: true`) is never a pass.
    expect(voice.verify({ ...delivery(telnyxHeaders(KEY, raw, at)), rawBody: undefined })).toBe(
      false,
    );
    expect(voice.verify(delivery(telnyxHeaders(KEY, raw, at - 301)))).toBe(false);
    expect(voice.verify(delivery(telnyxHeaders(KEY, raw, at + 301)))).toBe(false);
    expect(
      adapter({ TELNYX_PUBLIC_KEY: undefined }).voice.verify(delivery(telnyxHeaders(KEY, raw, at))),
    ).toBe(false);
  });

  it('reads TeXML callback parameters into events', () => {
    const { voice } = adapter();
    expect(
      voice.parse('incoming', { CallSid: 'v3:abc', From: '+14155551234', To: '+14155550000' }),
    ).toEqual({ type: 'incoming', callRef: 'v3:abc', from: '+14155551234', to: '+14155550000' });
    // Telnyx's own gather example carries a SIP caller: not a number anybody can call back.
    expect(
      voice.parse('incoming', {
        CallSid: 'v3:abc',
        From: 'Defaultj35z6@sip.telnyx.com',
        To: '+14155550000',
      }),
    ).toMatchObject({ from: null });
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
    // The `<Redirect>` after a silent gather posts neither.
    expect(voice.parse('turn', { CallSid: 'v3:abc' })).toEqual({
      type: 'turn',
      speech: null,
      digits: null,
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
      voice.parse('status', { CallSid: 'v3:abc', CallStatus: 'completed', CallDuration: '45' }),
    ).toEqual({ type: 'status', callRef: 'v3:abc', ended: true, durationSeconds: 45 });
    expect(voice.parse('status', { CallSid: 'v3:abc', CallStatus: 'in-progress' })).toMatchObject({
      ended: false,
    });
    expect(
      voice.parse('recording', {
        CallSid: 'v3:abc',
        AccountSid: ACCOUNT,
        RecordingSid: RECORDING,
        RecordingStatus: 'completed',
      }),
    ).toEqual({
      type: 'recording',
      callRef: 'v3:abc',
      recordingRef: `${ACCOUNT}/${RECORDING}`,
      completed: true,
    });
    expect(
      voice.parse('recording', { CallSid: 'v3:abc', AccountSid: ACCOUNT, RecordingSid: '../../x' }),
    ).toBeNull();
    expect(voice.parse('recording', { CallSid: 'v3:abc', RecordingSid: RECORDING })).toBeNull();
  });

  it('buys a number as a TeXML application of its own pointed at the webhooks, and releases both', async () => {
    const { voice, seen } = adapter();
    const bought = await voice.provisionNumber({
      country: 'US',
      areaCode: 415,
      voiceUrl: `${BASE}/incoming`,
      statusUrl: `${BASE}/status`,
    });
    expect(bought).toEqual({ number: '+14155550000', providerRef: `${APPLICATION}/+14155550000` });

    const search = new URL(seen[0]?.url ?? '');
    expect(search.pathname).toBe('/v2/available_phone_numbers');
    expect([...search.searchParams]).toEqual([
      ['filter[country_code]', 'US'],
      ['filter[phone_number_type]', 'local'],
      ['filter[features][]', 'voice'],
      ['filter[national_destination_code]', '415'],
      ['filter[limit]', '1'],
    ]);
    expect(seen[1]).toMatchObject({
      method: 'POST',
      url: 'https://api.telnyx.com/v2/texml_applications',
      body: {
        voice_url: `${BASE}/incoming`,
        voice_method: 'post',
        status_callback: `${BASE}/status`,
        status_callback_method: 'post',
        outbound: { outbound_voice_profile_id: 'ovp-1' },
      },
      authorization: 'Bearer KEY-test',
    });
    expect(seen[2]).toMatchObject({
      method: 'POST',
      url: 'https://api.telnyx.com/v2/number_orders',
      body: { phone_numbers: [{ phone_number: '+14155550000' }], connection_id: APPLICATION },
    });

    seen.length = 0;
    await voice.releaseNumber(`${APPLICATION}/+14155550000`);
    expect(
      seen.map(
        (request) =>
          `${request.method} ${new URL(request.url).pathname}${new URL(request.url).search}`,
      ),
    ).toEqual([
      'GET /v2/phone_numbers?filter%5Bphone_number%5D=14155550000',
      'DELETE /v2/phone_numbers/42',
      `DELETE /v2/texml_applications/${APPLICATION}`,
    ]);

    await expect(
      voice.provisionNumber({ country: 'GB', voiceUrl: 'x', statusUrl: 'y' }),
    ).rejects.toThrow(/No number is available in GB/u);
    await expect(voice.releaseNumber('not-a-ref')).rejects.toThrow();
    await expect(voice.releaseNumber(`${APPLICATION}/not-a-number`)).rejects.toThrow();
  });

  it('removes the application again when the order fails, so nothing is left behind', async () => {
    const { voice, seen } = adapter(undefined, undefined, { orderStatus: 'failure' });
    await expect(
      voice.provisionNumber({
        country: 'US',
        voiceUrl: `${BASE}/incoming`,
        statusUrl: `${BASE}/status`,
      }),
    ).rejects.toThrow(/refused the order/u);
    expect(seen.at(-1)).toMatchObject({
      method: 'DELETE',
      url: `https://api.telnyx.com/v2/texml_applications/${APPLICATION}`,
    });
  });

  it('fetches a recording through the REST API by its signed ids, sending the key only to Telnyx', async () => {
    const download = vi.fn<RecordingFetch>(async () => ({
      ok: true,
      status: 200,
      arrayBuffer: async () => new TextEncoder().encode('mp3').buffer as ArrayBuffer,
    }));
    const { voice, seen } = adapter(undefined, download);
    const audio = await voice.fetchRecording(`${ACCOUNT}/${RECORDING}`);
    expect(audio).toEqual({ data: Buffer.from('mp3'), mimeType: 'audio/mpeg' });
    expect(seen[0]).toMatchObject({
      method: 'GET',
      url: `https://api.telnyx.com/v2/texml/Accounts/${ACCOUNT}/Recordings/${RECORDING}.json`,
    });
    // The media URL is a storage host, not the API: it gets no credential.
    expect(download).toHaveBeenCalledWith('https://storage.telnyx.test/r.mp3', { headers: {} });
    await expect(voice.fetchRecording('https://evil.test/x')).rejects.toThrow();
    await expect(voice.fetchRecording(RECORDING)).rejects.toThrow();
  });

  it('deletes a recording, and one already gone is done', async () => {
    const { voice, seen } = adapter();
    await voice.deleteRecording(`${ACCOUNT}/${RECORDING}`);
    await voice.deleteRecording(`${ACCOUNT}/${GONE}`);
    expect(seen.map((request) => request.method)).toEqual(['DELETE', 'DELETE']);
    await expect(voice.deleteRecording('nope')).rejects.toThrow();
  });

  it('raises any other vendor failure, so a retention job retries', async () => {
    const registry = new TelephonyRegistry(new FakeConfigStore() as never);
    const voice = new TelnyxVoiceAdapter(
      env() as never,
      registry,
      async () => ({ ok: false, status: 503, text: async () => '' }),
      undefined,
      () => NOW,
    );
    await expect(voice.deleteRecording(`${ACCOUNT}/${RECORDING}`)).rejects.toBeInstanceOf(
      TelnyxApiError,
    );
  });
});
