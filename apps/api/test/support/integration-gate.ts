/**
 * A fake of the provider registry's `IntegrationGate` (P91c · `INT-1`) for
 * unit tests of the four subsystems that ask it. By default it is the seeded
 * state — every provider enabled, no failover, no ceiling — so a suite that
 * predates the registry behaves exactly as before. A test that is *about* the
 * registry sets rows and reads `errors`.
 */

import {
  integrationFailoverOrder,
  type IntegrationKind,
  type IntegrationProviderKey,
  type IntegrationProviderSettings,
} from '@jeiger/contracts';

import {
  integrationErrorCode,
  type IntegrationGate,
} from '../../src/modules/config/integrations/integration-registry.service.js';

export interface FakeIntegrationRow {
  readonly enabled?: boolean;
  readonly priority?: number | null;
  readonly rateLimitPerMinute?: number | null;
  readonly settings?: IntegrationProviderSettings;
}

export class FakeIntegrationGate implements IntegrationGate {
  readonly errors: { key: string; operation: string; code: string }[] = [];
  private readonly calls = new Map<string, number>();

  constructor(readonly rows: Record<string, FakeIntegrationRow> = {}) {}

  order(
    kind: IntegrationKind,
    primaries: readonly IntegrationProviderKey[],
  ): Promise<IntegrationProviderKey[]> {
    return Promise.resolve(
      integrationFailoverOrder(
        kind,
        primaries,
        Object.entries(this.rows).map(([key, row]) => ({
          key,
          enabled: row.enabled ?? true,
          priority: row.priority ?? null,
        })),
      ) as IntegrationProviderKey[],
    );
  }

  isEnabled(key: IntegrationProviderKey): Promise<boolean> {
    return Promise.resolve(this.rows[key]?.enabled ?? true);
  }

  settingsOf(key: IntegrationProviderKey): Promise<IntegrationProviderSettings> {
    return Promise.resolve(this.rows[key]?.settings ?? {});
  }

  /** Counts every call; refuses past the row's ceiling (no minutes — a test is one minute). */
  acquire(key: IntegrationProviderKey): Promise<boolean> {
    const count = (this.calls.get(key) ?? 0) + 1;
    this.calls.set(key, count);
    const limit = this.rows[key]?.rateLimitPerMinute ?? null;
    return Promise.resolve(limit === null || count <= limit);
  }

  recordError(key: IntegrationProviderKey, operation: string, error: unknown): Promise<void> {
    this.errors.push({
      key,
      operation,
      code: typeof error === 'string' ? error : integrationErrorCode(error),
    });
    return Promise.resolve();
  }
}

/** The seeded state: nothing disabled, nothing failed over to, no ceiling. */
export function openIntegrationGate(): FakeIntegrationGate {
  return new FakeIntegrationGate();
}
