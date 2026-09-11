/**
 * What `modules/ai` erases and exports for one person (`AUTH-6`, `AI-1`).
 *
 * One table carries an account id — `ai_usage_daily` — and it is **detached
 * rather than deleted**.
 *
 * The row is two facts stuck together: *this person made eleven calls* and
 * *the platform spent 4,200 micro-dollars on model X on the 3rd*. The first is
 * personal data and the person is entitled to have it removed. The second is
 * the platform's own accounting — what it owes a vendor, what a feature costs
 * to run — and deleting it would mean the answer to "what did we spend last
 * quarter" changes every time somebody closes an account. The same position
 * `transactions` and `invoices` take (ADR-033 §5) and for the same reason.
 *
 * So erasure nulls the account and **merges** the counters onto that day's
 * unattributed row. Merging rather than nulling is not a nicety: the expression
 * unique index collapses a null account onto a sentinel, so a plain
 * `SET user_id = NULL` would collide with any existing unattributed row for the
 * same day, prompt and model. `UsageStore.detachFrom` does both halves in one
 * statement pair inside a transaction.
 *
 * **What is not here is as important.** The per-call events go to Cassandra
 * `analytics_events`, and this module deliberately writes them with no
 * `user_id` at all (P21's rule; P89 owns changing it) — so there is nothing in
 * that stream to erase, which is exactly why it was written that way. And the
 * prompt and response text was never stored anywhere, so no contributor can be
 * responsible for removing it.
 *
 * Idempotent: a redelivered erasure finds no attributed rows and reports zero.
 */

import { Injectable, type OnModuleInit } from '@nestjs/common';

import { DataRightsRegistry } from '../../infra/data-rights/data-rights.registry.js';
import type { ErasureOutcome } from '../../infra/data-rights/data-rights.types.js';
import { toUsageRow, UsageStore } from './usage/usage.store.js';

/** How many daily rows an export carries. An export is a document, not a database. */
const EXPORT_LIMIT = 2_000;

@Injectable()
export class AiDataRightsContributor implements OnModuleInit {
  constructor(
    private readonly registry: DataRightsRegistry,
    private readonly usage: UsageStore,
  ) {}

  onModuleInit(): void {
    this.registry.register({
      name: 'ai',
      erase: async (userId) => this.erase(userId),
      exportFor: async (userId) => this.exportFor(userId),
    });
  }

  private async erase(userId: string): Promise<ErasureOutcome> {
    const detached = await this.usage.detachFrom(userId);

    return {
      // Nothing is removed outright: the counters survive, attached to nobody.
      removed: {},
      retained: { ai_usage_daily_detached: detached },
    };
  }

  /**
   * What this person is entitled to a copy of: what they used, and what it cost.
   *
   * The cost is included rather than withheld. It is a fact about calls they
   * made, and a usage export that showed call counts but hid the bill would be
   * answering a narrower question than the one that was asked.
   */
  private async exportFor(userId: string): Promise<Record<string, unknown>> {
    const rows = await this.usage.listFor(userId);

    return {
      aiUsageDaily: rows.slice(0, EXPORT_LIMIT).map((row) => {
        const { userId: _omitted, ...rest } = toUsageRow(row);
        return rest;
      }),
    };
  }
}
