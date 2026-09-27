/**
 * P84b · `INB-1`'s AI lead summary, and the acceptance criterion this task's
 * line states: **a mocked-provider test and a quota test for each feature, and
 * the kill switch disables all.**
 *
 * The provider is mocked through the **real** `AiService` for the P84a reason,
 * and the quota claim is the business digest's: nothing in §29 sells a lead
 * summary and this runs with no account, so the prompt carries no feature key
 * and `can()` is never asked. What bounds the spend is the flag, the prompt's
 * own daily limit, and the fact that one lead is summarised once.
 *
 * The claim with the most riding on it is the **grounding**: `ServiceLead` has
 * carried no coordinates, no account and no name since P80, and this reads the
 * project through the same fields the business already sees on its screen
 * (PRD §12 q526). Two tests say so directly.
 */

import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import { AiService } from '../../../src/modules/ai/ai.service.js';
import { GuardrailsService } from '../../../src/modules/ai/guardrails/guardrails.service.js';
import { LeadSummaryService } from '../../../src/modules/services/leads/lead-summary.service.js';
import {
  FakeAiProvider,
  FakeEntitlements,
  FakePromptStore,
  FakeProviderRegistry,
  FakeUsageService,
  promptRow,
} from '../ai/support/ai-fakes.js';
import { FakeConfigStore } from '../business/support/fakes.js';
import { openIntegrationGate } from '../../support/integration-gate.js';

const LEAD = '11111111-1111-4111-8111-111111111111';
const PROJECT = '22222222-2222-4222-8222-222222222222';
const CONVERSATION = '33333333-3333-4333-8333-333333333333';
const CUSTOMER = '44444444-4444-4444-8444-444444444444';

const ANSWER = JSON.stringify({
  summary: 'Loft conversion in Hackney, wanted by June, budget 20–30k.',
});

function summaryPrompt(overrides: Record<string, unknown> = {}) {
  return promptRow({
    key: 'services.lead_summary',
    // No feature key: this runs for nobody. See the header.
    featureKey: null,
    template: 'Summarise this quote request in at most {{max}} characters:\n{{project}}',
    ...overrides,
  } as never);
}

class FakeFlags {
  on = true;
  readonly asked: string[] = [];
  async isOn(key: string): Promise<boolean> {
    this.asked.push(key);
    return this.on;
  }
}

function projectRow(overrides: Record<string, unknown> = {}) {
  return {
    id: PROJECT,
    userId: CUSTOMER,
    region: 'GB',
    title: 'Loft conversion',
    description: 'Two bedrooms and a shower room in the roof of a terrace.',
    timing: 'within_3_months',
    desiredDate: '2026-06-01',
    locationLabel: 'Hackney, London',
    budgetMinMinor: '2000000',
    budgetMaxMinor: '3000000',
    budgetCurrency: 'GBP',
    photoMediaIds: ['55555555-5555-4555-8555-555555555555'],
    questions: [
      {
        key: 'roof_type',
        type: 'single_choice',
        label: 'What kind of roof is it?',
        options: [
          { key: 'pitched', label: 'Pitched' },
          { key: 'flat', label: 'Flat' },
        ],
      },
      { key: 'notes', type: 'text', label: 'Anything else?', options: null },
    ],
    answers: { roof_type: 'pitched', notes: 'Scaffolding access from the rear.' },
    ...overrides,
  };
}

describe('LeadSummaryService', () => {
  let provider: FakeAiProvider;
  let entitlements: FakeEntitlements;
  let config: FakeConfigStore;
  let flags: FakeFlags;
  let written: { conversationId: string; summary: string | null }[];
  let lead: Record<string, unknown> | null;
  let project: Record<string, unknown> | null;
  let service: LeadSummaryService;

  const build = (options: { answer?: string; prompt?: Record<string, unknown> } = {}) => {
    provider = new FakeAiProvider({ answer: options.answer ?? ANSWER });
    const ai = new AiService(
      new FakePromptStore([summaryPrompt(options.prompt)]) as never,
      new FakeProviderRegistry(provider) as never,
      new GuardrailsService(),
      new FakeUsageService() as never,
      config as never,
      entitlements as never,
      openIntegrationGate(),
    );

    return new LeadSummaryService(
      {
        findLead: async () => lead,
        findProject: async () => project,
      } as never,
      config as never,
      flags as never,
      ai,
      {
        setAiSummary: async (conversationId: string, summary: string | null) => {
          written.push({ conversationId, summary });
        },
      } as never,
    );
  };

  beforeEach(() => {
    entitlements = new FakeEntitlements();
    config = new FakeConfigStore({ 'ai.model_pricing': {} });
    flags = new FakeFlags();
    written = [];
    lead = { id: LEAD, projectId: PROJECT, conversationId: CONVERSATION };
    project = projectRow();
    service = build();
  });

  /* ------------------------------------------------- the mocked provider */

  it('writes the summary onto the thread it is about', async () => {
    expect(await service.summarise(LEAD)).toBe('written');

    expect(written).toEqual([
      {
        conversationId: CONVERSATION,
        summary: 'Loft conversion in Hackney, wanted by June, budget 20–30k.',
      },
    ]);
  });

  it('grounds on the project the business already sees, question labels and all', async () => {
    await service.summarise(LEAD);

    expect(provider.lastPrompt).toContain('Loft conversion');
    expect(provider.lastPrompt).toContain('Hackney, London');
    expect(provider.lastPrompt).toContain('Budget: 20000–30000 GBP');
    // The label, not `roof_type`; and the option's label, not `pitched` —
    // a key means nothing to a model and everything to a schema.
    expect(provider.lastPrompt).toContain('What kind of roof is it?: Pitched');
    expect(provider.lastPrompt).toContain('Anything else?: Scaffolding access from the rear.');
    // A count of photos, never an id: a uuid is a token spent on something no
    // model can look at.
    expect(provider.lastPrompt).toContain('Photos attached: 1');
  });

  it('sends nothing that identifies the person who wrote it', async () => {
    await service.summarise(LEAD);

    expect(provider.lastPrompt).not.toContain(CUSTOMER);
    expect(provider.lastPrompt).not.toContain(PROJECT);
    expect(provider.lastPrompt).not.toContain(LEAD);
  });

  it('bounds the provider call at the worker’s bound, not a handler’s', async () => {
    // The service measures the bound it has left off the clock; frozen, the
    // figure is the bound itself rather than the bound less a loaded machine's
    // millisecond (a 19 999 found at TASK-096).
    const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now());
    onTestFinished(() => clock.mockRestore());
    await service.summarise(LEAD);
    expect(provider.chatRequests.at(-1)?.timeoutMs).toBe(20_000);
  });

  /* ------------------------------------------------------------ the gates */

  it('reaches no vendor at all when the kill switch is off', async () => {
    config.set('ai.enabled', false);

    expect(await service.summarise(LEAD)).toBe('unavailable');
    expect(provider.callCount).toBe(0);
    expect(written).toEqual([]);
  });

  it('reaches no vendor when the flag is off', async () => {
    flags.on = false;

    expect(await service.summarise(LEAD)).toBe('unavailable');
    expect(flags.asked).toContain('ai_lead_summaries');
    expect(provider.callCount).toBe(0);
  });

  it('asks `can()` nothing, because there is no account and nothing sells this', async () => {
    await service.summarise(LEAD);

    expect(entitlements.asked).toEqual([]);
    expect(provider.callCount).toBe(1);
  });

  it('still refuses at the prompt’s own daily limit', async () => {
    service = build({ prompt: { dailyLimit: 0 } });

    expect(await service.summarise(LEAD)).toBe('unavailable');
    expect(provider.callCount).toBe(0);
  });

  it('refuses an unregistered prompt before anything is spent', async () => {
    config.set('services.lead_summary_prompt_key', 'services.not_written_yet');

    expect(await service.summarise(LEAD)).toBe('unavailable');
    expect(provider.callCount).toBe(0);
  });

  /* ------------------------------------- the preconditions, re-asked late */

  it('does nothing for a lead whose thread has not opened', async () => {
    // A message can arrive late, or early. Every precondition is re-asked
    // here rather than trusted from whatever enqueued the job.
    lead = { id: LEAD, projectId: PROJECT, conversationId: null };

    expect(await service.summarise(LEAD)).toBe('no_thread');
    expect(provider.callCount).toBe(0);
  });

  it('does nothing for a lead or a project that has gone', async () => {
    lead = null;
    expect(await service.summarise(LEAD)).toBe('gone');

    lead = { id: LEAD, projectId: PROJECT, conversationId: CONVERSATION };
    project = null;
    expect(await service.summarise(LEAD)).toBe('gone');
    expect(provider.callCount).toBe(0);
  });

  /* --------------------------------------------------------- the failures */

  it('writes nothing when the model answers prose', async () => {
    service = build({ answer: 'Sure! Here is a summary of the project.' });

    expect(await service.summarise(LEAD)).toBe('unavailable');
    expect(written).toEqual([]);
  });

  it('writes nothing when the summary is longer than the inbox renders', async () => {
    service = build({ answer: JSON.stringify({ summary: 'x'.repeat(401) }) });

    expect(await service.summarise(LEAD)).toBe('unavailable');
    expect(written).toEqual([]);
  });

  it('writes nothing when the model fails', async () => {
    provider = new FakeAiProvider({ failWith: new Error('vendor is down') });
    const failing = new LeadSummaryService(
      { findLead: async () => lead, findProject: async () => project } as never,
      config as never,
      flags as never,
      new AiService(
        new FakePromptStore([summaryPrompt()]) as never,
        new FakeProviderRegistry(provider) as never,
        new GuardrailsService(),
        new FakeUsageService() as never,
        config as never,
        entitlements as never,
        openIntegrationGate(),
      ),
      {
        setAiSummary: async (conversationId: string, summary: string | null) => {
          written.push({ conversationId, summary });
        },
      } as never,
    );

    expect(await failing.summarise(LEAD)).toBe('unavailable');
    expect(written).toEqual([]);
  });
});
