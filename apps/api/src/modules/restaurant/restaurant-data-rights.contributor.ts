/**
 * What `modules/restaurant` erases and exports for one person (`AUTH-6`).
 *
 * `venue_bookings` is about an event and a venue, not about a person: the
 * organizer is the event's (`modules/event` answers for them), and the
 * participants are only a count. The one personal datum is **who on the
 * venue's team decided** — `decided_by`. Erasure forgets it and keeps the
 * decision, because the booking is also the venue's and the organizer's record
 * of what was agreed; those rows are reported under `retained`. The venue's
 * note stays for the same reason: it is correspondence to the organizer, and
 * the thread it also appears in is `modules/social`'s to answer for.
 *
 * `venue_theme_notices` hold no person at all.
 *
 * ## Why this module has to be in `api-worker.module.ts`
 *
 * CLAUDE.md: "a module absent from `api-worker.module.ts` is a module whose rows
 * survive an erasure, silently".
 */

import { Injectable, type OnModuleInit } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';

import { DataRightsRegistry } from '../../infra/data-rights/data-rights.registry.js';
import type { ErasureOutcome } from '../../infra/data-rights/data-rights.types.js';
import { VenueBookingStore } from './venue-booking.store.js';

/** One decision the person took on a venue's behalf. */
export interface VenueDecisionExport {
  readonly bookingId: string;
  readonly eventId: string;
  readonly businessId: string;
  readonly status: string;
  readonly decidedAt: string | null;
}

export interface RestaurantExportSection {
  readonly venueBookingDecisions: VenueDecisionExport[];
}

@Injectable()
export class RestaurantDataRightsContributor implements OnModuleInit {
  constructor(
    private readonly registry: DataRightsRegistry,
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly store: VenueBookingStore,
  ) {}

  onModuleInit(): void {
    this.registry.register({
      name: 'restaurant',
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

  async exportFor(userId: string): Promise<RestaurantExportSection> {
    const rows = await this.store.decidedBy(userId);
    return {
      venueBookingDecisions: rows.map((row) => ({
        bookingId: row.id,
        eventId: row.eventId,
        businessId: row.businessId,
        status: row.status,
        decidedAt: row.decidedAt?.toISOString() ?? null,
      })),
    };
  }
}
