/**
 * P99a · `AIP-1` — a business configuring its receptionist, getting a number,
 * reading its call log and blocking a caller; and the voice webhook's
 * refusals (404, 503, 403, 400) in front of the call flow.
 */

import {
  BadRequestException,
  ForbiddenException,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_RECEPTIONIST_SETTINGS, type ReceptionistSettingsWrite } from '@jeiger/contracts';

import { ReceptionistCallLogService } from '../../../../src/modules/ai/receptionist/receptionist-call-log.service.js';
import { ReceptionistSettingsService } from '../../../../src/modules/ai/receptionist/receptionist-settings.service.js';
import { ReceptionistWebhookController } from '../../../../src/modules/ai/receptionist/receptionist-webhook.controller.js';
import { ReceptionistRejectedError } from '../../../../src/modules/ai/receptionist/receptionist.errors.js';
import { TelephonyRegistry } from '../../../../src/modules/ai/receptionist/telephony/telephony.port.js';
import { TelnyxVoiceAdapter } from '../../../../src/modules/ai/receptionist/telephony/telnyx-voice.adapter.js';
import { telnyxHeaders, telnyxTestKey } from '../../../support/telnyx-signing.js';
import { FakeConfigStore } from '../../business/support/fakes.js';
import { FakeReceptionistStore, FakeTelephony, FakeVault } from './support/receptionist-fakes.js';

const BUSINESS = '99999999-2222-4000-8000-000000000001';
const OTHER = '99999999-2222-4000-8000-000000000002';
const HOST = '99999999-2222-4000-8000-000000000003';

const rejection = (reason: string) =>
  expect.objectContaining({ name: 'ReceptionistRejectedError', reason });

function setup(options: { allowed?: boolean; country?: string | null; telephony?: boolean } = {}) {
  const store = new FakeReceptionistStore();
  const vault = new FakeVault();
  const telephony = new FakeTelephony();
  const config = new FakeConfigStore({
    'receptionist.telephony_providers': options.telephony === false ? [] : ['fake'],
  } as never);
  const registry = new TelephonyRegistry(config as never);
  registry.register(telephony);
  const facts = {
    businessId: BUSINESS,
    name: 'Luigi’s',
    published: true,
    ownerUserId: 'owner',
    categoryIds: [],
    coordinates: null,
    country: options.country === undefined ? 'US' : options.country,
    timezone: null,
  };
  const access = {
    facts: vi.fn(async (id: string) => (id === BUSINESS ? facts : undefined)),
    assertAllowed: vi.fn(async (id: string) => {
      if (id !== BUSINESS) throw new ReceptionistRejectedError('not_found', 'Not found.');
      if (options.allowed === false) {
        throw new ReceptionistRejectedError('not_eligible', 'no', { featureKey: 'receptionist' });
      }
      return facts;
    }),
  };
  const settings = new ReceptionistSettingsService(
    store as never,
    access as never,
    config as never,
    registry,
    vault,
  );
  const log = new ReceptionistCallLogService(store as never, vault);
  return { store, telephony, settings, log, access };
}

const on: ReceptionistSettingsWrite = {
  ...DEFAULT_RECEPTIONIST_SETTINGS,
  enabled: true,
  agentName: 'Gia',
  languages: ['es-US'],
  greetings: [{ locale: 'es-US', text: '¡Hola! Luigi’s.' }],
  transferNumber: '+14155559999',
  faq: [{ question: 'Parking?', answer: 'Free lot.' }],
};

describe('receptionist settings (P99a · AIP-1)', () => {
  it('reads the defaults for a business that saved nothing', async () => {
    const h = setup();
    expect(await h.settings.view(BUSINESS)).toEqual({
      businessId: BUSINESS,
      settings: DEFAULT_RECEPTIONIST_SETTINGS,
      number: null,
      updatedAt: null,
    });
  });

  it('switching it on asks the owner’s add-on, seals the transfer number and reads it back', async () => {
    const h = setup();
    const saved = await h.settings.save(BUSINESS, on, HOST);
    expect(h.access.assertAllowed).toHaveBeenCalledWith(BUSINESS);
    expect(saved.settings).toEqual(on);
    const row = h.store.settingsRows.get(BUSINESS);
    expect(row?.updatedBy).toBe(HOST);
    expect(row?.transferPhoneEncrypted?.toString()).toBe(
      'receptionist_settings.transfer_phone|+14155559999',
    );
  });

  it('refuses switching it on without the add-on, and never refuses switching it off', async () => {
    const h = setup({ allowed: false });
    await expect(h.settings.save(BUSINESS, on, HOST)).rejects.toEqual(rejection('not_eligible'));
    await expect(h.settings.save(BUSINESS, { ...on, enabled: false }, HOST)).resolves.toMatchObject(
      {
        settings: { enabled: false },
      },
    );
    expect(await h.settings.disable(BUSINESS, HOST)).toMatchObject({
      settings: { enabled: false },
    });
  });

  it('disable turns a running receptionist off and keeps the rest', async () => {
    const h = setup();
    await h.settings.save(BUSINESS, on, HOST);
    const off = await h.settings.disable(BUSINESS, HOST);
    expect(off.settings).toEqual({ ...on, enabled: false });
    await expect(h.settings.disable(OTHER, HOST)).rejects.toEqual(rejection('not_found'));
  });

  it('refuses a language or voice the platform cannot serve, naming the field', async () => {
    const h = setup();
    await expect(
      h.settings.save(BUSINESS, { ...on, languages: ['fr-FR'], greetings: [] }, HOST),
    ).rejects.toEqual(
      expect.objectContaining({ reason: 'invalid', details: { field: 'languages.0' } }),
    );
    await expect(h.settings.save(BUSINESS, { ...on, voice: 'robot' }, HOST)).rejects.toEqual(
      expect.objectContaining({ reason: 'invalid', details: { field: 'voice' } }),
    );
    await expect(
      h.settings.save(BUSINESS, { ...on, mode: 'after_hours', transferNumber: null }, HOST),
    ).rejects.toEqual(
      expect.objectContaining({ reason: 'invalid', details: { field: 'transferNumber' } }),
    );
    expect(h.store.settingsRows.size).toBe(0);
  });
});

describe('the dedicated number', () => {
  it('is bought in the listing’s country, pointed at the voice webhooks, once', async () => {
    const h = setup();
    const number = await h.settings.provisionNumber(BUSINESS, { areaCode: 415 }, HOST);
    expect(number).toMatchObject({ number: '+14155550001', provider: 'fake' });
    expect(h.telephony.provisioned).toEqual([
      {
        country: 'US',
        areaCode: 415,
        voiceUrl: 'https://api.jeiger.test/api/v1/webhooks/voice/fake/incoming',
        statusUrl: 'https://api.jeiger.test/api/v1/webhooks/voice/fake/status',
      },
    ]);
    await expect(h.settings.provisionNumber(BUSINESS, {}, HOST)).rejects.toEqual(
      rejection('number_exists'),
    );
    expect(h.telephony.provisioned).toHaveLength(1);
    expect((await h.settings.view(BUSINESS)).number?.number).toBe('+14155550001');
  });

  it('gives back a number that lost a purchase race rather than paying for two', async () => {
    const h = setup();
    const original = h.store.liveNumberOf.bind(h.store);
    let first = true;
    h.store.liveNumberOf = async (id) => {
      if (first) {
        first = false;
        // Another request buys one between the check and the insert.
        await h.store.insertNumber({
          businessId: BUSINESS,
          number: '+14155550999',
          provider: 'fake',
          providerRef: 'other',
        });
        return null;
      }
      return original(id);
    };
    await expect(h.settings.provisionNumber(BUSINESS, {}, HOST)).rejects.toEqual(
      rejection('number_exists'),
    );
    expect(h.telephony.released).toEqual(['ref-1']);
  });

  it('refuses without the add-on, without a country, and without a provider', async () => {
    await expect(
      setup({ allowed: false }).settings.provisionNumber(BUSINESS, {}, HOST),
    ).rejects.toEqual(rejection('not_eligible'));
    await expect(
      setup({ country: null }).settings.provisionNumber(BUSINESS, {}, HOST),
    ).rejects.toEqual(rejection('no_country'));
    await expect(
      setup({ telephony: false }).settings.provisionNumber(BUSINESS, {}, HOST),
    ).rejects.toEqual(rejection('telephony_unavailable'));
  });

  it('releases the number at its provider, never gated', async () => {
    const h = setup();
    await h.settings.provisionNumber(BUSINESS, {}, HOST);
    await h.settings.releaseNumber(BUSINESS);
    expect(h.telephony.released).toEqual(['ref-1']);
    expect(await h.store.liveNumberOf(BUSINESS)).toBeNull();
    await expect(h.settings.releaseNumber(BUSINESS)).rejects.toEqual(rejection('no_number'));
  });
});

describe('the call log', () => {
  async function seeded() {
    const h = setup();
    const vault = new FakeVault();
    const open = async (
      ref: string,
      minutesAgo: number,
      from: string | null,
      outcome: 'message' | 'answered',
    ) =>
      (
        await h.store.openCall({
          businessId: BUSINESS,
          numberId: 'n',
          provider: 'fake',
          providerCallId: ref,
          callerPhoneEncrypted:
            from === null ? null : vault.seal('receptionist_calls.caller_phone', from).envelope,
          callerIndex: from === null ? null : `idx:${from}`,
          status: 'completed',
          outcome,
          language: 'en-US',
          state: null,
          lastActions: [],
          startedAt: new Date(Date.parse('2026-09-29T12:00:00Z') - minutesAgo * 60_000),
        })
      ).row;
    const a = await open('a', 30, '+14155551234', 'message');
    const b = await open('b', 20, null, 'answered');
    const c = await open('c', 10, '+14155551234', 'answered');
    await h.store.openCall({
      businessId: OTHER,
      numberId: 'n2',
      provider: 'fake',
      providerCallId: 'z',
      callerPhoneEncrypted: null,
      callerIndex: null,
      status: 'completed',
      outcome: 'answered',
      language: 'en-US',
      state: null,
      lastActions: [],
      startedAt: new Date('2026-09-29T12:00:00Z'),
    });
    return { ...h, a, b, c };
  }

  it('pages newest first with the caller’s number to call back', async () => {
    const h = await seeded();
    const first = await h.log.list(BUSINESS, { limit: 2 });
    expect(first.calls.map((call) => call.id)).toEqual([h.c.id, h.b.id]);
    expect(first.calls[0]?.callerNumber).toBe('+14155551234');
    expect(first.calls[1]?.callerNumber).toBeNull();
    const second = await h.log.list(BUSINESS, { limit: 2, before: first.next });
    expect(second).toMatchObject({ next: null });
    expect(second.calls.map((call) => call.id)).toEqual([h.a.id]);
    expect((await h.log.list(BUSINESS, { outcome: 'message' })).calls).toHaveLength(1);
  });

  it('blocks and unblocks a caller by the call, and marks every call from them', async () => {
    const h = await seeded();
    await h.log.block(BUSINESS, h.a.id, HOST);
    expect(h.store.blocked.get(`${BUSINESS}|idx:+14155551234`)).toBe(HOST);
    const calls = (await h.log.list(BUSINESS, {})).calls;
    expect(
      calls
        .filter((call) => call.blocked)
        .map((call) => call.id)
        .toSorted(),
    ).toEqual([h.a.id, h.c.id].toSorted());
    await expect(h.log.block(BUSINESS, h.b.id, HOST)).rejects.toEqual(rejection('caller_unknown'));
    await h.log.unblock(BUSINESS, h.c.id);
    expect(h.store.blocked.size).toBe(0);
  });

  it('never shows another business’s call', async () => {
    const h = await seeded();
    const foreign = h.store.calls.find((call) => call.businessId === OTHER);
    await expect(h.log.detail(BUSINESS, foreign?.id ?? '')).rejects.toEqual(rejection('not_found'));
    await expect(h.log.block(BUSINESS, foreign?.id ?? '', HOST)).rejects.toEqual(
      rejection('not_found'),
    );
  });

  it('counts calls and minutes by outcome', async () => {
    const h = await seeded();
    const figures = await h.log.analytics(BUSINESS, { days: 7 }, new Date('2026-09-29T13:00:00Z'));
    expect(figures).toMatchObject({ days: 7, calls: 3, minutes: 0 });
    expect(figures.byOutcome).toMatchObject({ message: 1, answered: 2, spam: 0 });
  });
});

describe('the voice webhook (P99a · AIP-1; Telnyx since TASK-111)', () => {
  const BASE = 'https://api.jeiger.test/api/v1/webhooks/voice/telnyx';
  const KEY = telnyxTestKey();

  function controller(base: string | null = BASE) {
    const values: Record<string, string | undefined> = {
      TELNYX_API_KEY: 'KEY-test',
      TELNYX_PUBLIC_KEY: KEY.publicKeyBase64,
      TELNYX_OUTBOUND_VOICE_PROFILE_ID: 'ovp-1',
      TELNYX_VOICE_WEBHOOK_BASE_URL: base ?? undefined,
    };
    const env = { optional: (key: string) => values[key] };
    const registry = new TelephonyRegistry(new FakeConfigStore() as never);
    new TelnyxVoiceAdapter(env as never, registry).onModuleInit();
    const handle = vi.fn(async () => ({ contentType: 'text/xml', body: '<Response/>' }));
    return {
      webhook: new ReceptionistWebhookController(registry, { handle } as never),
      handle,
    };
  }

  /** A TeXML callback as Express hands it over: the parsed form and the bytes Telnyx signed. */
  function delivery(params: Record<string, string>, originalUrl: string) {
    const rawBody = Buffer.from(new URLSearchParams(params).toString(), 'utf8');
    return {
      request: { body: params, rawBody, originalUrl },
      headers: telnyxHeaders(KEY, rawBody),
    };
  }

  const params = { CallSid: 'v3:abc', From: '+14155551234', To: '+14155550000' };

  it('answers a signed call event with the provider’s markup', async () => {
    const { webhook, handle } = controller();
    const { request, headers } = delivery(params, '/api/v1/webhooks/voice/telnyx/incoming');
    const types: string[] = [];
    const body = await webhook.voice('telnyx', 'incoming', undefined, request, headers, {
      type: (value: string) => types.push(value),
    });
    expect(body).toBe('<Response/>');
    expect(types).toEqual(['text/xml']);
    expect(handle).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'telnyx' }),
      { type: 'incoming', callRef: 'v3:abc', from: '+14155551234', to: '+14155550000' },
      null,
    );
  });

  it('passes the call id of the URL it was called with on', async () => {
    const { webhook, handle } = controller();
    const call = '99999999-2222-4000-8000-00000000000c';
    const { request, headers } = delivery(
      { SpeechResult: 'hello' },
      `/api/v1/webhooks/voice/telnyx/turn?call=${call}`,
    );
    await webhook.voice('telnyx', 'turn', call, request, headers);
    expect(handle).toHaveBeenCalledWith(
      expect.anything(),
      { type: 'turn', speech: 'hello', digits: null },
      call,
    );
  });

  it('refuses an unknown provider or event, an unconfigured deployment, a forgery and a malformed event', async () => {
    const { webhook, handle } = controller();
    const { request, headers } = delivery(params, '/x');
    await expect(
      webhook.voice('acme', 'incoming', undefined, request, headers),
    ).rejects.toBeInstanceOf(NotFoundException);
    await expect(
      webhook.voice('telnyx', 'nope', undefined, request, headers),
    ).rejects.toBeInstanceOf(NotFoundException);
    // Twilio's adapter is gone: its path is an unknown provider, not a 503.
    await expect(
      webhook.voice('twilio', 'incoming', undefined, request, headers),
    ).rejects.toBeInstanceOf(NotFoundException);
    await expect(
      controller(null).webhook.voice('telnyx', 'incoming', undefined, request, headers),
    ).rejects.toBeInstanceOf(ServiceUnavailableException);
    await expect(
      webhook.voice('telnyx', 'incoming', undefined, request, {
        ...headers,
        'telnyx-signature-ed25519': 'forged',
      }),
    ).rejects.toBeInstanceOf(ForbiddenException);
    await expect(
      webhook.voice(
        'telnyx',
        'incoming',
        undefined,
        request,
        telnyxHeaders(KEY, request.rawBody, Math.floor(Date.now() / 1000) - 301),
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
    const bad = delivery({ From: '+14155551234' }, '/x');
    await expect(
      webhook.voice('telnyx', 'incoming', undefined, bad.request, bad.headers),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(handle).not.toHaveBeenCalled();
  });
});

describe('the settings form’s catalogue (P99c · AIP-1)', () => {
  it('offers the configured languages and voices, each voice by the languages it speaks', async () => {
    const h = setup();
    const catalogue = await h.settings.catalogue(BUSINESS);
    expect(catalogue.languages.map((language) => language.locale)).toEqual(['en-US', 'es-US']);
    expect(catalogue.voices.map((voice) => voice.key)).toEqual(['warm', 'calm']);
    for (const voice of catalogue.voices) {
      expect(voice.locales).toEqual(['en-US', 'es-US']);
      // The provider's own voice ids stay on the server.
      expect(JSON.stringify(voice)).not.toMatch(/Polly/u);
    }
    expect(catalogue.numbersAvailable).toBe(true);
  });

  it('says what a caller hears when nothing is written, with the saved agent name', async () => {
    const h = setup();
    await h.settings.save(BUSINESS, on, HOST);
    const { spoken } = await h.settings.catalogue(BUSINESS);
    expect(spoken[0]).toEqual({
      locale: 'en-US',
      greeting: 'Thanks for calling Luigi’s. This is Gia. How can I help you?',
      recordingDisclosure: 'This call may be recorded and transcribed.',
    });
    expect(spoken[1]?.locale).toBe('es-US');
    expect(spoken[1]?.greeting).toContain('Gia');
  });

  it('every language and voice it offers is one a save accepts (the write’s own resolution)', async () => {
    const h = setup();
    const catalogue = await h.settings.catalogue(BUSINESS);
    for (const voice of catalogue.voices) {
      for (const locale of voice.locales) {
        // oxlint-disable-next-line no-await-in-loop -- one save at a time, on one row.
        await expect(
          h.settings.save(
            BUSINESS,
            { ...on, voice: voice.key, locale, languages: [], greetings: [] },
            HOST,
          ),
        ).resolves.toMatchObject({ settings: { voice: voice.key, locale } });
      }
    }
    await expect(
      h.settings.save(BUSINESS, { ...on, locale: 'fr-FR', languages: [], greetings: [] }, HOST),
    ).rejects.toEqual(rejection('invalid'));
  });

  it('says no number can be bought when no provider is configured, and 404s a stranger', async () => {
    expect((await setup({ telephony: false }).settings.catalogue(BUSINESS)).numbersAvailable).toBe(
      false,
    );
    await expect(setup().settings.catalogue(OTHER)).rejects.toEqual(rejection('not_found'));
  });
});
