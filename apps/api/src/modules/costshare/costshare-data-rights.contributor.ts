/**
 * What `modules/costshare` erases and exports for one person (`AUTH-6`;
 * P47 · `CS-6`, ADR-055).
 *
 * Until P47 this module held no personal data: the transition log records
 * `actor_kind`, never an account id, and invitation contacts are the event
 * module's. P47's organizer decisions write `proposal_rounds.decided_by` — who
 * approved or rejected a counter-proposal — and that is the one datum here.
 *
 * Erasure **forgets the decider and keeps the decision**: a round is also the
 * participant's record of what they proposed and what became of it, and the
 * event's terms were changed by it. Those rows are reported under `retained`,
 * the `RestaurantDataRightsContributor` arrangement for `venue_bookings`.
 *
 * `CostShareModule` is in `api-worker.module.ts` (for its processor), which is
 * what makes this registration reach the erasure sweep.
 */

import { Injectable, type OnModuleInit } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';

import { DataRightsRegistry } from '../../infra/data-rights/data-rights.registry.js';
import type { ErasureOutcome } from '../../infra/data-rights/data-rights.types.js';
import { CostShareStore } from './cost-share.store.js';

/** One counter-proposal the person decided as an organizer. */
export interface ProposalDecisionExport {
  readonly roundId: string;
  readonly eventId: string;
  readonly roundNo: number;
  readonly status: string;
  readonly decidedAt: string | null;
}

export interface CostShareExportSection {
  readonly proposalDecisions: ProposalDecisionExport[];
}

@Injectable()
export class CostShareDataRightsContributor implements OnModuleInit {
  constructor(
    private readonly registry: DataRightsRegistry,
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly store: CostShareStore,
  ) {}

  onModuleInit(): void {
    this.registry.register({
      name: 'costshare',
      erase: async (userId) => this.erase(userId),
      exportFor: async (userId) => this.exportFor(userId),
    });
  }

  async erase(userId: string): Promise<ErasureOutcome> {
    const forgotten = await this.dataSource.transaction(async (manager) =>
      this.store.forgetDecider(userId, manager),
    );
    return { removed: {}, retained: { postgres: forgotten } };
  }

  async exportFor(userId: string): Promise<CostShareExportSection> {
    const rows = await this.store.roundsDecidedBy(userId);
    return {
      proposalDecisions: rows.map((row) => ({
        roundId: row.id,
        eventId: row.eventId,
        roundNo: row.roundNo,
        status: row.status,
        decidedAt: row.decidedAt?.toISOString() ?? null,
      })),
    };
  }
}
