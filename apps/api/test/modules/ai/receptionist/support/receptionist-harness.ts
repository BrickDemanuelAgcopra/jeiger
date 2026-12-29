/**
 * The P99a call-flow harness, shared (P99b · `AIP-1`).
 *
 * A receptionist whose telephony is `FakeTelephony` (the neutral actions as
 * JSON, so an assertion is about what the caller would hear) and whose model
 * is mocked **through the real `AiService`** with a scripted provider — the
 * P84a rule — so a test reads what the vendor was sent. P99a wrote it inside
 * `receptionist-call-flow.test.ts`; P99b's Host skills drive calls through the
 * same one, pointed at the restaurant harness's business, clock and zone.
 */

import { vi } from 'vitest';
import { DEFAULT_RECEPTIONIST_SETTINGS, type ReceptionistSettingsWrite } from '@jeiger/contracts';

import { AiService } from '../../../../../src/modules/ai/ai.service.js';
import { GuardrailsService } from '../../../../../src/modules/ai/guardrails/guardrails.service.js';
import { ReceptionistCallService } from '../../../../../src/modules/ai/receptionist/receptionist-call.service.js';
import { ReceptionistCallLogService } from '../../../../../src/modules/ai/receptionist/receptionist-call-log.service.js';
import { ReceptionistSettingsService } from '../../../../../src/modules/ai/receptionist/receptionist-settings.service.js';
import { ReceptionistSkillRegistry } from '../../../../../src/modules/ai/receptionist/receptionist-skill.registry.js';
import { TelephonyRegistry } from '../../../../../src/modules/ai/receptionist/telephony/telephony.port.js';
import { openIntegrationGate } from '../../../../support/integration-gate.js';
import { FakeConfigStore } from '../../../business/support/fakes.js';
import {
  FakeEntitlements,
  FakePromptStore,
  FakeProviderRegistry,
  FakeUsageService,
  promptRow,
} from '../../support/ai-fakes.js';
import {
  FakeReceptionistStore,
  FakeTelephony,
  FakeVault,
  ScriptedAiProvider,
  heard,
  turnJson,
} from './receptionist-fakes.js';

export const BUSINESS = '99999999-0000-4000-8000-000000000001';
export const OWNER = '99999999-0000-4000-8000-000000000002';
export const LINE = '+14155550000';
export const CALLER = '+14155551234';
export const TRANSFER = '+14155559999';
export const NOW = new Date('2026-09-29T20:00:00Z');

export const FAQ = [
  { question: 'Do you deliver?', answer: 'Within five miles, 5–10pm.' },
  { question: 'Is there parking?', answer: 'Free lot behind the building.' },
  { question: 'Do you take large groups?', answer: 'Up to twenty with a day’s notice.' },
];

export const VOICES = [
  {
    key: 'warm',
    label: 'Warm',
    voices: {
      'en-US': { fake: 'Voice.En' },
      'es-US': { fake: 'Voice.Es' },
    },
  },
];

export interface ReceptionistHarnessOptions {
  settings?: Partial<ReceptionistSettingsWrite>;
  allowed?: boolean;
  open?: boolean | null;
  script?: string[];
  prompts?: 'registered' | 'none';
  engine?: 'real' | 'never';
  config?: Record<string, unknown>;
  /** P99b: the business the line belongs to (the restaurant harness's, for Host mode). */
  business?: {
    id: string;
    ownerId: string;
    name: string;
    country: string;
    timezone: string;
  };
  /** P99b: the instant every webhook is handled at. */
  now?: Date;
  /** P99b: the turn prompt's template, when a test reads a variable the default leaves out. */
  turnTemplate?: string;
}

/** The P99b default turn template: the P99a one plus `{{today}}`. */
export const TURN_TEMPLATE =
  '{{businessName}} {{agentName}} {{language}} TODAY: {{today}}\n{{grounding}}\nFAQ:\n{{faq}}\nLEAD:\n{{leadQuestions}}\nLINKS: {{links}}\nSKILLS:\n{{skills}}\nHISTORY:\n{{history}}\nCALLER: {{utterance}}';

export function receptionistHarness(options: ReceptionistHarnessOptions = {}) {
  const businessId = options.business?.id ?? BUSINESS;
  const ownerId = options.business?.ownerId ?? OWNER;
  const now = options.now ?? NOW;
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
    businessId,
    name: options.business?.name ?? 'Luigi’s',
    published: true,
    ownerUserId: ownerId,
    categoryIds: ['category-restaurants'],
    coordinates: null,
    country: options.business?.country ?? 'US',
    timezone: options.business?.timezone ?? 'America/Los_Angeles',
  };
  const access = {
    facts: vi.fn(async (id: string) => (id === businessId ? facts : undefined)),
    allows: vi.fn(async (f: unknown) => f !== undefined && options.allowed !== false),
    assertAllowed: vi.fn(async () => facts),
    // TASK-334: not metered unless a test says otherwise.
    minutes: vi.fn(async () => ({
      metered: false,
      limit: null,
      remaining: null,
      resetsAt: null,
      over: false,
    })),
    spendMinutes: vi.fn(async (_facts: unknown, _seconds: number | null) => 0),
    ownerContext: vi.fn(async () => ({
      userId: ownerId,
      audience: 'business' as const,
      roles: ['business_owner'],
      categoryIds: facts.categoryIds,
      country: facts.country,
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
              options.turnTemplate ??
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
  const published: { name: string; subject: unknown; payload: unknown }[] = [];
  const events = {
    publish: vi.fn(async (input: { name: string; subject: unknown; payload: unknown }) => {
      published.push({ name: input.name, subject: input.subject, payload: input.payload });
      return { id: 'event', streamId: '0-1' };
    }),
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
    events as never,
    vault,
    qa as never,
    openState,
    engine as never,
  );
  const log = new ReceptionistCallLogService(store as never, vault);

  store.numbers.push({
    id: '99999999-0000-4000-8000-0000000000aa',
    businessId,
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
    businessId,
    ...configured,
    transferPhoneEncrypted:
      configured.transferNumber === null
        ? null
        : vault.seal('receptionist_settings.transfer_phone', configured.transferNumber).envelope,
    updatedBy: ownerId,
  });

  let callSequence = 0;
  const ring = async (from: string | null = CALLER, callRef?: string) => {
    callSequence += 1;
    return heard(
      await calls.handle(
        telephony,
        { type: 'incoming', callRef: callRef ?? `CA${callSequence}`, from, to: LINE },
        null,
        now,
      ),
    );
  };
  const say = async (callId: string, speech: string | null, digits: string | null = null) =>
    heard(await calls.handle(telephony, { type: 'turn', speech, digits }, callId, now));
  const dial = async (callId: string, answered: boolean) =>
    heard(await calls.handle(telephony, { type: 'dial', answered }, callId, now));
  const end = async (callRef: string, durationSeconds = 95) =>
    calls.handle(telephony, { type: 'status', callRef, ended: true, durationSeconds }, null, now);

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
    published,
    access,
    openState,
    ring,
    say,
    dial,
    end,
  };
}

export type ReceptionistHarness = ReturnType<typeof receptionistHarness>;

export const types = (rendered: { actions: { type: string }[] }) =>
  rendered.actions.map((a) => a.type);
