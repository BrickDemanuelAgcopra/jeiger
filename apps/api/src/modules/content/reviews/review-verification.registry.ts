/**
 * Who has verifiably been somewhere — TASK-241g (`REV-4`; PRD §12 q1348,
 * ADR-180 §7).
 *
 * A review is labelled "Verified booking" when its writer has a finished,
 * accepted booking at the place reviewed (Airbnb's genuine stay, Booking.com's
 * booked-and-arrived). The fact belongs to the module that keeps bookings
 * (`restaurant`), which already depends on this one, so it registers here — the
 * `EventAttendanceRegistry` shape — rather than this module reading its tables.
 * A source that throws answers "not verified": a label withheld is the honest
 * failure, never a label invented.
 */

import { Injectable, Logger } from '@nestjs/common';
import type { ReviewCriteriaEligibility, ReviewEntityType } from '@jeiger/contracts';

export interface ReviewVerificationSource {
  readonly entityType: ReviewEntityType;
  /** The booking that verifies this writer at this entity, or null. */
  verifiedBookingFor(userId: string, entityId: string, now: Date): Promise<string | null>;
  /**
   * TASK-243h: the sport's criteria this writer may rate here — all of them
   * after a finished booking, the service ones after a cancelled one — or null.
   * Optional: a source without it offers none.
   */
  criteriaFor?(
    userId: string,
    entityId: string,
    now: Date,
  ): Promise<ReviewCriteriaEligibility | null>;
}

@Injectable()
export class ReviewVerificationRegistry {
  private readonly logger = new Logger(ReviewVerificationRegistry.name);
  private readonly sources = new Map<ReviewEntityType, ReviewVerificationSource>();

  /** Warn and replace on a duplicate: a root may build a module twice (q717). */
  register(source: ReviewVerificationSource): void {
    if (this.sources.has(source.entityType)) {
      this.logger.warn(`review verification for ${source.entityType} registered twice`);
    }
    this.sources.set(source.entityType, source);
  }

  async verifiedBookingFor(
    entityType: ReviewEntityType,
    userId: string,
    entityId: string,
    now: Date,
  ): Promise<string | null> {
    const source = this.sources.get(entityType);
    if (source === undefined) return null;
    try {
      return await source.verifiedBookingFor(userId, entityId, now);
    } catch (error) {
      this.logger.error(
        `review verification for ${entityType} ${entityId} could not answer: ` +
          (error instanceof Error ? error.message : String(error)),
      );
      return null;
    }
  }

  /** TASK-243h: null when no source can say, or it throws — criteria withheld, never invented. */
  async criteriaFor(
    entityType: ReviewEntityType,
    userId: string,
    entityId: string,
    now: Date,
  ): Promise<ReviewCriteriaEligibility | null> {
    const source = this.sources.get(entityType);
    if (source?.criteriaFor === undefined) return null;
    try {
      return await source.criteriaFor(userId, entityId, now);
    } catch (error) {
      this.logger.error(
        `review criteria for ${entityType} ${entityId} could not answer: ` +
          (error instanceof Error ? error.message : String(error)),
      );
      return null;
    }
  }
}
