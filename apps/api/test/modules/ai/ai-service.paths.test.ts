/**
 * `AiService` on the paths the acceptance tests do not walk.
 *
 * The four P27 criteria (kill switch, quota, guardrails, cost) each pin one
 * gate. What is left is the plumbing *between* the gates, and each piece of it
 * is a promise somebody downstream relies on:
 *
 * - a refusal names the reason an operator can act on (`too_long` versus
 *   `guardrail`, `no_provider` versus `provider_error`), and the provider is
 *   never paid for a refused call;
 * - a failed call is still a call, with an error **code** — never a vendor
 *   message, which could carry a fragment of the prompt;
 * - the prompt row's optional parameters reach the model only when set, and the
 *   caller's context reaches `can()` field by field, never as `undefined`s;
 * - an unreadable price sheet costs zero and never fails the answer.
 */

import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import { AiService } from '../../../src/modules/ai/ai.service.js';
import { GuardrailsService } from '../../../src/modules/ai/guardrails/guardrails.service.js';
import {
  AiProviderError,
  AiProviderNotConfiguredError,
  type AiProviderAdapter,
} from '../../../src/modules/ai/providers/ai-provider.port.js';
import { AiProviderUnavailableError } from '../../../src/modules/ai/providers/provider-registry.service.js';
import { ConfigValueUnavailableError } from '../../../src/modules/config/config-store.types.js';
import {
  ALICE,
  FakeAiProvider,
  FakeConfigStore,
  FakeEntitlements,
  FakePromptStore,
  FakeProviderRegistry,
  FakeUsageService,
  pricing,
  promptRow,
} from './support/ai-fakes.js';
import { openIntegrationGate } from '../../support/integration-gate.js';

/** A provider registry that cannot resolve anything. */
const failing = (error: Error) => ({
  resolve: async () => {
    throw error;
  },
  resolveChain: async () => {
    throw error;
  },
});

describe('AiService between the gates', () => {
  let provider: FakeAiProvider;
  let prompts: FakePromptStore;
  let usage: FakeUsageService;
  let entitlements: FakeEntitlements;
  let config: FakeConfigStore;

  const build = (
    registry: unknown = new FakeProviderRegistry(provider),
    store: unknown = config,
  ): AiService =>
    new AiService(
      prompts as never,
      registry as never,
      new GuardrailsService(),
      usage as never,
      store as never,
      entitlements as never,
      openIntegrationGate(),
    );

  beforeEach(() => {
    provider = new FakeAiProvider();
    prompts = new FakePromptStore([promptRow()]);
    usage = new FakeUsageService();
    entitlements = new FakeEntitlements();
    config = new FakeConfigStore({ 'ai.model_pricing': {} });
  });

  describe('the kill switch read', () => {
    it('fails closed on a non-Error throw from the config store too', async () => {
      const ai = build(undefined, {
        get: async (key: string) => {
          if (key === 'ai.enabled') throw 'unreachable';
          return config.get(key as never);
        },
      });

      expect(await ai.isEnabled()).toBe(false);
    });
  });

  describe('input guardrails', () => {
    it('refuses a prompt past its own token limit as `too_long`, before the provider', async () => {
      prompts.rows = [promptRow({ tokenLimit: 2 })];

      await expect(
        build().run('test.summarise', { text: 'a much longer review than two tokens' }, {}),
      ).rejects.toMatchObject({ reason: 'too_long' });

      expect(provider.callCount).toBe(0);
      expect(usage.refusals).toEqual([
        expect.objectContaining({ reason: 'too_long', userId: null, region: null }),
      ]);
    });

    it('refuses a denied input as `guardrail`, not `too_long`', async () => {
      prompts.rows = [
        promptRow({ guardrailsJson: { scrubPii: [], denyInput: ['forbidden'], denyOutput: [] } }),
      ];

      await expect(
        build().run('test.summarise', { text: 'something forbidden' }, { userId: ALICE }),
      ).rejects.toMatchObject({ reason: 'guardrail' });
      expect(provider.callCount).toBe(0);
    });
  });

  describe('the model request', () => {
    it('passes the rendered system prompt and the tuning parameters only when the row sets them', async () => {
      prompts.rows = [
        promptRow({
          params: {
            system: 'You summarise for {{audience}}.',
            temperature: 0.2,
            topP: 0.9,
            stopSequences: ['END'],
          },
        }),
      ];

      await build().run('test.summarise', { text: 'a review', audience: 'owners' }, {});

      expect(provider.chatRequests[0]).toMatchObject({
        system: 'You summarise for owners.',
        temperature: 0.2,
        topP: 0.9,
        stopSequences: ['END'],
      });
    });

    it('omits every optional parameter the row leaves unset', async () => {
      prompts.rows = [
        promptRow({ params: { system: null, temperature: null, topP: null } as never }),
      ];

      await build().run('test.summarise', { text: 'a review' }, {});

      const request = provider.chatRequests[0];
      expect(request).toBeDefined();
      expect(request).not.toHaveProperty('system');
      expect(request).not.toHaveProperty('temperature');
      expect(request).not.toHaveProperty('topP');
      expect(request).not.toHaveProperty('stopSequences');
    });

    it('records an anonymous call against no user and no region', async () => {
      await build().run('test.summarise', { text: 'a review' }, {});

      expect(usage.calls[0]).toMatchObject({ userId: null, region: null });
      expect(usage.calls[0]).not.toHaveProperty('error');
    });
  });

  describe('the entitlement ask', () => {
    it('hands `can()` exactly the context fields the caller supplied', async () => {
      const contexts: unknown[] = [];
      entitlements.can = async (context: unknown) => {
        contexts.push(context);
        return { allowed: true } as never;
      };

      const full = {
        userId: ALICE,
        audience: 'consumer' as const,
        roles: ['member'],
        country: 'GB',
        city: 'london',
        ageYears: 31,
        categoryIds: ['c1'],
      };
      await build().run('test.summarise', { text: 'a review' }, full);
      await build().run('test.summarise', { text: 'a review' }, {});

      expect(contexts).toEqual([full, {}]);
      expect(usage.calls[0]).toMatchObject({ userId: ALICE, region: 'GB' });
    });

    it('carries the pipeline reason onto the refusal record', async () => {
      entitlements.deny('quota');

      await expect(
        build().run('test.summarise', { text: 'x' }, { userId: ALICE, country: 'GB' }),
      ).rejects.toMatchObject({ reason: 'not_entitled', denyReason: 'quota' });
      expect(usage.refusals[0]).toMatchObject({ denyReason: 'quota', region: 'GB' });
    });
  });

  describe('the daily ceiling', () => {
    it('shares one bucket between anonymous callers and refuses past it', async () => {
      prompts.rows = [promptRow({ dailyLimit: 3 })];
      usage.setCallsToday(3);

      await expect(build().run('test.summarise', { text: 'x' }, {})).rejects.toMatchObject({
        reason: 'prompt_limit',
      });
      expect(provider.callCount).toBe(0);
    });
  });

  describe('provider resolution', () => {
    it('turns an unavailable capability into `no_provider`', async () => {
      const ai = build(
        failing(new AiProviderUnavailableError('chat', 'not_selected', null, 'no chat provider')),
      );

      await expect(ai.run('test.summarise', { text: 'x' }, {})).rejects.toMatchObject({
        reason: 'no_provider',
        message: 'no chat provider',
      });
      expect(usage.refusals[0]).toMatchObject({ reason: 'no_provider' });
    });

    it('turns an undeployed key into `no_provider` for an embedding too', async () => {
      const ai = build(failing(new AiProviderNotConfiguredError('openai')));

      await expect(ai.embed(['doc'], 'ai.assistant', {})).rejects.toMatchObject({
        reason: 'no_provider',
      });
    });

    it('lets any other resolution failure through untranslated', async () => {
      const ai = build(failing(new TypeError('registry bug')));

      await expect(ai.run('test.summarise', { text: 'x' }, {})).rejects.toBeInstanceOf(TypeError);
      expect(usage.refusals).toEqual([]);
    });

    it('refuses an adapter that cannot chat, or cannot embed, without calling it', async () => {
      const mute = { name: 'openai', supports: () => true, isConfigured: () => true };
      const ai = build(new FakeProviderRegistry(mute as unknown as AiProviderAdapter));

      await expect(ai.run('test.summarise', { text: 'x' }, {})).rejects.toMatchObject({
        reason: 'no_provider',
      });
      await expect(ai.embed(['doc'], 'ai.assistant', {})).rejects.toMatchObject({
        reason: 'no_provider',
      });
    });
  });

  describe('a call that fails after the provider was reached', () => {
    it('records the HTTP status as the error code, never the vendor message', async () => {
      provider = new FakeAiProvider({
        failWith: new AiProviderError('openai', 'chat', 'secret prompt fragment', 429),
      });

      await expect(
        build().run('test.summarise', { text: 'x' }, { userId: ALICE }),
      ).rejects.toMatchObject({ reason: 'provider_error' });

      expect(usage.calls).toEqual([
        expect.objectContaining({
          error: 'provider_429',
          userId: ALICE,
          costMicros: 0,
          usage: { inputTokens: 0, outputTokens: 0 },
        }),
      ]);
      expect(JSON.stringify(usage.calls)).not.toContain('secret prompt fragment');
    });

    it('codes a status-less provider error, an undeployed key and anything else', async () => {
      const codes: string[] = [];
      for (const failWith of [
        new AiProviderError('openai', 'chat', 'reset'),
        new AiProviderNotConfiguredError('openai'),
        new Error('socket hang up'),
      ]) {
        provider = new FakeAiProvider({ failWith });
        usage = new FakeUsageService();
        // oxlint-disable-next-line no-await-in-loop -- one fresh service per failure
        await expect(build().run('test.summarise', { text: 'x' }, {})).rejects.toMatchObject({
          reason: 'provider_error',
        });
        codes.push(String(usage.calls[0]?.error));
      }

      expect(codes).toEqual(['provider_error', 'not_configured', 'unknown']);
    });

    it('refuses a denied answer as `guardrail` but still records the spent call', async () => {
      prompts.rows = [
        promptRow({ guardrailsJson: { scrubPii: [], denyInput: [], denyOutput: ['leak'] } }),
      ];
      provider = new FakeAiProvider({ answer: 'here is the leak' });

      await expect(build().run('test.summarise', { text: 'x' }, {})).rejects.toMatchObject({
        reason: 'guardrail',
      });
      expect(usage.calls).toEqual([expect.objectContaining({ error: 'guardrail_output' })]);
    });

    it('records a failed embedding as a call with a code and refuses with `provider_error`', async () => {
      provider = new FakeAiProvider({
        failWith: new AiProviderError('openai', 'embed', 'boom', 500),
      });

      await expect(
        build().embed(['doc'], 'ai.assistant', { userId: ALICE, country: 'GB' }),
      ).rejects.toMatchObject({ reason: 'provider_error' });
      expect(usage.calls).toEqual([
        expect.objectContaining({
          promptKey: 'embed',
          error: 'provider_500',
          userId: ALICE,
          region: 'GB',
        }),
      ]);
    });
  });

  describe('embed', () => {
    it('records an anonymous failed embedding against no user and no region', async () => {
      provider = new FakeAiProvider({ failWith: new Error('timeout') });

      await expect(build().embed(['doc'], 'ai.assistant', {})).rejects.toMatchObject({
        reason: 'provider_error',
      });
      expect(usage.calls[0]).toMatchObject({ userId: null, region: null, error: 'unknown' });
    });

    it('refuses a feature key the catalogue does not know, before asking `can()`', async () => {
      await expect(build().embed(['doc'], 'not.a.feature', {})).rejects.toMatchObject({
        reason: 'not_entitled',
      });
      expect(entitlements.asked).toEqual([]);
      expect(provider.callCount).toBe(0);
    });

    it('records an anonymous embedding against no user', async () => {
      const result = await build().embed(['a', 'b'], 'ai.assistant', {});

      expect(result.vectors).toHaveLength(2);
      expect(usage.calls[0]).toMatchObject({ userId: null, region: null, promptKey: 'embed' });
    });

    /*
     * P83b. A `null` key is the honest answer for a call no plan sells, and
     * the indexer has no account to resolve one against. What must remain true
     * is that it skips **only** `can()`: the kill switch still refuses, and a
     * *mistyped* key is still a refusal rather than a silent ungating.
     */
    it('skips `can()` for a null gate key, because no plan sells an embedding', async () => {
      const result = await build().embed(['a'], null, {});

      expect(result.vectors).toHaveLength(1);
      expect(entitlements.asked).toEqual([]);
    });

    it('still refuses a null-gated embedding when the kill switch is off', async () => {
      config.set('ai.enabled', false);

      await expect(build().embed(['a'], null, {})).rejects.toMatchObject({ reason: 'disabled' });
      expect(provider.callCount).toBe(0);
    });

    it('passes the administrator’s dimension to the vendor, and omits it when there is none', async () => {
      await build().embed(['a'], null, {}, 768);
      expect(provider.embedRequests[0]).toMatchObject({ dimensions: 768 });

      await build().embed(['a'], null, {});
      expect(Object.hasOwn(provider.embedRequests[1] ?? {}, 'dimensions')).toBe(false);
    });
  });

  describe('transcribe', () => {
    it('answers the text and records the call against the caller', async () => {
      const result = await build().transcribe(
        Buffer.from('audio'),
        'audio/mp4',
        null,
        { userId: ALICE, country: 'GB' },
        { language: 'en-GB' },
      );

      expect(result.text).toBe('coffee near me');
      expect(provider.transcribeRequests[0]).toMatchObject({
        mimeType: 'audio/mp4',
        language: 'en-GB',
      });
      expect(usage.calls[0]).toMatchObject({
        promptKey: 'transcribe',
        capability: 'transcribe',
        userId: ALICE,
        region: 'GB',
      });
    });

    it('lowers the wait below `ai.timeout_ms` and never raises it', async () => {
      // The service measures the bound it has left off the clock; frozen, the
      // figure is the bound itself rather than the bound less a loaded machine's
      // millisecond (a 19 999 found at TASK-096).
      const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now());
      onTestFinished(() => clock.mockRestore());
      const ai = build();
      await ai.transcribe(Buffer.from('a'), 'audio/mp4', null, {}, { timeoutMs: 1_500 });
      expect(provider.transcribeRequests[0]?.timeoutMs).toBe(1_500);

      // The configured ceiling wins over a caller asking for longer — the rule
      // `min(ai_prompts.token_limit, ai.max_input_tokens)` states for size.
      await ai.transcribe(Buffer.from('a'), 'audio/mp4', null, {}, { timeoutMs: 10 * 60_000 });
      expect(provider.transcribeRequests[1]?.timeoutMs).toBe(
        await config.get('ai.timeout_ms' as never),
      );
    });

    it('refuses a provider whose adapter cannot transcribe, without calling it', async () => {
      provider = new FakeAiProvider({ capabilities: ['chat'] });
      const deaf: AiProviderAdapter = {
        name: 'anthropic',
        supports: () => true,
        isConfigured: () => true,
      };

      await expect(
        build(new FakeProviderRegistry(deaf)).transcribe(Buffer.from('a'), 'audio/mp4', null, {}),
      ).rejects.toMatchObject({ reason: 'no_provider' });
    });

    it('records a failed transcription as a call with a code, never the vendor’s message', async () => {
      provider = new FakeAiProvider({
        failWith: new AiProviderError('openai', 'transcribe', 'quota for key sk-live-…', 429),
      });

      await expect(
        build().transcribe(Buffer.from('a'), 'audio/mp4', null, { userId: ALICE }),
      ).rejects.toMatchObject({ reason: 'provider_error' });

      expect(usage.calls[0]).toMatchObject({ promptKey: 'transcribe', error: 'provider_429' });
      expect(JSON.stringify(usage.calls[0])).not.toContain('sk-live-');
    });

    it('refuses a mistyped feature key rather than treating it as no gate', async () => {
      await expect(
        build().transcribe(Buffer.from('a'), 'audio/mp4', 'not.a.feature', {}),
      ).rejects.toMatchObject({ reason: 'not_entitled' });
      expect(provider.callCount).toBe(0);
    });
  });

  describe('pricing', () => {
    it('costs zero in USD when the price sheet has no value yet, and still answers', async () => {
      const ai = build(undefined, {
        get: async (key: string) => {
          if (key === 'ai.model_pricing') throw new ConfigValueUnavailableError(key);
          return config.get(key as never);
        },
      });

      const result = await ai.run('test.summarise', { text: 'x' }, {});
      expect(result).toMatchObject({ costMicros: 0, currency: 'USD' });
    });

    it('costs zero when the price sheet cannot be read at all, whatever was thrown', async () => {
      for (const thrown of [new Error('down'), 'down']) {
        const ai = build(undefined, {
          get: async (key: string) => {
            if (key === 'ai.model_pricing') throw thrown;
            return config.get(key as never);
          },
        });

        // oxlint-disable-next-line no-await-in-loop -- one service per failure shape
        const result = await ai.run('test.summarise', { text: 'x' }, {});
        expect(result).toMatchObject({ costMicros: 0, currency: 'USD' });
      }
    });

    it('prices in the currency the sheet names', async () => {
      config.set('ai.model_pricing', pricing('test-model-1', 3_000_000, 15_000_000, 'EUR'));

      const result = await build().run('test.summarise', { text: 'x' }, {});
      expect(result.currency).toBe('EUR');
      expect(result.costMicros).toBeGreaterThan(0);
    });
  });
});
