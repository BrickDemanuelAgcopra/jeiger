/**
 * The integration provider registry (P91c · `INT-1`; feature map §36 row 1;
 * ADR-120) — what the email, geocoder, AI and CAPTCHA registries ask before
 * they call a vendor.
 *
 * `@Global()` (through `IntegrationRegistryModule`, which `ConfigModule`
 * imports) because those four registries live in four modules and run in three
 * deployables; each injects this and imports nothing. It answers four
 * questions and never reads another module's table:
 *
 * 1. **In what order are this kind's providers tried?** `order(kind,
 *    primaries)` — the subsystem's own choice first, then whatever failover an
 *    administrator wrote down (`integrationFailoverOrder`, pure, in contracts).
 * 2. **May this provider be called right now?** `acquire(key)` — the row's
 *    per-minute ceiling, counted in Redis. It **fails open**: the ceiling
 *    protects a vendor's quota, and a counting outage that stopped every email
 *    would be a worse failure than one minute over a quota. A refused provider
 *    is skipped as though it had failed, so failover takes the call.
 * 3. **What does this provider's row say?** `settingsOf`, `isEnabled`.
 * 4. **Record a failure.** `recordError(key, operation, error)` — a code,
 *    never the vendor's message (which can carry a recipient's address or a
 *    fragment of a prompt), best-effort: a log that could fail the call it
 *    logs would turn one outage into two.
 *
 * Rows are cached per process for {@link CACHE_MS}; an administrator's edit is
 * seen by the pod that made it at once and by the others within that window.
 * A failed read serves the last good snapshot, or — with none — the seeded
 * state (every provider enabled, no failover), which is how every subsystem
 * behaved before this registry existed.
 */

import { Injectable, Logger } from '@nestjs/common';
import {
  integrationFailoverOrder,
  integrationProviderDefinition,
  type IntegrationKind,
  type IntegrationProviderKey,
  type IntegrationProviderSettings,
} from '@jeiger/contracts';

import { InjectRedis } from '../../../infra/redis/redis.decorators.js';
import { ConfigStore } from '../config-store.service.js';
import { IntegrationStore, type IntegrationProviderRow } from './integration.store.js';

/** How long a process trusts its copy of the rows. */
export const CACHE_MS = 15_000;
const WINDOW_MS = 60_000;

/** The Redis surface the per-minute ceiling needs. */
export interface IntegrationRedis {
  incr(key: string): Promise<number>;
  expire(key: string, seconds: number): Promise<number>;
}

export const integrationRateKey = (key: string, minute: number): string =>
  `integrations:rate:${key}:${String(minute)}`;

/**
 * A short machine code for a failure: `http_<status>` when the error carries
 * one, `timeout` for an abort, otherwise the error's class name in snake case.
 * Never the message.
 */
export function integrationErrorCode(error: unknown): string {
  if (typeof error === 'object' && error !== null) {
    const status = (error as { status?: unknown }).status;
    if (typeof status === 'number' && Number.isInteger(status)) return `http_${String(status)}`;
    const name = (error as { name?: unknown }).name;
    if (name === 'AbortError' || name === 'TimeoutError') return 'timeout';
    if (typeof name === 'string' && name.length > 0) {
      const snake = name
        .replaceAll(/([a-z0-9])([A-Z])/gu, '$1_$2')
        .replaceAll(/[^A-Za-z0-9]+/gu, '_')
        .toLowerCase()
        .replaceAll(/^_+|_+$/gu, '')
        .slice(0, 64);
      if (/^[a-z0-9_]{1,64}$/u.test(snake)) return snake;
    }
  }
  return 'unknown';
}

/**
 * What a subsystem's registry asks — the surface a unit test fakes. Injected
 * as `@Inject(IntegrationRegistry)`.
 */
export interface IntegrationGate {
  order(
    kind: IntegrationKind,
    primaries: readonly IntegrationProviderKey[],
  ): Promise<IntegrationProviderKey[]>;
  isEnabled(key: IntegrationProviderKey): Promise<boolean>;
  settingsOf(key: IntegrationProviderKey): Promise<IntegrationProviderSettings>;
  acquire(key: IntegrationProviderKey, now?: Date): Promise<boolean>;
  recordError(
    key: IntegrationProviderKey,
    operation: string,
    error: unknown,
    now?: Date,
  ): Promise<void>;
}

@Injectable()
export class IntegrationRegistry implements IntegrationGate {
  private readonly logger = new Logger(IntegrationRegistry.name);
  private snapshot: {
    readonly at: number;
    readonly rows: ReadonlyMap<string, IntegrationProviderRow>;
  } | null = null;

  constructor(
    private readonly store: IntegrationStore,
    private readonly config: ConfigStore,
    @InjectRedis('cache') private readonly redis: IntegrationRedis,
  ) {}

  /** The keys to try, in order. See `integrationFailoverOrder`. */
  async order(
    kind: IntegrationKind,
    primaries: readonly IntegrationProviderKey[],
  ): Promise<IntegrationProviderKey[]> {
    const rows = await this.rows();
    return integrationFailoverOrder(
      kind,
      primaries,
      [...rows.values()].map((row) => ({
        key: row.providerKey,
        enabled: row.enabled,
        priority: row.priority,
      })),
    ) as IntegrationProviderKey[];
  }

  async isEnabled(key: IntegrationProviderKey): Promise<boolean> {
    return (await this.rows()).get(key)?.enabled ?? true;
  }

  async settingsOf(key: IntegrationProviderKey): Promise<IntegrationProviderSettings> {
    return (await this.rows()).get(key)?.settings ?? {};
  }

  /**
   * Take one call from the provider's per-minute ceiling. `true` when it may
   * be called (no ceiling, under it, or Redis unreachable).
   */
  async acquire(key: IntegrationProviderKey, now = new Date()): Promise<boolean> {
    const limit = (await this.rows()).get(key)?.rateLimitPerMinute ?? null;
    if (limit === null) return true;
    const minute = Math.floor(now.getTime() / WINDOW_MS);
    const redisKey = integrationRateKey(key, minute);
    try {
      const count = await this.redis.incr(redisKey);
      if (count === 1) await this.redis.expire(redisKey, 2 * (WINDOW_MS / 1_000));
      return count <= limit;
    } catch (error) {
      this.logger.warn(
        `could not count a call to ${key}; allowing it: ` +
          (error instanceof Error ? error.message : 'unknown error'),
      );
      return true;
    }
  }

  /** Log one failure. Never throws. */
  async recordError(
    key: IntegrationProviderKey,
    operation: string,
    error: unknown,
    now = new Date(),
  ): Promise<void> {
    const code = typeof error === 'string' ? error : integrationErrorCode(error);
    try {
      const retention = await this.config.get('integrations.error_log_retention_days');
      await this.store.insertError(key, operation, code, now, retention);
    } catch (failure) {
      this.logger.warn(
        `could not log ${key} ${operation} ${code}: ` +
          (failure instanceof Error ? failure.message : 'unknown error'),
      );
    }
  }

  /** Forget the cached rows (after an edit in this process). */
  invalidate(): void {
    this.snapshot = null;
  }

  private async rows(): Promise<ReadonlyMap<string, IntegrationProviderRow>> {
    const now = Date.now();
    if (this.snapshot !== null && now - this.snapshot.at < CACHE_MS) return this.snapshot.rows;
    try {
      const rows = await this.store.rows();
      const map = new Map(
        rows
          .filter((row) => integrationProviderDefinition(row.providerKey) !== undefined)
          .map((row) => [row.providerKey, row] as const),
      );
      this.snapshot = { at: now, rows: map };
      return map;
    } catch (error) {
      this.logger.warn(
        'could not read integration_providers; using the last known rows: ' +
          (error instanceof Error ? error.message : 'unknown error'),
      );
      return this.snapshot?.rows ?? new Map();
    }
  }
}
