/**
 * What runs the lane waitlist's pass — TASK-243n (`RST-6`; PRD §12 q1460).
 *
 * `venue.booking.updated`:
 * - a booking that stopped holding lanes (`cancelled`, `declined`, `expired`)
 *   enqueues a pass of its venue now — one per booking and status;
 * - a hold (`held`) enqueues one delayed to its deadline, so a hold that simply
 *   lapses frees its lanes for the line without anybody reading the venue.
 *
 * The pass reads the venue as it is when it runs, so a late or repeated job
 * offers nothing it should not, and the restaurant sweep passes every venue
 * with a line — a lost envelope costs minutes. Nothing is rethrown (a booking
 * update is not money arriving); failures are logged.
 */

import { Injectable, Logger } from '@nestjs/common';
import type { DomainEventEnvelope } from '@jeiger/contracts';

import { OnDomainEvent } from '../../infra/event-bus/on-domain-event.decorator.js';
import { QueueService } from '../../infra/queue/queue.service.js';
import { FlagsService } from '../flags/flags.service.js';
import {
  RESTAURANT_QUEUE,
  VENUE_WAITLIST_PASS_JOB,
  venueWaitlistFreedKey,
  venueWaitlistLapseKey,
  type VenueWaitlistPassJob,
} from './restaurant.jobs.js';
import { VenueBookingStore } from './venue-booking.store.js';

/** The statuses in which a booking no longer holds any lane. */
const FREED = new Set(['cancelled', 'declined', 'expired']);
/** A hold's deadline job runs a moment after it, so the hold reads as lapsed. */
const AFTER_DEADLINE_MS = 1_000;

@Injectable()
export class VenueWaitlistListener {
  private readonly logger = new Logger(VenueWaitlistListener.name);

  constructor(
    private readonly queues: QueueService,
    private readonly store: VenueBookingStore,
    private readonly flags: FlagsService,
  ) {}

  @OnDomainEvent('venue.booking.updated')
  async onBooking(envelope: DomainEventEnvelope): Promise<void> {
    const payload = (envelope.payload ?? {}) as {
      bookingId?: unknown;
      businessId?: unknown;
      status?: unknown;
    };
    const { bookingId, businessId, status } = payload;
    if (typeof bookingId !== 'string' || typeof businessId !== 'string') return;
    if (typeof status !== 'string') return;
    try {
      if (!(await this.flags.isOn('venue_waitlist'))) return;
      const job: VenueWaitlistPassJob = { businessId };
      if (FREED.has(status)) {
        await this.queues.add(RESTAURANT_QUEUE, VENUE_WAITLIST_PASS_JOB, job, {
          idempotencyKey: venueWaitlistFreedKey(bookingId, status),
        });
        return;
      }
      if (status !== 'held') return;
      const booking = await this.store.findById(bookingId);
      const deadline = booking?.status === 'held' ? booking.holdExpiresAt : null;
      if (deadline == null) return;
      await this.queues.add(RESTAURANT_QUEUE, VENUE_WAITLIST_PASS_JOB, job, {
        delay: Math.max(0, deadline.getTime() - Date.now()) + AFTER_DEADLINE_MS,
        idempotencyKey: venueWaitlistLapseKey(bookingId, deadline.toISOString()),
      });
    } catch (error) {
      // The sweep passes every venue with a line; this only makes it sooner.
      this.logger.error(
        `waitlist pass for booking ${bookingId} (${status}) not queued: ` +
          (error instanceof Error ? error.message : String(error)),
      );
    }
  }
}
