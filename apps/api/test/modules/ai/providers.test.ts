/**
 * The provider registry: four refusals that are four different problems.
 *
 * | Reason | What is actually wrong | Who fixes it |
 * | --- | --- | --- |
 * | `not_selected` | `ai.providers` has no entry for this capability | an administrator, in `/admin/config` |
 * | `unsupported` | the chosen vendor has no such API | an administrator, by choosing another |
 * | `no_adapter` | this build does not implement it for that vendor | a deploy |
 * | `no_key` | the credential is not in the environment | an operator |
 *
 * Collapsing them into one "AI unavailable" would be the difference between a
 * console that tells somebody what to do and one that tells them to file a
 * ticket.
 *
 * **There is no fallback between providers**, and that is asserted here as an
 * absence. A registry that quietly answered a Google call with OpenAI would
 * send a prompt — and whatever user content it carries — to a vendor the
 * deployment did not choose, which is a data-processing decision and not a
 * resilience feature. PRD §12.
 */

import { describe, expect, it } from 'vitest';

import { PROVIDER_CAPABILITIES, providerSupports } from '@jeiger/contracts';

import { isPlaceholderKey } from '../../../src/modules/ai/providers/ai-provider.port.js';
import {
  AiProviderUnavailableError,
  ProviderRegistry,
} from '../../../src/modules/ai/providers/provider-registry.service.js';
import { FakeAiProvider, FakeConfigStore } from './support/ai-fakes.js';
import { openIntegrationGate } from '../../support/integration-gate.js';

/** An `EnvService` answering only the three keys the registry reads. */
const fakeEnv = (values: Record<string, string>) =>
  ({
    get: (key: string) => values[key],
    optional: (key: string) => values[key],
  }) as never;

const env = fakeEnv({ AI_PROVIDER: 'openai', AI_DEFAULT_MODEL: 'default-model' });

describe('the capability matrix', () => {
  it('states what each vendor offers, not what this build implements', () => {
    // Two different questions. Anthropic publishes no embedding or speech API;
    // Google publishes both and this build wires neither (P99 owns them).
    expect(providerSupports('anthropic', 'embed')).toBe(false);
    expect(providerSupports('anthropic', 'chat')).toBe(true);
    expect(PROVIDER_CAPABILITIES.openai).toContain('speak');
  });
});

describe('isPlaceholderKey', () => {
  it('treats an unset or example credential as absent', () => {
    // A half-configured environment should refuse with "no provider" rather
    // than with a 401 from a vendor — the `oauth.providers` rule.
    expect(isPlaceholderKey(undefined)).toBe(true);
    expect(isPlaceholderKey('')).toBe(true);
    expect(isPlaceholderKey('replace_me')).toBe(true);
    expect(isPlaceholderKey('your-key-here')).toBe(true);
    expect(isPlaceholderKey('sk-live-9f2a')).toBe(false);
  });
});

describe('ProviderRegistry', () => {
  const build = (
    adapters: FakeAiProvider[],
    overrides: Record<string, unknown> = {},
  ): ProviderRegistry =>
    new ProviderRegistry(
      adapters as never,
      new FakeConfigStore(overrides as never) as never,
      env,
      openIntegrationGate(),
    );

  it('resolves the selected provider and the configured model', async () => {
    const registry = build([new FakeAiProvider({ name: 'openai' })], {
      'ai.providers': { chat: 'openai' },
      'ai.models': { chat: 'gpt-model-1' },
    });

    const resolved = await registry.resolve('chat');

    expect(resolved.provider).toBe('openai');
    expect(resolved.model).toBe('gpt-model-1');
  });

  it("lets a prompt's own model override the configured one", async () => {
    const registry = build([new FakeAiProvider({ name: 'openai' })], {
      'ai.providers': { chat: 'openai' },
      'ai.models': { chat: 'gpt-model-1' },
    });

    expect((await registry.resolve('chat', 'pinned-model')).model).toBe('pinned-model');
  });

  it('refuses `unsupported` when the vendor has no such API', async () => {
    const registry = build([new FakeAiProvider({ name: 'anthropic', capabilities: ['chat'] })], {
      'ai.providers': { embed: 'anthropic' },
    });

    await expect(registry.resolve('embed')).rejects.toMatchObject({ reason: 'unsupported' });
  });

  it('refuses `no_adapter` when the vendor offers it and this build does not', async () => {
    // Google publishes speech through `generateContent`; `GoogleAdapter` does
    // not implement it. Both refusals are real and they are different.
    const registry = build([new FakeAiProvider({ name: 'google', capabilities: ['chat'] })], {
      'ai.providers': { speak: 'google' },
    });

    await expect(registry.resolve('speak')).rejects.toMatchObject({ reason: 'no_adapter' });
  });

  it('refuses `no_key` when the adapter is there and the credential is not', async () => {
    const registry = build([new FakeAiProvider({ name: 'openai', configured: false })], {
      'ai.providers': { chat: 'openai' },
    });

    await expect(registry.resolve('chat')).rejects.toMatchObject({ reason: 'no_key' });
  });

  it('never falls back to another provider', async () => {
    // OpenAI is present and configured; the deployment chose Anthropic for
    // embedding, which cannot do it. The answer is a refusal, not OpenAI.
    const registry = build(
      [
        new FakeAiProvider({ name: 'openai', capabilities: ['chat', 'embed'] }),
        new FakeAiProvider({ name: 'anthropic', capabilities: ['chat'] }),
      ],
      { 'ai.providers': { embed: 'anthropic' } },
    );

    await expect(registry.resolve('embed')).rejects.toBeInstanceOf(AiProviderUnavailableError);
  });

  it('falls back to `AI_PROVIDER` when `ai.providers` has no row', async () => {
    // The development path: one environment variable is enough. The config key
    // has no default, so `ConfigValueUnavailableError` is the ordinary state of
    // a deployment that has not chosen.
    const registry = build([new FakeAiProvider({ name: 'openai' })]);

    expect((await registry.resolve('chat')).provider).toBe('openai');
    expect((await registry.resolve('chat')).model).toBe('default-model');
  });

  it('reports every capability and never throws, so the console always renders', async () => {
    const registry = build([new FakeAiProvider({ name: 'openai', capabilities: ['chat'] })]);

    const statuses = await registry.statuses();

    expect(statuses.map((status) => status.capability)).toEqual([
      'chat',
      'embed',
      'vision',
      'transcribe',
      'speak',
    ]);
    expect(statuses.find((status) => status.capability === 'chat')?.available).toBe(true);
    // `no_adapter`: this build's fake implements only chat.
    expect(statuses.find((status) => status.capability === 'speak')).toMatchObject({
      available: false,
      reason: 'no_adapter',
    });
  });
});
