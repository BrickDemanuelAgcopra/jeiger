/**
 * P99a · `AIP-1` — **acceptance: call-flow tests with mocked telephony and a
 * mocked LLM.**
 *
 * The telephony provider is `FakeTelephony` (it renders the neutral actions as
 * JSON, so each assertion is about what the caller would hear); the model is
 * mocked **through the real `AiService`** (the P84a rule), so the claims about
 * what a vendor is sent — the listing's words, the FAQ entries closest to what
 * was said, the utterance, and never the caller's number — are claims about
 * the engine's request, not about a fake port.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_RECEPTIONIST_SETTINGS,
  type ReceptionistSettingsWrite,
  type ReceptionistSkillResult,
} from '@jeiger/contracts';

import { AiService } from '../../../../src/modules/ai/ai.service.js';
import { GuardrailsService } from '../../../../src/modules/ai/guardrails/guardrails.service.js';
import { ReceptionistCallService } from '../../../../src/modules/ai/receptionist/receptionist-call.service.js';
import { ReceptionistCallLogService } from '../../../../src/modules/ai/receptionist/receptionist-call-log.service.js';
import { ReceptionistSettingsService } from '../../../../src/modules/ai/receptionist/receptionist-settings.service.js';
import { ReceptionistSkillRegistry } from '../../../../src/modules/ai/receptionist/receptionist-skill.registry.js';
import { TelephonyRegistry } from '../../../../src/modules/ai/receptionist/telephony/telephony.port.js';
import { openIntegrationGate } from '../../../support/integration-gate.js';
import { FakeConfigStore } from '../../business/support/fakes.js';
import {
  FakeEntitlements,
  FakePromptStore,
  FakeProviderRegistry,
  FakeUsageService,
  promptRow,
} from '../support/ai-fakes.js';
import {
  FakeReceptionistStore,
  FakeTelephony,
  FakeVault,
  ScriptedAiProvider,
  heard,
  spokenIn,
  turnJson,
} from './support/receptionist-fakes.js';

const BUSINESS = '99999999-0000-4000-8000-000000000001';
const OWNER = '99999999-0000-4000-8000-000000000002';
const LINE = '+14155550000';
const CALLER = '+14155551234';
const TRANSFER = '+14155559999';
const NOW = new Date('2026-09-29T20:00:00Z');

const FAQ = [
  { question: 'Do you deliver?', answer: 'Within five miles, 5–10pm.' },
  { question: 'Is there parking?', answer: 'Free lot behind the building.' },
  { question: 'Do you take large groups?', answer: 'Up to twenty with a day’s notice.' },
];

const VOICES = [
  {
    key: 'warm',
    label: 'Warm',
    voices: {
      'en-US': { fake: 'Voice.En' },
      'es-US': { fake: 'Voice.Es' },
    },
  },
];

interface Options {
  settings?: Partial<ReceptionistSettingsWrite>;
  allowed?: boolean;
  open?: boolean | null;
  script?: string[];
  prompts?: 'registered' | 'none';
  engine?: 'real' | 'never';
  config?: Record<string, unknown>;
}

function setup(options: Options = {}) {
  const store = new FakeReceptionistStore();
  const vault = new FakeVault();
  const telephony = new FakeTelephony();
  const config = new FakeConfigStore({
    'ai.model_pricing': {},
    'receptionist.telephony_providers': ['fake'],
    'receptionist.voices': VOICES,
    'receptionist.turn_timeout_ms': 500,
    ...options.config,
  } as never);
  const facts = {
    businessId: BUSINESS,
    name: 'Luigi’s',
    published: true,
    ownerUserId: OWNER,
    categoryIds: ['category-restaurants'],
    coordinates: null,
    country: 'US',
    timezone: 'America/Los_Angeles',
  };
  const access = {
    facts: vi.fn(async (id: string) => (id === BUSINESS ? facts : undefined)),
    allows: vi.fn(async (f: unknown) => f !== undefined && options.allowed !== false),
    assertAllowed: vi.fn(async () => facts),
    ownerContext: vi.fn(async () => ({
      userId: OWNER,
      audience: 'business' as const,
      roles: ['business_owner'],
      categoryIds: facts.categoryIds,
      country: 'US',
    })),
  };
  const registry = new TelephonyRegistry(config as never);
  registry.register(telephony);
  const settings = new ReceptionistSettingsService(
    store as never,
    access as never,
    config as never,
    registry,
    vault,
  );
  const provider = new ScriptedAiProvider(
    options.script ?? [turnJson({ reply: 'Sure.', action: 'answer' })],
  );
  const entitlements = new FakeEntitlements();
  const prompts =
    options.prompts === 'none'
      ? []
      : [
          promptRow({
            key: 'receptionist.turn',
            featureKey: 'receptionist',
            template:
              '{{businessName}} {{agentName}} {{language}}\n{{grounding}}\nFAQ:\n{{faq}}\nLEAD:\n{{leadQuestions}}\nLINKS: {{links}}\nSKILLS:\n{{skills}}\nHISTORY:\n{{history}}\nCALLER: {{utterance}}',
          } as never),
        ];
  const ai = new AiService(
    new FakePromptStore(prompts) as never,
    new FakeProviderRegistry(provider) as never,
    new GuardrailsService(),
    new FakeUsageService() as never,
    config as never,
    entitlements as never,
    openIntegrationGate(),
  );
  const engine =
    options.engine === 'never'
      ? { isEnabled: async () => true, run: () => new Promise(() => undefined) }
      : ai;
  const skills = new ReceptionistSkillRegistry();
  const triggers: {
    templateKey: string;
    recipients: unknown[];
    variables: Record<string, unknown>;
    idempotencyKey?: string;
  }[] = [];
  const notifications = {
    trigger: vi.fn(async (trigger: (typeof triggers)[number]) => {
      triggers.push(trigger);
      return { notificationId: 'n', enqueued: 1 };
    }),
  };
  const added: { queue: string; name: string; data: unknown; key?: string }[] = [];
  const queues = {
    add: vi.fn(
      async (queue: string, name: string, data: unknown, opts: { idempotencyKey?: string }) => {
        if (added.some((job) => job.key !== undefined && job.key === opts.idempotencyKey)) return;
        added.push({ queue, name, data, key: opts.idempotencyKey });
      },
    ),
  };
  const qa = {
    grounding: vi.fn(async () => ({
      name: 'Luigi’s',
      description: 'Neighbourhood trattoria.',
      specialties: ['Wood-fired pizza'],
      history: null,
      highlights: [],
      priceLevel: 2,
      address: '1 Main St, Springfield',
      attributes: [{ label: 'Wi-Fi', value: 'Free' }],
      hours: ['Mon 17:00–22:00'],
    })),
    facts: vi.fn(),
  };
  const openState = { isOpenAt: vi.fn(async () => options.open ?? false) };
  const calls = new ReceptionistCallService(
    store as never,
    settings,
    access as never,
    skills,
    config as never,
    notifications as never,
    queues as never,
    vault,
    qa as never,
    openState,
    engine as never,
  );
  const log = new ReceptionistCallLogService(store as never, vault);

  store.numbers.push({
    id: '99999999-0000-4000-8000-0000000000aa',
    businessId: BUSINESS,
    number: LINE,
    provider: 'fake',
    providerRef: 'ref-line',
    createdAt: NOW,
    releasedAt: null,
  });
  const configured: ReceptionistSettingsWrite = {
    ...DEFAULT_RECEPTIONIST_SETTINGS,
    enabled: true,
    faq: FAQ,
    leadQuestions: ['What size is your party?', 'Which evening?'],
    transferNumber: TRANSFER,
    appointmentUrl: 'https://luigis.test/book?src=phone&x=1',
    voice: 'warm',
    ...options.settings,
  };
  void store.saveSettings({
    businessId: BUSINESS,
    ...configured,
    transferPhoneEncrypted:
      configured.transferNumber === null
        ? null
        : vault.seal('receptionist_settings.transfer_phone', configured.transferNumber).envelope,
    updatedBy: OWNER,
  });

  let callSequence = 0;
  const ring = async (from: string | null = CALLER, callRef?: string) => {
    callSequence += 1;
    return heard(
      await calls.handle(
        telephony,
        { type: 'incoming', callRef: callRef ?? `CA${callSequence}`, from, to: LINE },
        null,
        NOW,
      ),
    );
  };
  const say = async (callId: string, speech: string | null, digits: string | null = null) =>
    heard(await calls.handle(telephony, { type: 'turn', speech, digits }, callId, NOW));
  const dial = async (callId: string, answered: boolean) =>
    heard(await calls.handle(telephony, { type: 'dial', answered }, callId, NOW));
  const end = async (callRef: string, durationSeconds = 95) =>
    calls.handle(telephony, { type: 'status', callRef, ended: true, durationSeconds }, null, NOW);

  return {
    store,
    telephony,
    provider,
    entitlements,
    calls,
    log,
    skills,
    triggers,
    added,
    access,
    openState,
    ring,
    say,
    dial,
    end,
  };
}

type Harness = ReturnType<typeof setup>;

const types = (rendered: { actions: { type: string }[] }) => rendered.actions.map((a) => a.type);

describe('a call to the AI receptionist (P99a · AIP-1)', () => {
  let h: Harness;

  beforeEach(() => {
    h = setup({
      script: [turnJson({ reply: 'Yes — a free lot behind the building.', action: 'answer' })],
    });
  });

  it('greets, answers an FAQ question grounded in the listing, and listens again', async () => {
    const greeting = await h.ring();
    expect(greeting.callId).not.toBeNull();
    expect(spokenIn(greeting)).toEqual([
      'Thanks for calling Luigi’s. This is Alex. How can I help you?',
    ]);
    expect(greeting.voices['en-US']).toBe('Voice.En');

    const answer = await h.say(greeting.callId as string, 'Is there any parking nearby?');
    expect(spokenIn(answer)).toEqual(['Yes — a free lot behind the building.']);
    expect(types(answer)).toEqual(['gather']);

    // What the vendor was actually sent.
    const prompt = h.provider.lastPrompt;
    expect(prompt).toContain('CALLER: Is there any parking nearby?');
    expect(prompt).toContain('Name: Luigi’s');
    expect(prompt).toContain('Mon 17:00–22:00');
    expect(prompt.indexOf('Q: Is there parking?')).toBeLessThan(
      prompt.indexOf('Q: Do you deliver?'),
    );
    expect(prompt).toContain('LINKS: appointment');
    expect(prompt).not.toContain(CALLER);
    // Asked of the owner's plan, by the prompt row's own key.
    expect(h.entitlements.asked.map((a) => a.featureKey)).toContain('receptionist');

    const row = await h.store.callById(greeting.callId as string);
    expect(row?.outcome).toBe('answered');
    expect(row?.state?.history).toEqual([
      { role: 'caller', text: 'Is there any parking nearby?' },
      { role: 'agent', text: 'Yes — a free lot behind the building.' },
    ]);
  });

  it('takes a message, hangs up, and tells the owner once the call ends', async () => {
    h = setup({
      script: [
        turnJson({
          reply: 'I’ll pass that on to Maria.',
          action: 'take_message',
          message: 'Sam is running 20 minutes late for the 8pm table',
          callerName: 'Sam',
        }),
      ],
    });
    const greeting = await h.ring(CALLER, 'CA-msg');
    const bye = await h.say(greeting.callId as string, 'Tell Maria I’m running late');
    expect(types(bye)).toEqual(['say', 'say', 'hangup']);
    expect(spokenIn(bye)).toEqual([
      'I’ll pass that on to Maria.',
      'Thank you. I’ve passed your message on.',
    ]);

    await h.end('CA-msg');
    await h.end('CA-msg'); // a redelivered status tells nobody twice
    const told = h.triggers.filter((t) => t.templateKey === 'business.receptionist_message');
    expect(told).toHaveLength(1);
    expect(told[0]?.recipients).toEqual([{ userId: OWNER }]);
    expect(told[0]?.variables).toMatchObject({ callerName: 'Sam', outcome: 'left a message' });

    const detail = await h.log.detail(BUSINESS, greeting.callId as string);
    expect(detail).toMatchObject({
      outcome: 'message',
      status: 'completed',
      message: 'Sam is running 20 minutes late for the 8pm table',
      callerName: 'Sam',
      callerNumber: CALLER,
      durationSeconds: 95,
    });
    // An unrecorded call the AI worked is summarised from its turns.
    expect(h.added).toEqual([
      expect.objectContaining({ queue: 'receptionist', name: 'receptionist-summary' }),
    ]);
  });

  it('qualifies a lead over several turns, merging the answers', async () => {
    h = setup({
      script: [
        turnJson({
          reply: 'Lovely. Which evening?',
          action: 'qualify_lead',
          lead: [{ question: 'What size is your party?', answer: '12' }],
        }),
        turnJson({
          reply: 'Friday works. Anything else?',
          action: 'qualify_lead',
          lead: [
            { question: 'Which evening?', answer: 'Friday' },
            { question: 'What size is your party?', answer: '14' },
          ],
        }),
        turnJson({ reply: 'Thanks, goodbye!', action: 'goodbye' }),
      ],
    });
    const call = (await h.ring()).callId as string;
    await h.say(call, 'Twelve of us, for a birthday');
    await h.say(call, 'Friday — actually fourteen');
    const bye = await h.say(call, 'No, that’s all');
    expect(types(bye)).toEqual(['say', 'hangup']);
    const row = await h.store.callById(call);
    expect(row?.outcome).toBe('lead');
    expect(row?.lead).toEqual([
      { question: 'What size is your party?', answer: '14' },
      { question: 'Which evening?', answer: 'Friday' },
    ]);
  });

  it('transfers to the business, and takes a message when nobody answers', async () => {
    h = setup({ script: [turnJson({ reply: 'One moment.', action: 'transfer' })] });
    const call = (await h.ring()).callId as string;
    const transferring = await h.say(call, 'Can I talk to a person?');
    expect(transferring.actions).toEqual([
      { type: 'say', line: { text: 'Connecting you now. Please hold.', locale: 'en-US' } },
      { type: 'dial', number: TRANSFER, timeoutSeconds: 20 },
    ]);
    const missed = await h.dial(call, false);
    expect(spokenIn(missed)[0]).toMatch(/Nobody is free/u);
    const taken = await h.say(call, 'Please call Sam back about Friday');
    expect(types(taken)).toEqual(['say', 'hangup']);
    expect((await h.store.callById(call))?.outcome).toBe('message');
  });

  it('a transfer somebody answers is listed as transferred', async () => {
    h = setup({ script: [turnJson({ reply: 'One moment.', action: 'transfer' })] });
    const call = (await h.ring()).callId as string;
    await h.say(call, 'A person please');
    expect(types(await h.dial(call, true))).toEqual(['hangup']);
    expect((await h.store.callById(call))?.outcome).toBe('transferred');
  });

  it('texts the caller the appointment link, once, to the number they called from', async () => {
    h = setup({
      script: [
        turnJson({
          reply: 'I’ve texted you the booking page.',
          action: 'send_link',
          link: 'appointment',
        }),
      ],
    });
    const call = (await h.ring()).callId as string;
    await h.say(call, 'Can you text me the booking link?');
    const texts = h.triggers.filter((t) => t.templateKey === 'business.receptionist_link');
    expect(texts).toHaveLength(1);
    expect(texts[0]).toMatchObject({
      recipients: [{ phone: CALLER, locale: 'en-US' }],
      variables: {
        businessName: 'Luigi’s',
        label: 'Here is the link you asked for:',
        url: 'https://luigis.test/book?src=phone&x=1',
      },
    });
    const row = await h.store.callById(call);
    expect(row?.links).toEqual(['appointment']);
    expect(row?.outcome).toBe('link_sent');
  });

  it('refuses a link the business has not set, and texts nothing', async () => {
    h = setup({
      settings: { appointmentUrl: null },
      script: [turnJson({ reply: 'Texted!', action: 'send_link', link: 'appointment' })],
    });
    const call = (await h.ring()).callId as string;
    const answer = await h.say(call, 'Text me the link');
    expect(spokenIn(answer)[0]).toMatch(/can’t do that by phone/u);
    expect(h.triggers.filter((t) => t.templateKey === 'business.receptionist_link')).toEqual([]);
  });

  it('runs a skill the business has and speaks its answer', async () => {
    h = setup({
      script: [
        turnJson({
          reply: 'Let me check.',
          action: 'skill',
          skill: { key: 'host.current_wait', input: { partySize: 2 } },
        }),
      ],
    });
    const run = vi.fn(async (): Promise<ReceptionistSkillResult> => ({
      spoken: 'About fifteen minutes for two.',
    }));
    h.skills.register({
      key: 'host.current_wait',
      description: 'The current wait for a party size. Input: partySize.',
      availableFor: async (id) => id === BUSINESS,
      run,
    });
    const call = (await h.ring()).callId as string;
    const answer = await h.say(call, 'How long is the wait for two?');
    expect(spokenIn(answer)).toEqual(['About fifteen minutes for two.']);
    expect(run).toHaveBeenCalledWith(
      { partySize: 2 },
      expect.objectContaining({ businessId: BUSINESS, callerNumber: CALLER, language: 'en-US' }),
    );
    expect(h.provider.lastPrompt).toContain('host.current_wait: The current wait');
    expect((await h.store.callById(call))?.outcome).toBe('skill');
  });

  it('a skill the model invented is "I can’t do that", and nothing runs', async () => {
    h = setup({
      script: [
        turnJson({ reply: 'Done.', action: 'skill', skill: { key: 'host.refund', input: {} } }),
      ],
    });
    const call = (await h.ring()).callId as string;
    expect(spokenIn(await h.say(call, 'Refund me'))[0]).toMatch(/can’t do that by phone/u);
  });
});

describe('when the model cannot answer', () => {
  it('an unregistered prompt asks for a message and keeps what the caller says', async () => {
    const h = setup({ prompts: 'none' });
    const call = (await h.ring()).callId as string;
    const fallback = await h.say(call, 'Hi, are you open?');
    expect(spokenIn(fallback)[0]).toMatch(/can’t answer that right now/u);
    expect(h.provider.callCount).toBe(0);
    const taken = await h.say(call, 'This is Ana, please call me back');
    expect(types(taken)).toEqual(['say', 'hangup']);
    expect((await h.store.callById(call))?.message).toBe('This is Ana, please call me back');
  });

  it('prose instead of the JSON contract is the same fallback', async () => {
    const h = setup({ script: ['Sure! We open at five.'] });
    const call = (await h.ring()).callId as string;
    expect((await h.say(call, 'When do you open?')).actions[0]).toMatchObject({ type: 'gather' });
    expect((await h.store.callById(call))?.state?.phase).toBe('message');
  });

  it('a model that never answers is abandoned at the turn timeout, not by the provider', async () => {
    const h = setup({ engine: 'never' });
    const call = (await h.ring()).callId as string;
    const started = Date.now();
    const fallback = await h.say(call, 'Hello?');
    expect(Date.now() - started).toBeLessThan(2_000);
    expect(spokenIn(fallback)[0]).toMatch(/can’t answer that right now/u);
  });
});

describe('who gets through', () => {
  it('an unknown number hears "not in service" and nothing is kept', async () => {
    const h = setup();
    const rendered = heard(
      await h.calls.handle(
        h.telephony,
        { type: 'incoming', callRef: 'CA-x', from: CALLER, to: '+14155550001' },
        null,
        NOW,
      ),
    );
    expect(spokenIn(rendered)).toEqual([
      'Sorry, this number is not taking calls right now. Goodbye.',
    ]);
    expect(types(rendered)).toEqual(['say', 'hangup']);
    expect(h.store.calls).toEqual([]);
  });

  it('a lapsed add-on (or the flag off) is refused before a word, and recorded as refused', async () => {
    const h = setup({ allowed: false });
    const rendered = await h.ring();
    expect(types(rendered)).toEqual(['say', 'hangup']);
    expect(h.store.calls[0]).toMatchObject({
      status: 'completed',
      outcome: 'refused',
      state: null,
    });
    expect(h.provider.callCount).toBe(0);
  });

  it('a switched-off receptionist is refused the same way', async () => {
    const h = setup({ settings: { enabled: false } });
    expect(types(await h.ring())).toEqual(['say', 'hangup']);
    expect(h.store.calls[0]?.outcome).toBe('refused');
  });

  it('a blocked caller is rejected unanswered', async () => {
    const h = setup();
    await h.store.block(BUSINESS, `idx:${CALLER}`, OWNER);
    expect(types(await h.ring())).toEqual(['reject']);
    expect(h.store.calls[0]).toMatchObject({ outcome: 'spam', status: 'completed' });
  });

  it('a number calling more than the hourly allowance is rejected', async () => {
    const h = setup({
      config: {
        'receptionist.spam': { maxCallsPerNumberPerHour: 2, refuseWithheldNumbers: false },
      },
    });
    expect(types(await h.ring())).toEqual(['gather']);
    expect(types(await h.ring())).toEqual(['gather']);
    expect(types(await h.ring())).toEqual(['reject']);
    expect(types(await h.ring('+14155550777'))).toEqual(['gather']);
  });

  it('a withheld number is answered unless the platform refuses them', async () => {
    expect(types(await setup().ring(null))).toEqual(['gather']);
    const strict = setup({
      config: { 'receptionist.spam': { maxCallsPerNumberPerHour: 5, refuseWithheldNumbers: true } },
    });
    expect(types(await strict.ring(null))).toEqual(['reject']);
  });

  it('a redelivered incoming webhook gets the same answer and one row', async () => {
    const h = setup();
    const first = await h.ring(CALLER, 'CA-dup');
    const again = await h.ring(CALLER, 'CA-dup');
    expect(again).toEqual(first);
    expect(h.store.calls).toHaveLength(1);
  });
});

describe('after hours, languages and recording', () => {
  it('while open it rings the business first and hands over only when nobody answers', async () => {
    const h = setup({ settings: { mode: 'after_hours', recording: true }, open: true });
    const forward = await h.ring();
    expect(forward.actions).toEqual([{ type: 'dial', number: TRANSFER, timeoutSeconds: 20 }]);
    const call = forward.callId as string;
    expect((await h.store.callById(call))?.outcome).toBe('forwarded');

    const opening = await h.dial(call, false);
    // Recording starts only once the AI has the call, with the disclosure.
    expect(types(opening)).toEqual(['record', 'gather']);
    expect(spokenIn(opening)).toContain('This call may be recorded and transcribed.');
  });

  it('while open, a forward somebody answers stays forwarded', async () => {
    const h = setup({ settings: { mode: 'after_hours' }, open: true });
    const call = (await h.ring()).callId as string;
    await h.dial(call, true);
    expect((await h.store.callById(call))?.outcome).toBe('forwarded');
  });

  it('while closed (or when nobody knows) the AI answers at once', async () => {
    expect(types(await setup({ settings: { mode: 'after_hours' }, open: false }).ring())).toEqual([
      'gather',
    ]);
    expect(types(await setup({ settings: { mode: 'after_hours' }, open: null }).ring())).toEqual([
      'gather',
    ]);
  });

  it('offers Spanish by keypad and speaks it in the Spanish voice', async () => {
    const h = setup({
      settings: { languages: ['es-US'] },
      script: [turnJson({ reply: 'Sí, hay estacionamiento gratis.', action: 'answer' })],
    });
    const menu = await h.ring();
    expect(spokenIn(menu).slice(1)).toEqual(['For English, press 1.', 'Para Español, oprima 2.']);
    const call = menu.callId as string;
    const chosen = await h.say(call, null, '2');
    expect(spokenIn(chosen)).toEqual(['¿En qué puedo ayudarle?']);
    expect(chosen.voices['es-US']).toBe('Voice.Es');
    await h.say(call, '¿Hay estacionamiento?');
    expect(h.provider.lastPrompt).toContain('es-US');
  });

  it('a recorded call is summarised when its recording is ready, once', async () => {
    const h = setup({ settings: { recording: true } });
    const opening = await h.ring(CALLER, 'CA-rec');
    expect(types(opening)).toEqual(['record', 'gather']);
    await h.say(opening.callId as string, 'Hi');
    await h.end('CA-rec');
    expect(h.added).toEqual([]); // waits for the recording
    const recordingRef = 'RE0123456789abcdef0123456789abcdef';
    for (let i = 0; i < 2; i += 1) {
      // oxlint-disable-next-line no-await-in-loop -- the provider redelivers, in order.
      await h.calls.handle(
        h.telephony,
        { type: 'recording', callRef: 'CA-rec', recordingRef, completed: true },
        null,
        NOW,
      );
    }
    expect(h.added).toHaveLength(1);
    expect((await h.store.callById(opening.callId as string))?.recordingRef).toBe(recordingRef);
  });
});

describe('the call’s limits and races', () => {
  it('wraps up at the turn limit', async () => {
    const h = setup({
      config: {
        'receptionist.call_limits': {
          maxTurns: 2,
          maxSilences: 2,
          maxCallMinutes: 10,
          gatherTimeoutSeconds: 6,
          transferTimeoutSeconds: 20,
        },
      },
    });
    const call = (await h.ring()).callId as string;
    expect(types(await h.say(call, 'one'))).toEqual(['gather']);
    expect(types(await h.say(call, 'two'))).toEqual(['say', 'say', 'hangup']);
    expect(types(await h.say(call, 'three'))).toEqual(['hangup']);
  });

  it('hangs up after two silences', async () => {
    const h = setup();
    const call = (await h.ring()).callId as string;
    expect(spokenIn(await h.say(call, null))).toEqual([
      'Sorry, I didn’t catch that. How can I help?',
    ]);
    expect(types(await h.say(call, '   '))).toEqual(['say', 'hangup']);
    await h.end('CA1');
    expect((await h.store.callById(call))?.outcome).toBe('abandoned');
  });

  it('a turn that lost a race answers with what the winner stored', async () => {
    const h = setup();
    const call = (await h.ring()).callId as string;
    const original = h.store.advanceCall.bind(h.store);
    let raced = false;
    h.store.advanceCall = async (id, version, progress) => {
      if (!raced) {
        raced = true;
        await original(id, version, {
          ...progress,
          lastActions: [{ type: 'hangup' }],
        });
      }
      return original(id, version, progress);
    };
    expect(types(await h.say(call, 'hello'))).toEqual(['hangup']);
  });

  it('a turn for a finished, foreign or unknown call only hangs up', async () => {
    const h = setup();
    const call = (await h.ring(CALLER, 'CA-done')).callId as string;
    await h.end('CA-done');
    expect(types(await h.say(call, 'hello'))).toEqual(['hangup']);
    expect(types(await h.say('99999999-0000-4000-8000-00000000dead', 'hello'))).toEqual(['hangup']);
  });
});
