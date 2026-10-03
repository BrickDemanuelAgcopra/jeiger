/**
 * What calls erase and export for one person (`AUTH-6`, `SOC-3`; TASK-104a).
 *
 * **Forgotten, not deleted.** A call is also the other person's history and,
 * when reported, a Trust & Safety case's subject — so the row stays with this
 * person's side set to `null`, after a live call is ended. Their own quality
 * measurements are deleted outright: nobody else needs them.
 *
 * There is nothing else: a call keeps no content, and a person's reports are
 * trust's rows, erased by trust.
 *
 * Idempotent: a redelivered erasure finds nothing and succeeds.
 */

import { Injectable, type OnModuleInit } from '@nestjs/common';

import { DataRightsRegistry } from '../../../infra/data-rights/data-rights.registry.js';
import type { ErasureOutcome } from '../../../infra/data-rights/data-rights.types.js';
import { CallStore } from './call.store.js';
import { toCall } from './call.service.js';

@Injectable()
export class CallDataRightsContributor implements OnModuleInit {
  constructor(
    private readonly registry: DataRightsRegistry,
    private readonly store: CallStore,
  ) {}

  onModuleInit(): void {
    this.registry.register({
      name: 'calls',
      erase: async (userId) => this.erase(userId),
      exportFor: async (userId) => this.exportFor(userId),
    });
  }

  private async erase(userId: string): Promise<ErasureOutcome> {
    const outcome = await this.store.erase(userId);
    return {
      removed: { call_quality_reports: outcome.quality },
      retained: { calls_anonymised: outcome.calls },
    };
  }

  /** Their calls (both directions) and their own measurements. */
  private async exportFor(userId: string): Promise<Record<string, unknown>> {
    const [calls, quality] = await Promise.all([
      this.store.callsOf(userId),
      this.store.qualityReportsOf(userId),
    ]);
    return {
      calls: calls.map((row) => toCall(row)),
      quality: quality.map((row) => ({
        callId: row.callId,
        rttMs: row.rttMs,
        jitterMs: row.jitterMs,
        packetLossPct: row.packetLossPct === null ? null : Number(row.packetLossPct),
        bitrateKbps: row.bitrateKbps,
        setupMs: row.setupMs,
        relayed: row.relayed,
        reportedAt: row.reportedAt.toISOString(),
      })),
    };
  }
}
