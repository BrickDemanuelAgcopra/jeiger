/**
 * P27 acceptance criterion 1: **with the kill switch off, every call
 * short-circuits.**
 *
 * "Short-circuits" is the whole claim, and it is stronger than "returns an
 * error". A switch that refused the caller *after* the provider had been paid
 * would look identical from the outside and would be worthless in the incident
 * it exists for — so every assertion here ends at
 * `provider.callCount === 0`.
 *
 * The other half of the criterion is that the switch **fails closed**. Its
 * catalogued default is `true`, so the only way `ConfigStore.get` throws is an
 * unreachable config store — which is precisely the situation during an
 * incident, and precisely when answering "on" would be worst.
 */

import { beforeEach, describe, expect, it } from 'vitest';

import { AiService } from '../../../src/modules/ai/ai.service.js';
import { AiRefusedError } from '../../../src/modules/ai/ai.port.js';
import { GuardrailsService } from '../../../src/modules/ai/guardrails/guardrails.service.js';
import {
  ALICE,
  FakeAiProvider,
  FakeConfigStore,
  FakeEntitlements,
  FakePromptStore,
  FakeProviderRegistry,
  FakeUsageService,
  promptRow,
} from './support/ai-fakes.js';
import { openIntegrationGate } from '../../support/integration-gate.js';

describe('the AI kill switch', () => {
  let provider: FakeAiProvider;
  let prompts: FakePromptStore;
  let usage: FakeUsageService;
  let entitlements: FakeEntitlements;
  let config: FakeConfigStore;
  let ai: AiService;

  const build = (): AiService =>
    new AiService(
      prompts as never,
      new FakeProviderRegistry(provider) as never,
      new GuardrailsService(),
      usage as never,
      config as never,
      entitlements as never,
      openIntegrationGate(),
    );

  beforeEach(() => {
    provider = new FakeAiProvider();
    prompts = new FakePromptStore([promptRow()]);
    usage = new FakeUsageService();
    entitlements = new FakeEntitlements();
    config = new FakeConfigStore({ 'ai.model_pricing': {} });
    ai = build();
  });

  it('runs the prompt when the switch is on', async () => {
    const result = await ai.run('test.summarise', { text: 'a review' }, { userId: ALICE });

    expect(result.text).toBe('A summary.');
    expect(provider.callCount).toBe(1);
  });

  it('refuses with `disabled` and never reaches the provider when it is off', async () => {
    config.set('ai.enabled', false);

    await expect(ai.run('test.summarise', { text: 'a review' }, { userId: ALICE })).rejects.toThrow(
      AiRefusedError,
    );
    expect(provider.callCount).toBe(0);
  });

  it('short-circuits `embed` too, not only `run`', async () => {
    config.set('ai.enabled', false);

    await expect(ai.embed(['a document'], 'ai.assistant', {})).rejects.toMatchObject({
      reason: 'disabled',
    });
    expect(provider.callCount).toBe(0);
  });

  it('refuses before `can()` is even asked', async () => {
    // The order matters: a deployment with AI off should not be spending quota
    // or consuming an allowance to discover it.
    config.set('ai.enabled', false);

    await expect(ai.run('test.summarise', { text: 'x' }, { userId: ALICE })).rejects.toThrow();
    expect(entitlements.asked).toEqual([]);
  });

  it('records the refusal so an operator can see the switch biting', async () => {
    config.set('ai.enabled', false);

    await expect(ai.run('test.summarise', { text: 'x' }, { userId: ALICE })).rejects.toThrow();

    expect(usage.refusals).toHaveLength(1);
    expect(usage.refusals[0]).toMatchObject({ reason: 'disabled', promptKey: 'test.summarise' });
    // A refusal spent nothing, so it is not a call.
    expect(usage.calls).toEqual([]);
  });

  it('fails closed when the config store cannot be read', async () => {
    const unreadable = {
      get: async (key: string) => {
        if (key === 'ai.enabled') throw new Error('config store unreachable');
        return config.get(key as never);
      },
    };
    ai = new AiService(
      prompts as never,
      new FakeProviderRegistry(provider) as never,
      new GuardrailsService(),
      usage as never,
      unreadable as never,
      entitlements as never,
      openIntegrationGate(),
    );

    expect(await ai.isEnabled()).toBe(false);
    await expect(ai.run('test.summarise', { text: 'x' }, { userId: ALICE })).rejects.toMatchObject({
      reason: 'disabled',
    });
    expect(provider.callCount).toBe(0);
  });

  it('is on by default, because a switch nobody tests is not a switch', async () => {
    // No override: this reads the catalogued default.
    expect(await ai.isEnabled()).toBe(true);
  });

  it('still refuses every call on a fresh deployment, because nothing is registered', async () => {
    // What makes the default safe. `ai_prompts` ships empty.
    ai = new AiService(
      new FakePromptStore([]) as never,
      new FakeProviderRegistry(provider) as never,
      new GuardrailsService(),
      usage as never,
      config as never,
      entitlements as never,
      openIntegrationGate(),
    );

    await expect(ai.run('test.summarise', { text: 'x' }, { userId: ALICE })).rejects.toMatchObject({
      reason: 'unknown_prompt',
    });
    expect(provider.callCount).toBe(0);
  });
});
