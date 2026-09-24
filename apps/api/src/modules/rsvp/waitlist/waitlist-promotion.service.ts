/**
 * Auto-promotion and the claim window — `RSVP-2` (P86a; feature map §14 row 2;
 * ADR-103).
 *
 * > "auto, capacity trigger, queue position, premium priority, auto-promotion,
 * > claim window, organizer override"
 *
 * ## One pass, run wherever a place can free up
 *
 * A place frees when an attendee cancels, an organizer removes one or drops
 * somebody's guest count, capacity is raised, or an offer lapses. Rather than
 * five almost-identical promotions, there is **one** pass that both
 * `RsvpService` and `EventWaitlistService` call inside the transaction they
 * already hold the event's advisory lock in — because "how many places are
 * free" is a sum across two tables, and a row lock on one RSVP cannot protect a
 * total (ADR-052's rule).
 *
 * ## An offer holds the place it is for
 *
 * `RsvpStore.headcount` counts a live offer's party alongside every Yes, which
 * is what stops a passer-by taking the seat the queue has just given away. The
 * offer **expires by being read** — `claim_expires_at` against `now`, not by a
 * sweep having run — so {@link WaitlistPromotion.run} settles lapsed offers
 * first and the delayed job is bookkeeping rather than the guarantee (the P81a
 * rule).
 *
 * ## Nothing that needs a connection runs here
 *
 * The pass is inside a transaction holding a lock, so it writes rows and
 * **returns** what happened. Scheduling the claim job and telling the two sets
 * of people are the caller's, after commit (the P60 rule).
 *
 * ## The flag is not asked here
 *
 * `event_waitlist` gates joining. Once somebody is in the queue, finishing what
 * was begun for them is not "new work": an operator switching the feature off
 * must stop new arrivals, not strand the people already waiting (P85d's rule,
 * and P81b's "taking on new work is gated and clearing what you already have is
 * not").
 */

import { Injectable } from '@nestjs/common';
import {
  claimWindowCloses,
  eventWaitlistLine,
  nextEventWaitlistOffers,
  type EventWaitlistEntry,
} from '@jeiger/contracts';
import type { EntityManager } from 'typeorm';

import { ConfigStore } from '../../config/config-store.service.js';
import type { EventRsvpFacts } from '../../event/rsvps/event-rsvps.port.js';
import type { RsvpSettingsRow, WaitlistEntryRow } from '../entities/rsvp.entity.js';
import { RsvpNotifier } from '../notifications/rsvp-notifier.service.js';
import { RsvpEvents, type WaitlistChange } from '../rsvp.events.js';
import { RsvpStore } from '../rsvp.store.js';
import { configContextOf, type RsvpActor } from '../rsvp.types.js';
import { WaitlistTimers } from './waitlist-timers.service.js';

export interface PromotionOutcome {
  /** Offers whose window closed in this pass. Their places went back to the queue. */
  readonly expired: readonly WaitlistEntryRow[];
  /** Entries offered a place in this pass. */
  readonly offered: readonly WaitlistEntryRow[];
  /** The window each new offer carries, for the message and the delayed job. */
  readonly claimWindowMinutes: number;
  /**
   * The instant the pass ran at.
   *
   * Carried so the delayed job's delay is measured from the same clock the
   * offer's deadline was written with — a test with a fake clock, and a request
   * that took a second between the two, would otherwise disagree.
   */
  readonly at: Date;
}

const NOTHING = { expired: [], offered: [], claimWindowMinutes: 0 };

@Injectable()
export class WaitlistPromotion {
  constructor(
    private readonly store: RsvpStore,
    private readonly config: ConfigStore,
    private readonly timers: WaitlistTimers,
    private readonly notifier: RsvpNotifier,
    private readonly rsvpEvents: RsvpEvents,
  ) {}

  /**
   * Everything a pass produced, told **after the transaction committed** — the
   * timers, the two sets of people and the domain events (the P60 rule).
   *
   * Here rather than in each caller because `RsvpService` runs the same pass
   * whenever a Yes turns into a cancellation, and two places that knew what a
   * pass means would eventually mean two different things.
   *
   * **One trigger per recipient**, each awaited on its own: the two sentences
   * differ (one carries a deadline, the other does not) and one failure must not
   * silence the other.
   */
  async publish(
    facts: EventRsvpFacts,
    outcome: PromotionOutcome,
    actorId: string | null,
  ): Promise<void> {
    for (const entry of outcome.expired) {
      // oxlint-disable-next-line no-await-in-loop
      await this.notifier.waitlistExpired(facts, entry);
      // oxlint-disable-next-line no-await-in-loop
      await this.announce(entry, 'expired', actorId);
    }
    for (const entry of outcome.offered) {
      // oxlint-disable-next-line no-await-in-loop
      await this.timers.scheduleClaimExpiry(entry, outcome.at);
      // oxlint-disable-next-line no-await-in-loop
      await this.notifier.waitlistPromoted(facts, entry, outcome.claimWindowMinutes);
      // oxlint-disable-next-line no-await-in-loop
      await this.announce(entry, 'offered', actorId);
    }
  }

  private async announce(
    entry: WaitlistEntryRow,
    change: WaitlistChange,
    actorId: string | null,
  ): Promise<void> {
    await this.rsvpEvents.waitlistUpdated({
      entryId: entry.id,
      eventId: entry.eventId,
      userId: entry.userId,
      status: entry.status,
      change,
      guests: entry.guests,
      actorId,
    });
  }

  /**
   * Settle lapsed offers, then offer whatever places are free to the head of
   * the queue.
   *
   * **Call it inside the transaction, after `lockEvent`**, and announce the
   * result after commit.
   */
  async run(
    facts: EventRsvpFacts,
    settings: RsvpSettingsRow,
    manager: EntityManager,
    now: Date,
    actor?: RsvpActor,
  ): Promise<PromotionOutcome> {
    const context = configContextOf(actor);
    const claimWindowMinutes = await this.config.get('rsvp.waitlist_claim_window_minutes', context);

    const expired = await this.settle(facts.eventId, manager, now);

    // A queue the organizer has closed still settles its lapsed offers — those
    // places belong to the event whatever happens next — but takes nobody new.
    if (!settings.waitlistEnabled) return { ...NOTHING, expired, claimWindowMinutes, at: now };

    const entries = await this.store.waitlistEntries(facts.eventId, manager);
    if (entries.length === 0) return { expired, offered: [], claimWindowMinutes, at: now };

    const capacity = settings.capacity ?? (await this.config.get('rsvp.max_capacity', context));
    const held = await this.store.headcount(facts.eventId, manager, undefined, now);
    const placesFree = capacity - held;
    if (placesFree <= 0) return { expired, offered: [], claimWindowMinutes, at: now };

    const bonusMinutes = await this.config.get('rsvp.waitlist_priority_bonus_minutes', context);
    const line = eventWaitlistLine(entries.map(toLineEntry), bonusMinutes);
    const chosen = nextEventWaitlistOffers(line, placesFree);

    const offered: WaitlistEntryRow[] = [];
    for (const entry of chosen) {
      // Sequential: a handful of rows, and a failure should stop at the first
      // rather than half-offer a set of places.
      // oxlint-disable-next-line no-await-in-loop
      const row = await this.store.updateWaitlistEntry(
        entry.id,
        {
          status: 'offered',
          offeredAt: now,
          claimExpiresAt: claimWindowCloses(now, claimWindowMinutes),
        },
        manager,
      );
      offered.push(row);
    }
    return { expired, offered, claimWindowMinutes, at: now };
  }

  /**
   * Offers whose window has closed become `expired` and give their places back.
   *
   * Idempotent under the lock: a second pass finds nothing, which is what makes
   * the delayed job, the sweep and an ordinary cancellation all safe to run the
   * same code.
   */
  private async settle(
    eventId: string,
    manager: EntityManager,
    now: Date,
  ): Promise<WaitlistEntryRow[]> {
    const lapsed = await this.store.lapsedOffers(eventId, now, manager);
    const settled: WaitlistEntryRow[] = [];
    for (const entry of lapsed) {
      // oxlint-disable-next-line no-await-in-loop
      const row = await this.store.updateWaitlistEntry(
        entry.id,
        { status: 'expired', resolvedAt: now },
        manager,
      );
      settled.push(row);
    }
    return settled;
  }
}

/** A row as the pure ordering rule sees it. */
export function toLineEntry(row: WaitlistEntryRow): EventWaitlistEntry {
  return {
    id: row.id,
    status: row.status,
    headcount: 1 + row.guests,
    joinedAt: row.joinedAt,
    positionOverride: row.positionOverride,
    priority: row.priority,
  };
}
