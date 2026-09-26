/**
 * The integration provider registry (P91c · TASK-091c; ADR-120).
 *
 * The acceptance criterion — **primary throws → secondary answers** — is
 * asserted against each of the three subsystems that read a failover order
 * (email, geocoder, AI), through their real registries and the registry's
 * pure order; CAPTCHA, which reads the switch and the ceiling but never
 * fails over, is asserted to refuse instead. Then the registry's own
 * posture (cache, fail-open ceiling, a log that never throws) and the
 * console's rules. The SQL is `integrations.integration.test.ts`'s.
 */

import { beforeEach, describe, expect, it } from 'vitest';

import type { EnvService } from '../../../src/env/env.service.js';
import { AiService } from '../../../src/modules/ai/ai.service.js';
import { GuardrailsService } from '../../../src/modules/ai/guardrails/guardrails.service.js';
import { AiProviderError } from '../../../src/modules/ai/providers/ai-provider.port.js';
import { ProviderRegistry } from '../../../src/modules/ai/providers/provider-registry.service.js';
import {
  IntegrationAdminService,
  IntegrationRejectedError,
} from '../../../src/modules/config/integrations/integration-admin.service.js';
import {
  CACHE_MS,
  IntegrationRegistry,
  integrationErrorCode,
  type IntegrationRedis,
} from '../../../src/modules/config/integrations/integration-registry.service.js';
import type {
  IntegrationProviderPatch,
  IntegrationProviderRow,
} from '../../../src/modules/config/integrations/integration.store.js';
import { GeocodingService } from '../../../src/modules/geo/geocoding/geocoding.service.js';
import { CaptchaService } from '../../../src/modules/identity/captcha/captcha.service.js';
import { NotificationMetrics } from '../../../src/modules/notification/notification-metrics.js';
import { EmailProviderRegistry } from '../../../src/modules/notification/providers/email-provider.registry.js';
import { AllProvidersFailedError } from '../../../src/modules/notification/providers/provider.types.js';
import {
  FakeAiProvider,
  FakeConfigStore as FakeAiConfig,
  FakeEntitlements,
  FakePromptStore,
  FakeUsageService,
  promptRow,
} from '../ai/support/ai-fakes.js';
import {
  CountingGeocodingProvider,
  FakeConfigStore as FakeGeoConfig,
  FakeRedis,
  fakeFetch,
} from '../geo/support/fakes.js';
import { FakeEmailProvider, FakeMeter } from '../notification/support/fakes.js';
import { FakeIntegrationGate } from '../../support/integration-gate.js';

const message = {
  to: 'ada@example.org',
  subject: 'Hello',
  text: 'Hello',
  fromAddress: 'no-reply@jeiger.local',
  fromName: 'JEIGER',
};

function env(values: Record<string, unknown> = {}, production = false): EnvService {
  return {
    get: (key: string) => values[key],
    optional: (key: string) => values[key],
    isProduction: production,
  } as unknown as EnvService;
}

/* ----------------------------------------------- primary throws → secondary */

describe('failover: email', () => {
  function build(gate: FakeIntegrationGate, providers: FakeEmailProvider[], order: string[]) {
    return new EmailProviderRegistry(
      env({ EMAIL_PROVIDER: 'smtp' }),
      { get: async () => order } as never,
      new NotificationMetrics(new FakeMeter() as never),
      providers,
      gate,
    );
  }

  it('sends through the secondary an administrator gave a priority when the primary throws', async () => {
    const sendgrid = new FakeEmailProvider('sendgrid');
    const brevo = new FakeEmailProvider('brevo');
    sendgrid.failWith = 'sendgrid is down';
    const gate = new FakeIntegrationGate({ 'email.brevo': { priority: 1 } });

    const outcome = await build(gate, [sendgrid, brevo], ['sendgrid']).send(message);

    expect(outcome.provider).toBe('brevo');
    expect(brevo.sent).toHaveLength(1);
    expect(gate.errors).toEqual([{ key: 'email.sendgrid', operation: 'send', code: 'error' }]);
  });

  it('does not fail over to a provider with no priority — the seeded state', async () => {
    const sendgrid = new FakeEmailProvider('sendgrid');
    const brevo = new FakeEmailProvider('brevo');
    sendgrid.failWith = 'down';
    await expect(
      build(new FakeIntegrationGate(), [sendgrid, brevo], ['sendgrid']).send(message),
    ).rejects.toBeInstanceOf(AllProvidersFailedError);
    expect(brevo.sent).toHaveLength(0);
  });

  it('skips a disabled primary and a primary over its ceiling', async () => {
    const sendgrid = new FakeEmailProvider('sendgrid');
    const brevo = new FakeEmailProvider('brevo');
    const disabled = build(
      new FakeIntegrationGate({ 'email.sendgrid': { enabled: false } }),
      [sendgrid, brevo],
      ['sendgrid', 'brevo'],
    );
    expect((await disabled.send(message)).provider).toBe('brevo');
    expect(sendgrid.sent).toHaveLength(0);

    const gate = new FakeIntegrationGate({ 'email.sendgrid': { rateLimitPerMinute: 1 } });
    const limited = build(gate, [sendgrid, brevo], ['sendgrid', 'brevo']);
    expect((await limited.send(message)).provider).toBe('sendgrid');
    expect((await limited.send(message)).provider).toBe('brevo');
    expect(gate.errors).toEqual([
      { key: 'email.sendgrid', operation: 'send', code: 'rate_limited' },
    ]);
  });
});

describe('failover: geocoder', () => {
  it('answers from the secondary when the selected geocoder throws', async () => {
    const config = new FakeGeoConfig();
    config.set('geo.geocoder_provider', 'google');
    const gate = new FakeIntegrationGate({ 'geocoder.mapbox': { priority: 5 } });
    const service = new GeocodingService(
      config as never,
      env(),
      new FakeRedis(),
      fakeFetch([]),
      gate,
    );
    const google = new CountingGeocodingProvider('google');
    google.geocode = async () => {
      google.forwardCalls += 1;
      throw Object.assign(new Error('quota'), { name: 'GeocodingProviderError' });
    };
    const mapbox = new CountingGeocodingProvider('mapbox');
    const built = (service as unknown as { providers: Map<string, unknown> }).providers;
    built.set('google', google);
    built.set('mapbox', mapbox);

    const answer = await service.geocode('Berlin');
    expect(answer.provider).toBe('mapbox');
    expect(google.forwardCalls).toBe(1);
    expect(mapbox.forwardCalls).toBe(1);
    expect(gate.errors).toEqual([
      { key: 'geocoder.google', operation: 'geocode', code: 'geocoding_provider_error' },
    ]);

    // Without a priority the selected provider's throw is the answer, as before.
    const alone = new GeocodingService(
      config as never,
      env(),
      new FakeRedis(),
      fakeFetch([]),
      new FakeIntegrationGate(),
    );
    (alone as unknown as { providers: Map<string, unknown> }).providers.set('google', google);
    await expect(alone.geocode('Paris')).rejects.toThrow('quota');
  });

  it('never fails over from `none`, the off switch', async () => {
    const config = new FakeGeoConfig();
    const service = new GeocodingService(
      config as never,
      env(),
      new FakeRedis(),
      fakeFetch([]),
      new FakeIntegrationGate({ 'geocoder.nominatim': { priority: 1 } }),
    );
    await expect(service.geocode('Berlin')).rejects.toThrow(/No geocoding provider is selected/u);
  });
});

const failing = () =>
  new FakeAiProvider({
    name: 'openai',
    capabilities: ['chat', 'embed'],
    failWith: new AiProviderError('openai', 'chat', 'overloaded', 529),
  });

describe('failover: AI', () => {
  function service(adapters: FakeAiProvider[], gate: FakeIntegrationGate) {
    const config = new FakeAiConfig({
      'ai.providers': { chat: 'openai', embed: 'openai' },
      'ai.models': { chat: 'gpt-primary', embed: 'embed-primary' },
      'ai.model_pricing': {},
    } as never);
    const registry = new ProviderRegistry(
      adapters as never,
      config as never,
      env({ AI_PROVIDER: 'openai', AI_DEFAULT_MODEL: 'default-model' }),
      gate,
    );
    const usage = new FakeUsageService();
    return {
      usage,
      registry,
      ai: new AiService(
        new FakePromptStore([promptRow()]) as never,
        registry,
        new GuardrailsService(),
        usage as never,
        config as never,
        new FakeEntitlements() as never,
        gate,
      ),
    };
  }

  it('answers from the configured secondary, with the secondary’s own model', async () => {
    const anthropic = new FakeAiProvider({
      name: 'anthropic',
      capabilities: ['chat'],
      answer: 'Rescued.',
    });
    const gate = new FakeIntegrationGate({
      'ai.anthropic': { priority: 1, settings: { models: { chat: 'claude-secondary' } } },
    });
    const { ai, usage } = service([failing(), anthropic], gate);

    const result = await ai.run('test.summarise', { text: 'a review' }, {});

    expect(result).toMatchObject({ text: 'Rescued.', provider: 'anthropic' });
    expect(anthropic.chatRequests[0]?.model).toBe('claude-secondary');
    expect(usage.calls.map((call) => [call.provider, call.error ?? null])).toEqual([
      ['openai', 'provider_529'],
      ['anthropic', null],
    ]);
    expect(gate.errors).toEqual([{ key: 'ai.openai', operation: 'chat', code: 'provider_529' }]);
  });

  it('does not fail over to a vendor with a priority and no model for the capability', async () => {
    const anthropic = new FakeAiProvider({ name: 'anthropic', capabilities: ['chat'] });
    const { ai } = service(
      [failing(), anthropic],
      new FakeIntegrationGate({ 'ai.anthropic': { priority: 1 } }),
    );
    await expect(ai.run('test.summarise', { text: 'x' }, {})).rejects.toMatchObject({
      reason: 'provider_error',
    });
    expect(anthropic.callCount).toBe(0);
  });

  it('never fails an embedding over', async () => {
    const google = new FakeAiProvider({ name: 'google', capabilities: ['chat', 'embed'] });
    const primary = new FakeAiProvider({
      name: 'openai',
      capabilities: ['chat', 'embed'],
      failWith: new AiProviderError('openai', 'embed', 'down', 503),
    });
    const { ai, registry } = service(
      [primary, google],
      new FakeIntegrationGate({
        'ai.google': { priority: 1, settings: { models: { chat: 'g-chat', embed: 'g-embed' } } },
      }),
    );
    expect((await registry.resolveChain('embed')).map((entry) => entry.provider)).toEqual([
      'openai',
    ]);
    await expect(ai.embed(['text'], null, {})).rejects.toMatchObject({ reason: 'provider_error' });
    expect(google.callCount).toBe(0);
  });

  it('resolves a disabled primary as `disabled`, and fails over from it when configured', async () => {
    const anthropic = new FakeAiProvider({ name: 'anthropic', capabilities: ['chat'] });
    const gate = new FakeIntegrationGate({
      'ai.openai': { enabled: false },
      'ai.anthropic': { priority: 1, settings: { models: { chat: 'claude-secondary' } } },
    });
    const { registry } = service([failing(), anthropic], gate);
    await expect(registry.resolve('chat')).rejects.toMatchObject({ reason: 'disabled' });
    expect((await registry.resolveChain('chat')).map((entry) => entry.provider)).toEqual([
      'anthropic',
    ]);
  });
});

describe('CAPTCHA reads the registry and never fails over', () => {
  const captcha = (gate: FakeIntegrationGate) =>
    new CaptchaService(
      {
        get: async (key: string) =>
          key === 'security.captcha_provider' ? 'turnstile' : ['registration'],
      } as never,
      env({ CAPTCHA_SECRET_KEY: 'sekrit' }),
      gate,
    );

  it('refuses as `unavailable` when its provider is disabled, even with a secondary', async () => {
    const service = captcha(
      new FakeIntegrationGate({
        'captcha.turnstile': { enabled: false },
        'captcha.hcaptcha': { priority: 1 },
      }),
    );
    await expect(service.assertSatisfied('registration', 'token', undefined)).rejects.toMatchObject(
      {
        reason: 'unavailable',
      },
    );
  });

  it('refuses as `unavailable` past its ceiling, and logs it', async () => {
    const gate = new FakeIntegrationGate({ 'captcha.turnstile': { rateLimitPerMinute: 1 } });
    const service = captcha(gate);
    const provider = (await service.activeProvider()) as unknown as {
      verify: () => Promise<{ ok: boolean }>;
    };
    provider.verify = async () => ({ ok: true });
    await expect(
      service.assertSatisfied('registration', 'token', undefined),
    ).resolves.toBeUndefined();
    await expect(service.assertSatisfied('registration', 'token', undefined)).rejects.toMatchObject(
      {
        reason: 'unavailable',
      },
    );
    expect(gate.errors).toEqual([
      { key: 'captcha.turnstile', operation: 'verify', code: 'rate_limited' },
    ]);
  });
});

/* -------------------------------------------------------- the registry */

class FakeRegistryStore {
  reads = 0;
  failReads = false;
  failWrites = false;
  rowsList: IntegrationProviderRow[] = [];
  readonly errors: { key: string; operation: string; code: string }[] = [];

  async rows(): Promise<IntegrationProviderRow[]> {
    this.reads += 1;
    if (this.failReads) throw new Error('database down');
    return this.rowsList;
  }
  async insertError(key: string, operation: string, code: string): Promise<void> {
    if (this.failWrites) throw new Error('database down');
    this.errors.push({ key, operation, code });
  }
}

class FakeCounterRedis implements IntegrationRedis {
  counts = new Map<string, number>();
  fail = false;
  async incr(key: string): Promise<number> {
    if (this.fail) throw new Error('redis down');
    const next = (this.counts.get(key) ?? 0) + 1;
    this.counts.set(key, next);
    return next;
  }
  async expire(): Promise<number> {
    return 1;
  }
}

function row(key: string, patch: Partial<IntegrationProviderRow> = {}): IntegrationProviderRow {
  return {
    providerKey: key as IntegrationProviderRow['providerKey'],
    enabled: true,
    priority: null,
    rateLimitPerMinute: null,
    settings: {},
    credentialEncrypted: null,
    updatedBy: null,
    updatedAt: new Date(),
    ...patch,
  };
}

describe('IntegrationRegistry', () => {
  let store: FakeRegistryStore;
  let redis: FakeCounterRedis;
  let registry: IntegrationRegistry;

  beforeEach(() => {
    store = new FakeRegistryStore();
    redis = new FakeCounterRedis();
    registry = new IntegrationRegistry(store as never, { get: async () => 30 } as never, redis);
  });

  it('orders by the rows, reading them once per cache window', async () => {
    store.rowsList = [row('email.brevo', { priority: 2 }), row('email.smtp', { priority: 1 })];
    expect(await registry.order('email', ['email.sendgrid'])).toEqual([
      'email.sendgrid',
      'email.smtp',
      'email.brevo',
    ]);
    await registry.order('email', ['email.sendgrid']);
    await registry.isEnabled('email.brevo');
    expect(store.reads).toBe(1);
    registry.invalidate();
    await registry.isEnabled('email.brevo');
    expect(store.reads).toBe(2);
    expect(CACHE_MS).toBeGreaterThan(0);
  });

  it('serves the last rows — or the seeded state — when the table cannot be read', async () => {
    store.failReads = true;
    expect(await registry.order('geocoder', ['geocoder.google'])).toEqual(['geocoder.google']);
    expect(await registry.isEnabled('geocoder.google')).toBe(true);
  });

  it('counts a ceiling per minute, and allows the call when Redis cannot count', async () => {
    store.rowsList = [row('sms.twilio', { rateLimitPerMinute: 2 })];
    const now = new Date('2026-09-26T12:00:10.000Z');
    expect(await registry.acquire('sms.twilio', now)).toBe(true);
    expect(await registry.acquire('sms.twilio', now)).toBe(true);
    expect(await registry.acquire('sms.twilio', now)).toBe(false);
    expect(await registry.acquire('sms.twilio', new Date('2026-09-26T12:01:00.000Z'))).toBe(true);
    // No ceiling: Redis is not even asked.
    expect(await registry.acquire('email.smtp', now)).toBe(true);
    redis.fail = true;
    expect(await registry.acquire('sms.twilio', now)).toBe(true);
  });

  it('logs a code, never a message, and never throws', async () => {
    await registry.recordError('email.sendgrid', 'send', new Error('bounced ada@example.org'));
    await registry.recordError('email.sendgrid', 'send', 'rate_limited');
    expect(store.errors).toEqual([
      { key: 'email.sendgrid', operation: 'send', code: 'error' },
      { key: 'email.sendgrid', operation: 'send', code: 'rate_limited' },
    ]);
    store.failWrites = true;
    await expect(registry.recordError('email.sendgrid', 'send', 'x')).resolves.toBeUndefined();
  });

  it('names errors by status, abort or class', () => {
    expect(integrationErrorCode({ status: 503 })).toBe('http_503');
    expect(integrationErrorCode(Object.assign(new Error('x'), { name: 'TimeoutError' }))).toBe(
      'timeout',
    );
    expect(integrationErrorCode(new AiProviderError('openai', 'chat', 'x'))).toBe(
      'ai_provider_error',
    );
    expect(integrationErrorCode(null)).toBe('unknown');
  });
});

/* -------------------------------------------------------- the console */

class FakeAdminStore {
  readonly data = new Map<string, IntegrationProviderRow>();
  async rows(): Promise<IntegrationProviderRow[]> {
    return [...this.data.values()];
  }
  async rowFor(key: string): Promise<IntegrationProviderRow | null> {
    return this.data.get(key) ?? null;
  }
  async upsert(key: string, patch: IntegrationProviderPatch): Promise<IntegrationProviderRow> {
    const next = row(key, { ...this.data.get(key), ...patch });
    this.data.set(key, next);
    return next;
  }
  async setCredential(key: string, sealed: Buffer | null): Promise<void> {
    this.data.set(key, row(key, { ...this.data.get(key), credentialEncrypted: sealed }));
  }
}

const fieldOf = async (run: Promise<unknown>) => {
  try {
    await run;
  } catch (error) {
    expect(error).toBeInstanceOf(IntegrationRejectedError);
    return (error as IntegrationRejectedError).fieldErrors[0];
  }
  throw new Error('expected a refusal');
};

describe('IntegrationAdminService', () => {
  let store: FakeAdminStore;
  let audit: { action: string; before: unknown; after: unknown }[];
  let admin: IntegrationAdminService;
  let invalidated: number;

  beforeEach(() => {
    store = new FakeAdminStore();
    audit = [];
    invalidated = 0;
    admin = new IntegrationAdminService(
      {
        transaction: async (work: (manager: never) => unknown) => work(undefined as never),
        manager: {},
      } as never,
      store as never,
      { invalidate: () => (invalidated += 1) } as never,
      {
        record: async (record: { action: string; before?: unknown; after?: unknown }) => {
          audit.push({ action: record.action, before: record.before, after: record.after });
        },
      } as never,
      env({
        SENDGRID_API_KEY: 'SG.replace_me',
        BREVO_API_KEY: 'xkeysib-real',
        GOOGLE_MAPS_API_KEY: 'k',
      }),
      { seal: (field: string, value: string) => Buffer.from(`${field}|${value}`) } as never,
    );
  });

  it('lists every catalogued provider with whether its secret is deployed, never the value', async () => {
    const providers = await admin.list();
    const byKey = new Map(providers.map((provider) => [provider.key, provider]));
    expect(byKey.get('email.sendgrid')).toMatchObject({
      configured: false,
      secretEnv: ['SENDGRID_API_KEY'],
    });
    expect(byKey.get('email.brevo')?.configured).toBe(true);
    expect(byKey.get('geocoder.nominatim')?.configured).toBe(true);
    expect(byKey.get('automation.zapier')).toMatchObject({
      configured: false,
      hasCredential: false,
    });
    expect(byKey.get('captcha.turnstile')?.failover).toBe(false);
    expect(JSON.stringify(providers)).not.toContain('xkeysib-real');
  });

  it('refuses a priority where nothing reads one, and models anywhere but AI', async () => {
    expect(await fieldOf(admin.update('captcha.hcaptcha', { priority: 1 }, 'admin'))).toMatchObject(
      {
        field: 'priority',
        code: 'failover_unsupported',
      },
    );
    expect(
      await fieldOf(admin.update('email.brevo', { settings: { models: { chat: 'x' } } }, 'admin')),
    ).toMatchObject({ field: 'settings.models', code: 'not_ai' });
    expect(
      await fieldOf(admin.update('ai.google', { settings: { models: { embed: 'x' } } }, 'admin')),
    ).toMatchObject({ field: 'settings.models.embed', code: 'failover_unsupported' });
    expect(
      await fieldOf(
        admin.update('ai.anthropic', { settings: { models: { transcribe: 'x' } } }, 'admin'),
      ),
    ).toMatchObject({ field: 'settings.models.transcribe', code: 'unsupported' });
    expect(
      await fieldOf(admin.update('ai.openai', { settings: { apiKey: 'sk' } }, 'admin')),
    ).toMatchObject({ field: 'settings' });
    expect(audit).toHaveLength(0);
  });

  it('writes a priority, audits it and clears the cache', async () => {
    const saved = await admin.update(
      'email.brevo',
      { priority: 3, rateLimitPerMinute: 600 },
      'admin',
    );
    expect(saved).toMatchObject({ priority: 3, rateLimitPerMinute: 600, enabled: true });
    expect(audit).toEqual([
      {
        action: 'integration.update',
        before: null,
        after: expect.objectContaining({ priority: 3, hasCredential: false }),
      },
    ]);
    expect(invalidated).toBe(1);
  });

  it('seals a vault credential and refuses one for an environment secret', async () => {
    expect(await fieldOf(admin.setCredential('email.sendgrid', 'SG.xyz', 'admin'))).toMatchObject({
      field: 'credential',
      code: 'secret_is_environment',
    });
    expect(await fieldOf(admin.setCredential('geocoder.nominatim', 'x', 'admin'))).toMatchObject({
      code: 'no_secret',
    });

    await admin.setCredential('automation.zapier', 'zap-secret', 'admin');
    expect(store.data.get('automation.zapier')?.credentialEncrypted?.toString()).toBe(
      'integration_providers.credential|zap-secret',
    );
    expect(JSON.stringify(audit)).not.toContain('zap-secret');
    expect(audit.at(-1)).toMatchObject({
      action: 'integration.credential_set',
      after: { hasCredential: true },
    });
  });
});
