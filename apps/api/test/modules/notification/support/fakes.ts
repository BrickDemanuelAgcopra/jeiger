/**
 * Fakes for the ports the notification engine depends on.
 *
 * The same reasoning as `flags/support/fakes.ts`: every port this module
 * declares is narrow on purpose, so a test that asserts "the primary provider
 * threw and the secondary delivered" or "a suppressed address is never handed to
 * an adapter" needs a handful of methods rather than a Redis, a PostgreSQL, a
 * Cassandra and an SMTP server.
 *
 * The three that matter most are `FakeEmailProvider` — which is the only way to
 * test failover at all, since nobody can make SendGrid fail on demand — the
 * counter fake behind the throttle, and `FakeLog`, which is what lets an
 * assertion be "this recipient was refused, and the reason recorded was
 * `suppressed`" rather than "nothing happened".
 */

import type {
  AudienceRule,
  DelayPolicy,
  FrequencyCap,
  NotificationChannel,
  ThrottleRule,
} from '@jeiger/contracts';
import type { Counter, Histogram, Meter } from '@opentelemetry/api';

import type { RedisCounter } from '../../../../src/infra/redis/redis.types.js';
import type { DeliveryLogEntry } from '../../../../src/modules/notification/notification-log.service.js';
import type { ResolvedTemplate } from '../../../../src/modules/notification/template-store.service.js';
import type {
  EmailProvider,
  OutboundEmail,
  ProviderSendResult,
} from '../../../../src/modules/notification/providers/provider.types.js';

/** An in-memory `INCR`/`EXPIRE`/`PTTL` with a call log. */
export class FakeCounter implements RedisCounter {
  readonly counts = new Map<string, number>();
  readonly ttls = new Map<string, number>();
  /** Set to make every command throw, standing in for a Redis outage. */
  failing = false;

  async incr(key: string): Promise<number> {
    if (this.failing) throw new Error('redis is down');
    const next = (this.counts.get(key) ?? 0) + 1;
    this.counts.set(key, next);
    return next;
  }

  async expire(key: string, seconds: number): Promise<number> {
    if (this.failing) throw new Error('redis is down');
    if (!this.counts.has(key)) return 0;
    this.ttls.set(key, seconds);
    return 1;
  }

  async pttl(key: string): Promise<number> {
    if (this.failing) throw new Error('redis is down');
    const ttl = this.ttls.get(key);
    return ttl === undefined ? -1 : ttl * 1_000;
  }
}

/** An email adapter whose availability and failure mode are set by the test. */
export class FakeEmailProvider implements EmailProvider {
  readonly sent: OutboundEmail[] = [];
  configured = true;
  /** Set to make `send` throw with this message. */
  failWith: string | undefined;

  constructor(readonly name: string) {}

  isConfigured(): boolean {
    return this.configured;
  }

  async send(message: OutboundEmail): Promise<ProviderSendResult> {
    if (this.failWith !== undefined) throw new Error(this.failWith);
    this.sent.push(message);
    return { messageId: `${this.name}-${this.sent.length}` };
  }
}

/** Records log lines instead of writing to Cassandra. */
export class FakeLog {
  readonly entries: DeliveryLogEntry[] = [];

  async record(entry: DeliveryLogEntry): Promise<void> {
    this.entries.push(entry);
  }

  outcomes(): string[] {
    return this.entries.map((entry) => entry.outcome);
  }

  /** The single entry, when a test expects exactly one. */
  only(): DeliveryLogEntry {
    if (this.entries.length !== 1) {
      throw new Error(`expected exactly one log entry, got ${this.entries.length}`);
    }
    return this.entries[0] as DeliveryLogEntry;
  }
}

/** Records enqueues instead of writing to BullMQ. */
export class FakeQueues {
  readonly added: {
    queue: string;
    jobName: string;
    data: unknown;
    options: { delay?: number; idempotencyKey?: string };
  }[] = [];
  readonly deadLettered: unknown[] = [];

  async add(
    queue: string,
    jobName: string,
    data: unknown,
    options: { delay?: number; idempotencyKey?: string } = {},
  ): Promise<{ id: string }> {
    this.added.push({ queue, jobName, data, options });
    return { id: options.idempotencyKey ?? String(this.added.length) };
  }

  async deadLetter(payload: unknown): Promise<void> {
    this.deadLettered.push(payload);
  }
}

/** A counter that remembers what it was told, for the metrics assertions. */
export class FakeMeter implements Pick<Meter, 'createCounter' | 'createHistogram'> {
  readonly added: { name: string; value: number; attributes: Record<string, unknown> }[] = [];
  readonly recorded: { name: string; value: number; attributes: Record<string, unknown> }[] = [];

  createCounter(name: string): Counter {
    return {
      add: (value: number, attributes?: Record<string, unknown>) => {
        this.added.push({ name, value, attributes: attributes ?? {} });
      },
    } as unknown as Counter;
  }

  createHistogram(name: string): Histogram {
    return {
      record: (value: number, attributes?: Record<string, unknown>) => {
        this.recorded.push({ name, value, attributes: attributes ?? {} });
      },
    } as unknown as Histogram;
  }

  /** Satisfies the rest of `Meter` without implementing observables nothing uses. */
  createUpDownCounter = this.createCounter.bind(this);
  createGauge = this.createHistogram.bind(this);
  createObservableCounter = (): never => {
    throw new Error('not used');
  };
  createObservableGauge = (): never => {
    throw new Error('not used');
  };
  createObservableUpDownCounter = (): never => {
    throw new Error('not used');
  };
  addBatchObservableCallback = (): void => undefined;
  removeBatchObservableCallback = (): void => undefined;
}

/** A resolved template with sensible defaults, so a test states only what it varies. */
export function resolvedTemplate(
  overrides: Partial<ResolvedTemplate> & { key?: string } = {},
): ResolvedTemplate {
  return {
    key: 'account.registration',
    channel: 'email' as NotificationChannel,
    locale: 'en',
    version: 1,
    subject: 'Hello {{displayName}}',
    body: 'Welcome, {{displayName}}.',
    deepLinkTpl: null,
    enabled: true,
    sender: null,
    delayPolicy: { kind: 'immediate' } satisfies DelayPolicy,
    audienceRule: {} satisfies AudienceRule,
    frequencyCap: null satisfies FrequencyCap,
    throttle: null satisfies ThrottleRule,
    ...overrides,
  };
}

/** A `TemplateStore` that answers from a map, for the processors' tests. */
export class FakeTemplateStore {
  readonly templates = new Map<string, ResolvedTemplate>();
  resolveCalls = 0;

  put(template: ResolvedTemplate): void {
    this.templates.set(`${template.key}:${template.channel}`, template);
  }

  async resolve(key: string, channel: NotificationChannel): Promise<ResolvedTemplate | undefined> {
    this.resolveCalls += 1;
    return this.templates.get(`${key}:${channel}`);
  }
}
