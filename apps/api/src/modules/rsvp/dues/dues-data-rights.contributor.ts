/**
 * `AUTH-6` for membership dues (P103a · `RSVP-5`).
 *
 * **Erasure ends, then detaches; it does not delete.** A dues charge is a
 * financial record (`TicketDataRightsContributor`'s rule), so the rows stay and
 * the person goes: `member_dues.user_id`, a charge's payer, payee and waiver,
 * and the transition log's `actor_id` — the one UPDATE that log's trigger
 * permits. A **running cycle is ended first**, because a detached row with a
 * renewal still scheduled would charge a card that belongs to nobody the
 * platform can name.
 *
 * Its own registration, beside `ticket_orders`, because each table family's
 * rule is its own and the sweep names both.
 */

import { Injectable, type OnModuleInit } from '@nestjs/common';
import { LIVE_MEMBER_DUES_STATUSES } from '@jeiger/contracts';

import { DataRightsRegistry } from '../../../infra/data-rights/data-rights.registry.js';
import type { ErasureOutcome } from '../../../infra/data-rights/data-rights.types.js';
import { minorUnits } from '../tickets/ticket.store.js';
import { DuesCycleService } from './dues-cycle.service.js';
import { DuesStore } from './dues.store.js';

/** One period, as the member who paid it receives it. No card, no fee schedule, no transaction. */
export interface DuesChargeExport {
  readonly groupId: string;
  readonly status: string;
  readonly periodStart: string;
  readonly periodEnd: string;
  readonly currency: string;
  readonly amountMinor: number;
  readonly feeMinor: number;
  readonly totalMinor: number;
  readonly refundedMinor: number;
  readonly paidAt: string | null;
}

@Injectable()
export class DuesDataRightsContributor implements OnModuleInit {
  constructor(
    private readonly registry: DataRightsRegistry,
    private readonly store: DuesStore,
    private readonly cycle: DuesCycleService,
  ) {}

  onModuleInit(): void {
    this.registry.register({
      name: 'member_dues',
      erase: async (userId) => this.erase(userId),
      exportFor: async (userId) => this.exportFor(userId),
    });
  }

  private async erase(userId: string): Promise<ErasureOutcome> {
    const now = new Date();
    for (const peek of await this.store.duesForUser(userId, 1_000)) {
      if (!LIVE_MEMBER_DUES_STATUSES.includes(peek.status)) continue;
      // oxlint-disable-next-line no-await-in-loop -- one row lock at a time.
      await this.store.transaction(async (manager) => {
        const dues = await this.store.findDuesForUpdate(manager, peek.id);
        if (dues === null || !LIVE_MEMBER_DUES_STATUSES.includes(dues.status)) return;
        await this.cycle.end(manager, dues, 'system', null, 'account_erased', now);
      });
    }
    const detached = await this.store.detach(userId);
    return {
      removed: {},
      retained: { member_dues: detached.dues, member_dues_charges: detached.charges },
    };
  }

  private async exportFor(userId: string): Promise<Record<string, unknown>> {
    const dues = await this.store.duesForUser(userId, 1_000);
    const charges = await this.store.chargesForPayer(userId, 1_000);
    return {
      memberDues: dues.map((row) => ({
        groupId: row.groupId,
        status: row.status,
        interval: row.interval,
        currency: row.currency,
        currentPeriodEnd: row.currentPeriodEnd?.toISOString() ?? null,
        trialUsed: row.trialUsed,
        createdAt: row.createdAt.toISOString(),
      })),
      duesCharges: charges.map((row): DuesChargeExport => ({
        groupId: row.groupId,
        status: row.status,
        periodStart: row.periodStart.toISOString(),
        periodEnd: row.periodEnd.toISOString(),
        currency: row.currency,
        amountMinor: minorUnits(row.amountMinor),
        feeMinor: minorUnits(row.feeMinor),
        totalMinor: minorUnits(row.totalMinor),
        refundedMinor: minorUnits(row.refundedMinor),
        paidAt: row.paidAt?.toISOString() ?? null,
      })),
    };
  }
}
