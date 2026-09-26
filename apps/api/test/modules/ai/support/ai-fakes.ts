/* oxlint-disable no-await-in-loop -- in-memory fakes whose methods are `async`
   only because the real ones are. Nothing here touches a socket. */
/**
 * In-memory stand-ins for everything `modules/ai` reaches outside itself.
 *
 * The arrangement `test/modules/commerce/support/commerce-fakes.ts`
 * established, and for its reason: every dependency this module has *is* a
 * narrow surface in production — `ConfigStore.get`, `EntitlementResolver.can`,
 * `AnalyticsEventsService.record`, and the one-method
 * `AiProviderAdapter` — which is what makes each of these a few lines rather
 * than a Testcontainers boot.
 *
 * **`FakeAiProvider` is the one that carries weight.** The four P27 acceptance
 * criteria are all statements about what the platform does *around* a model,
 * so every one of them needs a model that answers deterministically, records
 * what it was asked, and can be told to fail. It also records **how many times
 * it was called**, because three of the four criteria are ultimately the
 * assertion "and the provider was never reached" — a kill switch that refuses
 * after paying for the call is not a kill switch.
 */

import type {
  AiCapability,
  AiGuardrails,
  AiModelPricing,
  AiPromptParams,
  AiProviderName,
  CurrencyCode,
  Decision,
  FeatureKey,
} from '@jeiger/contracts';

import type {
  AiPromptRow,
  AiUsageDailyRow,
} from '../../../../src/modules/ai/entities/ai.entity.js';
import type {
  AiChatRequest,
  AiChatResponse,
  AiEmbedRequest,
  AiEmbedResponse,
  AiProviderAdapter,
  AiTranscribeRequest,
  AiTranscribeResponse,
} from '../../../../src/modules/ai/providers/ai-provider.port.js';
import type { CallRecord, RefusalRecord } from '../../../../src/modules/ai/usage/usage.service.js';
import type { UsageIncrement } from '../../../../src/modules/ai/usage/usage.store.js';

export { fakeConfig, FakeConfigStore } from '../../business/support/fakes.js';

export const ALICE = 'aaaaaaaa-2727-4727-8727-272727272727';
export const ADMIN = 'cccccccc-2727-4727-8727-272727272727';

/* ------------------------------------------------------------------ prompts */

const DEFAULT_PARAMS: AiPromptParams = { stopSequences: [] };

const DEFAULT_GUARDRAIL_ROW: AiGuardrails = {
  scrubPii: [],
  denyInput: [],
  denyOutput: [],
};

/** An `ai_prompts` row with the defaults a freshly written version has. */
export function promptRow(overrides: Partial<AiPromptRow> = {}): AiPromptRow {
  return {
    id: '11111111-2727-4727-8727-272727272727',
    key: 'test.summarise',
    version: 1,
    description: null,
    capability: 'chat' as AiCapability,
    template: 'Summarise this: {{text}}',
    model: null,
    params: DEFAULT_PARAMS,
    guardrailsJson: DEFAULT_GUARDRAIL_ROW,
    featureKey: 'ai.assistant',
    planRequired: null,
    dailyLimit: null,
    tokenLimit: null,
    active: true,
    updatedBy: null,
    createdAt: new Date('2026-09-10T00:00:00.000Z'),
    updatedAt: new Date('2026-09-10T00:00:00.000Z'),
    ...overrides,
  } as AiPromptRow;
}

/** `PromptStore`, holding rows in an array. */
export class FakePromptStore {
  constructor(public rows: AiPromptRow[] = []) {}

  async findActive(key: string): Promise<AiPromptRow | null> {
    return this.rows.find((row) => row.key === key && row.active) ?? null;
  }

  async listActive(): Promise<AiPromptRow[]> {
    return this.rows.filter((row) => row.active);
  }

  async history(key: string): Promise<AiPromptRow[]> {
    return this.rows
      .filter((row) => row.key === key)
      .toSorted((left, right) => right.version - left.version);
  }

  async findById(id: string): Promise<AiPromptRow | null> {
    return this.rows.find((row) => row.id === id) ?? null;
  }

  async keys(): Promise<string[]> {
    return [...new Set(this.rows.map((row) => row.key))].toSorted();
  }
}

/* ------------------------------------------------------------------- usage */

/** `UsageStore`, with the upsert modelled as a map keyed the index's way. */
export class FakeUsageStore {
  readonly increments: UsageIncrement[] = [];
  readonly rows = new Map<string, AiUsageDailyRow>();

  async increment(increment: UsageIncrement): Promise<void> {
    this.increments.push(increment);
    const key = [
      increment.day,
      increment.userId ?? 'none',
      increment.promptKey,
      increment.model,
    ].join('|');

    const existing = this.rows.get(key);
    this.rows.set(key, {
      id: key,
      day: increment.day,
      userId: increment.userId,
      promptKey: increment.promptKey,
      model: increment.model,
      calls: (existing?.calls ?? 0) + 1,
      errors: (existing?.errors ?? 0) + (increment.failed ? 1 : 0),
      inputTokens: String(Number(existing?.inputTokens ?? 0) + increment.inputTokens),
      outputTokens: String(Number(existing?.outputTokens ?? 0) + increment.outputTokens),
      costMicros: String(Number(existing?.costMicros ?? 0) + increment.costMicros),
      currency: increment.currency,
      updatedAt: new Date(),
    } as AiUsageDailyRow);
  }

  async callsToday(_day: string, userId: string | null, promptKey: string): Promise<number> {
    let total = 0;
    for (const row of this.rows.values()) {
      if (row.promptKey === promptKey && row.userId === userId) total += row.calls;
    }
    return total;
  }

  async listBetween(from: string, to: string): Promise<AiUsageDailyRow[]> {
    return [...this.rows.values()]
      .filter((row) => row.day >= from && row.day <= to)
      .toSorted((left, right) => right.day.localeCompare(left.day));
  }

  async listFor(userId: string): Promise<AiUsageDailyRow[]> {
    return [...this.rows.values()].filter((row) => row.userId === userId);
  }

  async detachFrom(userId: string): Promise<number> {
    let detached = 0;
    for (const [key, row] of this.rows) {
      if (row.userId !== userId) continue;
      this.rows.delete(key);
      detached += 1;
    }
    return detached;
  }
}

/** `AnalyticsEventsService`, keeping what it was handed. */
export class FakeAnalytics {
  readonly events: { type: string; properties: Record<string, string> }[] = [];

  async record(event: {
    type: string;
    properties?: Record<string, string> | undefined;
  }): Promise<void> {
    this.events.push({ type: event.type, properties: event.properties ?? {} });
  }

  ofType(type: string): { type: string; properties: Record<string, string> }[] {
    return this.events.filter((event) => event.type === type);
  }
}

/** `UsageService`, when a test wants the records rather than the two sinks. */
export class FakeUsageService {
  readonly calls: CallRecord[] = [];
  readonly refusals: RefusalRecord[] = [];
  private used = 0;

  /** Pretend this many calls have already been made today. */
  setCallsToday(count: number): void {
    this.used = count;
  }

  async recordCall(record: CallRecord): Promise<void> {
    this.calls.push(record);
  }

  async recordRefusal(record: RefusalRecord): Promise<void> {
    this.refusals.push(record);
  }

  async callsToday(): Promise<number> {
    return this.used;
  }
}

/* ------------------------------------------------------------ entitlements */

/** `EntitlementResolver`, answering one fixed decision and recording the asks. */
export class FakeEntitlements {
  readonly asked: { featureKey: FeatureKey; consume: boolean }[] = [];

  constructor(private decision: Decision = { allowed: true } as Decision) {}

  deny(reason: string): void {
    this.decision = { allowed: false, reason } as Decision;
  }

  allow(): void {
    this.decision = { allowed: true } as Decision;
  }

  async can(
    _context: unknown,
    featureKey: FeatureKey,
    options: { consume?: boolean } = {},
  ): Promise<Decision> {
    this.asked.push({ featureKey, consume: options.consume === true });
    return this.decision;
  }
}

/* --------------------------------------------------------------- providers */

export interface FakeProviderOptions {
  readonly name?: AiProviderName;
  readonly capabilities?: readonly AiCapability[];
  readonly configured?: boolean;
  /** What the model answers. Ignored when {@link failWith} is set. */
  readonly answer?: string;
  readonly inputTokens?: number;
  readonly outputTokens?: number;
  readonly failWith?: Error;
}

/**
 * A model that never touches a network.
 *
 * It records every request, which is how the kill-switch and quota tests assert
 * the thing that actually matters: that {@link FakeAiProvider.callCount} is
 * still zero.
 */
export class FakeAiProvider implements AiProviderAdapter {
  readonly name: AiProviderName;
  readonly chatRequests: AiChatRequest[] = [];
  readonly embedRequests: AiEmbedRequest[] = [];
  readonly transcribeRequests: AiTranscribeRequest[] = [];

  private readonly capabilities: ReadonlySet<AiCapability>;
  private readonly options: FakeProviderOptions;

  constructor(options: FakeProviderOptions = {}) {
    this.options = options;
    this.name = options.name ?? 'openai';
    this.capabilities = new Set(options.capabilities ?? ['chat', 'embed']);
  }

  /** Every request of every kind. Zero is what three acceptance criteria assert. */
  get callCount(): number {
    return this.chatRequests.length + this.embedRequests.length + this.transcribeRequests.length;
  }

  /** The last prompt the model was actually sent — what the PII test reads. */
  get lastPrompt(): string {
    const last = this.chatRequests.at(-1);
    const content = last?.messages.at(-1)?.content;
    return typeof content === 'string' ? content : '';
  }

  supports(capability: AiCapability): boolean {
    return this.capabilities.has(capability);
  }

  isConfigured(): boolean {
    return this.options.configured !== false;
  }

  async chat(request: AiChatRequest): Promise<AiChatResponse> {
    this.chatRequests.push(request);
    if (this.options.failWith !== undefined) throw this.options.failWith;

    return {
      text: this.options.answer ?? 'A summary.',
      model: request.model,
      usage: {
        inputTokens: this.options.inputTokens ?? 1_000,
        outputTokens: this.options.outputTokens ?? 500,
      },
    };
  }

  async embed(request: AiEmbedRequest): Promise<AiEmbedResponse> {
    this.embedRequests.push(request);
    if (this.options.failWith !== undefined) throw this.options.failWith;

    return {
      vectors: request.input.map((_text, index) => [index, 0.5]),
      model: request.model,
      usage: { inputTokens: this.options.inputTokens ?? 100, outputTokens: 0 },
    };
  }

  async transcribe(request: AiTranscribeRequest): Promise<AiTranscribeResponse> {
    this.transcribeRequests.push(request);
    if (this.options.failWith !== undefined) throw this.options.failWith;

    return {
      text: this.options.answer ?? 'coffee near me',
      model: request.model,
      usage: { inputTokens: this.options.inputTokens ?? 100, outputTokens: 0 },
    };
  }
}

/** `ProviderRegistry`, resolving straight to one adapter. */
export class FakeProviderRegistry {
  constructor(
    private readonly adapter: AiProviderAdapter,
    private readonly model = 'test-model-1',
  ) {}

  async resolve(
    _capability: AiCapability,
    modelOverride?: string | null,
  ): Promise<{ adapter: AiProviderAdapter; provider: AiProviderName; model: string }> {
    return {
      adapter: this.adapter,
      provider: this.adapter.name,
      model: modelOverride != null && modelOverride.length > 0 ? modelOverride : this.model,
    };
  }

  /** P91c: the chain is the primary alone — no failover configured. */
  async resolveChain(
    capability: AiCapability,
    modelOverride?: string | null,
  ): Promise<{ adapter: AiProviderAdapter; provider: AiProviderName; model: string }[]> {
    return [await this.resolve(capability, modelOverride)];
  }

  async statuses(): Promise<
    {
      capability: AiCapability;
      provider: AiProviderName | null;
      model: string | null;
      available: boolean;
      reason: string | null;
    }[]
  > {
    return [
      {
        capability: 'chat',
        provider: this.adapter.name,
        model: this.model,
        available: true,
        reason: null,
      },
    ];
  }
}

/* ----------------------------------------------------------------- pricing */

/**
 * A price sheet in the shape `ai.model_pricing` takes.
 *
 * **Micro-units of currency per million tokens**, the unit vendors publish in:
 * the defaults are `$3.00 / 1M` input and `$15.00 / 1M` output, so the
 * cost-accounting test asserts against arithmetic somebody could check against
 * a published price list.
 */
export function pricing(
  model = 'test-model-1',
  input = 3_000_000,
  output = 15_000_000,
  currency: CurrencyCode = 'USD',
): AiModelPricing {
  return { [model]: { inputPerMillion: input, outputPerMillion: output, currency } };
}

/* ------------------------------------------------------------------ audit */

/** `AuditService`, keeping the records. */
export class FakeAudit {
  readonly records: { action: string; entityId: string; actorId: string | null }[] = [];

  async record(record: {
    action: string;
    entityId: string;
    actorId: string | null;
  }): Promise<void> {
    this.records.push({
      action: record.action,
      entityId: record.entityId,
      actorId: record.actorId,
    });
  }
}

/**
 * A `DataSource` whose `transaction` just runs the callback.
 *
 * The rollback semantics are the integration suite's to prove; a unit test that
 * faked them would be asserting against its own fake.
 */
export function fakeDataSource(manager: unknown = {}): never {
  return {
    transaction: async <T>(work: (manager: unknown) => Promise<T>): Promise<T> => work(manager),
    manager,
  } as never;
}
