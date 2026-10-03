/**
 * `AUTH-6` for fundraising (P103b · `RSVP-5`).
 *
 * **Erasure withdraws, then detaches; it does not delete.** A donation is a
 * financial record (`DuesDataRightsContributor`'s rule), so the rows stay and
 * the person goes: a donation's donor and payee, a pledge's pledger, the
 * transition log's `actor_id` (the one UPDATE its trigger permits) and a
 * campaign's last editor. An **open pledge is withdrawn first** — a promise
 * nobody the platform can name made is not a promise, and leaving it open
 * would keep it in the pledged total.
 */

import { Injectable, type OnModuleInit } from '@nestjs/common';

import { DataRightsRegistry } from '../../../infra/data-rights/data-rights.registry.js';
import type { ErasureOutcome } from '../../../infra/data-rights/data-rights.types.js';
import { minorUnits } from '../tickets/ticket.store.js';
import { FundraisingStore } from './fundraising.store.js';

@Injectable()
export class FundraisingDataRightsContributor implements OnModuleInit {
  constructor(
    private readonly registry: DataRightsRegistry,
    private readonly store: FundraisingStore,
  ) {}

  onModuleInit(): void {
    this.registry.register({
      name: 'event_donations',
      erase: async (userId) => this.erase(userId),
      exportFor: async (userId) => this.exportFor(userId),
    });
  }

  private async erase(userId: string): Promise<ErasureOutcome> {
    for (const peek of await this.store.pledgesForUser(userId, 1_000)) {
      if (peek.status !== 'open') continue;
      // oxlint-disable-next-line no-await-in-loop -- one row lock at a time.
      await this.store.transaction(async (manager) => {
        const pledge = await this.store.findPledgeForUpdate(manager, peek.id);
        if (pledge?.status !== 'open') return;
        await this.store.transitionPledge(
          manager,
          pledge,
          'cancelled',
          'system',
          null,
          'account_erased',
        );
      });
    }
    const detached = await this.store.detach(userId);
    return {
      removed: {},
      retained: { event_donations: detached.donations, event_pledges: detached.pledges },
    };
  }

  /** What the person gave and promised. No card, no fee schedule, no transaction. */
  private async exportFor(userId: string): Promise<Record<string, unknown>> {
    const donations = await this.store.donationsForUser(userId, 1_000);
    const pledges = await this.store.pledgesForUser(userId, 1_000);
    return {
      donations: donations.map((row) => ({
        eventId: row.eventId,
        status: row.status,
        anonymous: row.anonymous,
        currency: row.currency,
        amountMinor: minorUnits(row.amountMinor),
        feeMinor: minorUnits(row.feeMinor),
        totalMinor: minorUnits(row.totalMinor),
        refundedMinor: minorUnits(row.refundedMinor),
        paidAt: row.paidAt?.toISOString() ?? null,
        createdAt: row.createdAt.toISOString(),
      })),
      pledges: pledges.map((row) => ({
        eventId: row.eventId,
        status: row.status,
        anonymous: row.anonymous,
        currency: row.currency,
        amountMinor: minorUnits(row.amountMinor),
        createdAt: row.createdAt.toISOString(),
      })),
    };
  }
}
