/**
 * P99a · `AIP-1` — **acceptance: the retention job**, and the summary job that
 * runs beside it on the `receptionist` queue.
 *
 * `receptionist.retention` defaults to 30 days for recordings and 90 for a
 * call's words. The sweep must delete a recording **at the provider** before
 * saying it did, leave one whose provider is down for the next run, erase the
 * words and number of an old finished call while keeping it as a count, never
 * touch a call still in progress, and be a no-op on a second run. The job is
 * driven through the real `ReceptionistProcessor`, so the job name is part of
 * what is tested.
 */

import type { Job } from 'bullmq';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReceptionistCallState } from '@jeiger/contracts';

import { AiService } from '../../../../src/modules/ai/ai.service.js';
import { GuardrailsService } from '../../../../src/modules/ai/guardrails/guardrails.service.js';
import { ReceptionistProcessor } from '../../../../src/modules/ai/receptionist/receptionist-jobs.module.js';
import { ReceptionistRecordsService } from '../../../../src/modules/ai/receptionist/receptionist-records.service.js';
import {
  RECEPTIONIST_RETENTION_JOB,
  RECEPTIONIST_SUMMARY_JOB,
} from '../../../../src/modules/ai/receptionist/receptionist.jobs.js';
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
} from './support/receptionist-fakes.js';

const BUSINESS = '99999999-1111-4000-8000-000000000001';
const OWNER = '99999999-1111-4000-8000-000000000002';
const NOW = new Date('2026-09-29T03:20:00Z');
const DAY = 86_400_000;
const daysAgo = (days: number) => new Date(NOW.getTime() - days * DAY);

const STATE: ReceptionistCallState = {
  phase: 'ended',
  language: 'en-US',
  turns: 1,
  silences: 0,
  menuRepeats: 0,
  history: [
    { role: 'caller', text: 'Can Maria call me back about the party?' },
    { role: 'agent', text: 'Of course — I’ve passed that on.' },
  ],
};

function setup(options: { summaryPrompt?: boolean } = {}) {
  const store = new FakeReceptionistStore();
  const vault = new FakeVault();
  const telephony = new FakeTelephony();
  const config = new FakeConfigStore({
    'ai.model_pricing': {},
    'receptionist.telephony_providers': ['fake'],
  } as never);
  const registry = new TelephonyRegistry(config as never);
  registry.register(telephony);
  const provider = new ScriptedAiProvider(
    ['Sam called about a party of 12 on Friday; call back.'],
    {
      answer: 'Hi, it is Sam, can Maria call me back about the party on Friday?',
    },
  );
  const ai = new AiService(
    new FakePromptStore(
      options.summaryPrompt === false
        ? []
        : [
            promptRow({
              key: 'receptionist.summary',
              featureKey: 'receptionist',
              template: 'Summarise: {{transcript}}',
            } as never),
          ],
    ) as never,
    new FakeProviderRegistry(provider) as never,
    new GuardrailsService(),
    new FakeUsageService() as never,
    config as never,
    new FakeEntitlements() as never,
    openIntegrationGate(),
  );
  const facts = {
    businessId: BUSINESS,
    name: 'Luigi’s',
    published: true,
    ownerUserId: OWNER,
    categoryIds: [],
    coordinates: null,
    country: 'US',
    timezone: null,
  };
  const access = {
    facts: vi.fn(async () => facts),
    ownerContext: vi.fn(async () => ({
      userId: OWNER,
      audience: 'business' as const,
      roles: [],
      categoryIds: [],
      country: 'US',
    })),
  };
  const records = new ReceptionistRecordsService(
    store as never,
    access as never,
    registry,
    config as never,
    ai,
  );
  const processor = new ReceptionistProcessor({} as never, records);
  const run = async (name: string, data?: unknown) =>
    (processor as unknown as { handle(job: Job): Promise<void> }).handle({
      name,
      data,
      id: '1',
    } as Job);

  async function call(spec: {
    ref: string;
    startedAt: Date;
    status?: 'in_progress' | 'completed';
    recordingRef?: string | null;
  }) {
    const { row } = await store.openCall({
      businessId: BUSINESS,
      numberId: 'n',
      provider: 'fake',
      providerCallId: spec.ref,
      callerPhoneEncrypted: vault.seal('receptionist_calls.caller_phone', '+14155551234').envelope,
      callerIndex: 'idx:+14155551234',
      status: spec.status ?? 'completed',
      outcome: 'message',
      language: 'en-US',
      state: STATE,
      lastActions: [{ type: 'hangup' }],
      startedAt: spec.startedAt,
    });
    await store.advanceCall(row.id, 0, {
      state: STATE,
      language: 'en-US',
      lastActions: [{ type: 'hangup' }],
      outcome: 'message',
      callerName: 'Sam',
      message: 'Call me back',
      lead: [{ question: 'Party size?', answer: '12' }],
      links: [],
      skills: [],
      transferred: false,
    });
    if (spec.recordingRef !== null) {
      await store.setRecording('fake', spec.ref, spec.recordingRef ?? `RE-${spec.ref}`);
    }
    return (await store.callByProviderRef('fake', spec.ref))!;
  }

  return { store, telephony, provider, records, run, call };
}

type Harness = ReturnType<typeof setup>;

describe('the receptionist retention job (P99a · AIP-1)', () => {
  let h: Harness;

  beforeEach(() => {
    h = setup();
  });

  it('deletes recordings past 30 days at the provider, and erases words past 90', async () => {
    const fresh = await h.call({ ref: 'fresh', startedAt: daysAgo(10) });
    const oldRecording = await h.call({ ref: 'month', startedAt: daysAgo(31) });
    const ancient = await h.call({ ref: 'quarter', startedAt: daysAgo(91) });
    const stillRinging = await h.call({
      ref: 'live',
      startedAt: daysAgo(120),
      status: 'in_progress',
      recordingRef: null,
    });

    vi.useFakeTimers({ now: NOW, toFake: ['Date'] });
    try {
      await h.run(RECEPTIONIST_RETENTION_JOB);
    } finally {
      vi.useRealTimers();
    }

    expect(h.telephony.deletedRecordings.toSorted()).toEqual(['RE-month', 'RE-quarter']);
    const byId = async (id: string) => (await h.store.callById(id))!;

    const kept = await byId(fresh.id);
    expect(kept).toMatchObject({
      recordingDeletedAt: null,
      redactedAt: null,
      message: 'Call me back',
    });

    const month = await byId(oldRecording.id);
    expect(month.recordingDeletedAt).not.toBeNull();
    expect(month.redactedAt).toBeNull();
    expect(month.message).toBe('Call me back');

    const quarter = await byId(ancient.id);
    expect(quarter.recordingDeletedAt).not.toBeNull();
    expect(quarter).toMatchObject({
      state: null,
      message: null,
      callerName: null,
      lead: [],
      transcript: null,
      summary: null,
      callerPhoneEncrypted: null,
      callerIndex: null,
      // Kept as a count.
      outcome: 'message',
      status: 'completed',
    });
    expect(quarter.redactedAt).not.toBeNull();

    // A call still in progress is never erased, however old.
    expect((await byId(stillRinging.id)).redactedAt).toBeNull();
  });

  it('leaves a recording its provider could not delete for the next run', async () => {
    const due = await h.call({ ref: 'down', startedAt: daysAgo(40), recordingRef: 'RE-down' });
    h.telephony.failDeleting.add('RE-down');
    const first = await h.records.sweepRetention(NOW, 500);
    expect(first).toEqual({ recordingsDeleted: 0, recordingsLeft: 1, callsRedacted: 0 });
    expect((await h.store.callById(due.id))?.recordingDeletedAt).toBeNull();

    h.telephony.failDeleting.clear();
    expect(await h.records.sweepRetention(NOW, 500)).toEqual({
      recordingsDeleted: 1,
      recordingsLeft: 0,
      callsRedacted: 0,
    });
  });

  it('never marks a recording deleted when its provider is gone', async () => {
    const due = await h.call({ ref: 'gone', startedAt: daysAgo(40) });
    h.telephony.configured = false;
    expect((await h.records.sweepRetention(NOW, 500)).recordingsLeft).toBe(1);
    expect((await h.store.callById(due.id))?.recordingDeletedAt).toBeNull();
  });

  it('is a no-op on a second run, and takes one batch at a time', async () => {
    for (let i = 0; i < 3; i += 1) {
      // oxlint-disable-next-line no-await-in-loop -- three calls, in age order.
      await h.call({ ref: `old-${i}`, startedAt: daysAgo(100 + i) });
    }
    expect(await h.records.sweepRetention(NOW, 2)).toEqual({
      recordingsDeleted: 2,
      recordingsLeft: 0,
      callsRedacted: 2,
    });
    expect(await h.records.sweepRetention(NOW, 2)).toEqual({
      recordingsDeleted: 1,
      recordingsLeft: 0,
      callsRedacted: 1,
    });
    expect(await h.records.sweepRetention(NOW, 2)).toEqual({
      recordingsDeleted: 0,
      recordingsLeft: 0,
      callsRedacted: 0,
    });
    expect(h.telephony.deletedRecordings).toHaveLength(3);
  });

  it('follows the configured windows', async () => {
    const config = new FakeConfigStore({
      'receptionist.retention': { recordingDays: 1, transcriptDays: 2 },
    } as never);
    const records = new ReceptionistRecordsService(
      h.store as never,
      {} as never,
      (() => {
        const registry = new TelephonyRegistry(config as never);
        registry.register(h.telephony);
        return registry;
      })(),
      config as never,
      null,
    );
    const call = await h.call({ ref: 'short', startedAt: daysAgo(3) });
    expect(await records.sweepRetention(NOW, 500)).toMatchObject({
      recordingsDeleted: 1,
      callsRedacted: 1,
    });
    expect((await h.store.callById(call.id))?.redactedAt).not.toBeNull();
  });

  it('refuses a job name it does not know', async () => {
    await expect(h.run('receptionist-nothing')).rejects.toThrow(/unknown job name/u);
  });
});

describe('the receptionist summary job', () => {
  it('transcribes the recording through the engine and summarises it for the business', async () => {
    const h = setup();
    const call = await h.call({ ref: 'rec', startedAt: daysAgo(0), recordingRef: 'RE-rec' });
    await h.run(RECEPTIONIST_SUMMARY_JOB, { callId: call.id });

    expect(h.telephony.fetched).toEqual(['RE-rec']);
    expect(h.provider.transcribeRequests).toHaveLength(1);
    const row = (await h.store.callById(call.id))!;
    expect(row.transcript).toBe('Hi, it is Sam, can Maria call me back about the party on Friday?');
    expect(row.summary).toBe('Sam called about a party of 12 on Friday; call back.');
    expect(h.provider.lastPrompt).toContain('Summarise: Hi, it is Sam');
  });

  it('summarises an unrecorded call from its turns, and never twice', async () => {
    const h = setup();
    const call = await h.call({ ref: 'plain', startedAt: daysAgo(0), recordingRef: null });
    expect(await h.records.summarise({ callId: call.id }, NOW)).toBe('summarised');
    expect(h.provider.transcribeRequests).toHaveLength(0);
    expect(h.provider.lastPrompt).toContain('caller: Can Maria call me back about the party?');
    expect(await h.records.summarise({ callId: call.id }, NOW)).toBe('skipped');
    expect(h.provider.chatRequests).toHaveLength(1);
  });

  it('an unregistered summary prompt keeps the transcript and no summary, without retrying', async () => {
    const h = setup({ summaryPrompt: false });
    const call = await h.call({ ref: 'nosum', startedAt: daysAgo(0), recordingRef: 'RE-nosum' });
    expect(await h.records.summarise({ callId: call.id }, NOW)).toBe('summarised');
    const row = (await h.store.callById(call.id))!;
    expect(row.transcript).not.toBeNull();
    expect(row.summary).toBeNull();
  });

  it('skips a call past retention', async () => {
    const h = setup();
    const call = await h.call({ ref: 'erased', startedAt: daysAgo(100) });
    await h.records.sweepRetention(NOW, 500);
    expect(await h.records.summarise({ callId: call.id }, NOW)).toBe('skipped');
    expect(h.telephony.fetched).toEqual([]);
  });
});
