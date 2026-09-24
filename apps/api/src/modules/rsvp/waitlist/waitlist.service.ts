/**
 * Joining, leaving and working an event's queue — `RSVP-2` (P86a; feature map
 * §14 row 2; ADR-103).
 *
 * ## The checks a join runs, in the order a refusal is reported
 *
 * 1. **The event is one this person may see** (`EVENT_RSVPS.visibleTo`) — a 404
 *    otherwise, so an id cannot be used to find a private event.
 * 2. **The `event_waitlist` flag**, asked here because the flag gates no feature
 *    key and so the `@Requires` guard never runs it (the P82b rule). Asked at
 *    the join and **nowhere else**: an operator switching the feature off must
 *    stop new arrivals, not strand the people already waiting.
 * 3. **Its kind takes RSVPs**, RSVPs are open, the event has not started, and
 *    the RSVP window is open — queueing for something nobody may answer yet, or
 *    may no longer answer, is queueing for nothing.
 * 4. **The organizer has a queue at all** (`event_rsvp_settings.waitlist_enabled`).
 * 5. **Guests** within both the event's `max_guests` and
 *    `rsvp.max_guests_per_rsvp`, because a queue entry is a promise of a party.
 * 6. **Not already holding a place** — somebody with a Yes has the thing the
 *    queue is for. A **Maybe does not**: it is on the list and takes no place
 *    (q259), so holding one and queueing for a place is a coherent pair. A
 *    `not_going` or `removed` row is no bar either: cancelling and then queueing
 *    again is an ordinary thing to do.
 * 7. **Under the lock**: the event really is full, the queue is under
 *    `rsvp.waitlist_max_entries`, and this person has no live entry already.
 *
 * "Auto, capacity trigger" is check 7 (PRD §12 q642): the queue is a switch the
 * organizer sets once, and it *engages* by itself when the last place goes —
 * there is nothing for anybody to do at the moment an event fills.
 *
 * ## Every write takes the event's advisory lock
 *
 * The queue's cap, "one live entry per person" and "is the event actually full"
 * are all questions about several rows, so every write takes
 * `RsvpStore.lockEvent` and asks the pure `eventWaitlistLine` under it. The
 * partial unique index is the last word if anything slips past.
 *
 * ## The order is resolved from the account, not from the reader
 *
 * `waitlist.priority` is asked **once, at the join**, on the joiner's own
 * entitlement context, and again whenever they read their own entry — never in
 * a fan-out over the queue, because nothing that needs a connection may run
 * while a row lock is held (the P60 rule), and a thousand-entry queue is a
 * thousand lookups. The stored answer is what the ordering reads, so somebody
 * who buys the perk moves up the next time they look at the page (PRD §12
 * q638).
 */

import { Inject, Injectable } from '@nestjs/common';
import {
  canTransitionEventWaitlist,
  eventTypeTakesRsvps,
  eventWaitlistLine,
  eventWaitlistPositionOf,
  type EventWaitlistEntryView,
  type EventWaitlistJoin,
  type EventWaitlistLine,
  type EventWaitlistStatus,
  type OrganizerWaitlistEntry,
} from '@jeiger/contracts';
import { DataSource, type EntityManager } from 'typeorm';
import { InjectDataSource } from '@nestjs/typeorm';

import { AuditService } from '../../config/audit.service.js';
import { ConfigStore } from '../../config/config-store.service.js';
import { EntitlementResolver } from '../../entitlement/can/entitlement-resolver.service.js';
import {
  EVENT_RSVPS,
  type EventRsvpFacts,
  type EventRsvpsPort,
} from '../../event/rsvps/event-rsvps.port.js';
import { FlagsService } from '../../flags/flags.service.js';
import {
  PROFILE_NAMES,
  type ProfileNameLookup,
} from '../../profile/directory/profile-names.port.js';
import type { RsvpSettingsRow, WaitlistEntryRow } from '../entities/rsvp.entity.js';
import { RsvpNotifier } from '../notifications/rsvp-notifier.service.js';
import { RsvpRejectedError, rsvpNotFound } from '../rsvp-errors.js';
import { RsvpEvents, type WaitlistChange } from '../rsvp.events.js';
import { RsvpStore } from '../rsvp.store.js';
import { configContextOf, type RsvpActor } from '../rsvp.types.js';
import { WaitlistTimers } from './waitlist-timers.service.js';
import {
  WaitlistPromotion,
  toLineEntry,
  type PromotionOutcome,
} from './waitlist-promotion.service.js';

/** The audit actions an organizer's queue decisions write. */
export const WAITLIST_AUDIT_ACTIONS = {
  offer: 'rsvp.waitlist.offer',
  reorder: 'rsvp.waitlist.reorder',
  remove: 'rsvp.waitlist.remove',
} as const;

@Injectable()
export class EventWaitlistService {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly store: RsvpStore,
    @Inject(EVENT_RSVPS) private readonly events: EventRsvpsPort,
    @Inject(PROFILE_NAMES) private readonly names: ProfileNameLookup,
    private readonly config: ConfigStore,
    private readonly flags: FlagsService,
    private readonly resolver: EntitlementResolver,
    private readonly audit: AuditService,
    private readonly promotion: WaitlistPromotion,
    private readonly timers: WaitlistTimers,
    private readonly notifier: RsvpNotifier,
    private readonly rsvpEvents: RsvpEvents,
  ) {}

  /*
   * ---------------------------------------------------------------- the person
   */

  /** This account's own live entry, with its place in the queue. A 404 when there is none. */
  async mine(actor: RsvpActor, eventId: string): Promise<EventWaitlistEntryView> {
    const facts = await this.events.visibleTo(actor.userId, eventId);
    if (facts === undefined) throw rsvpNotFound();

    const entry = await this.store.waitlistEntryOf(eventId, actor.userId);
    if (entry === undefined) {
      throw new RsvpRejectedError('not_found', 'You are not on this event’s waitlist.');
    }

    // The one place a stored `priority` is refreshed: a read the person
    // triggers, outside any lock, so buying the perk moves them up.
    const fresh = await this.refreshPriority(entry, actor);
    return this.viewOf(fresh, await this.lineOf(eventId, actor));
  }

  /** Join the queue for a full event. */
  async join(
    actor: RsvpActor,
    eventId: string,
    write: EventWaitlistJoin,
    now: Date = new Date(),
  ): Promise<EventWaitlistEntryView> {
    const facts = await this.events.visibleTo(actor.userId, eventId);
    if (facts === undefined) throw rsvpNotFound();
    if (!(await this.flagOn(actor))) {
      throw new RsvpRejectedError('waitlist_unavailable', 'Waitlists are not available.');
    }

    const settings = await this.openSettings(facts, now);
    if (!settings.waitlistEnabled) {
      throw new RsvpRejectedError('waitlist_closed', 'This event has no waitlist.');
    }
    assertWindow(settings, now);
    await this.assertGuests(actor, settings, write.guests);

    // **A Yes bars the queue; a Maybe does not.** A Maybe is on the list and
    // takes no place (q259), so somebody holding one has not got the thing the
    // queue is for — "I might come, and if a place opens I definitely want one"
    // is a coherent pair, and refusing it would make a Maybe worse than a
    // cancellation.
    const existingRsvp = await this.store.find(eventId, actor.userId);
    if (existingRsvp?.status === 'going') {
      throw new RsvpRejectedError(
        'waitlist_already_rsvped',
        'You have already RSVPed to this event.',
        { status: existingRsvp.status },
      );
    }

    // Before the lock (the P60 rule): resolving an entitlement needs a
    // connection of its own.
    const priority = await this.hasPriority(actor);
    const capacity =
      settings.capacity ?? (await this.config.get('rsvp.max_capacity', configContextOf(actor)));
    const maxEntries = await this.config.get('rsvp.waitlist_max_entries', configContextOf(actor));

    const entry = await this.dataSource.transaction(async (manager) => {
      await this.store.lockEvent(eventId, manager);
      if ((await this.store.waitlistEntryOf(eventId, actor.userId, manager)) !== undefined) {
        throw new RsvpRejectedError(
          'waitlist_already_joined',
          'You are already on this event’s waitlist.',
        );
      }
      const held = await this.store.headcount(eventId, manager, undefined, now);
      if (held + 1 + write.guests <= capacity) {
        throw new RsvpRejectedError(
          'waitlist_not_full',
          'This event still has room — RSVP instead of joining the waitlist.',
          { placesLeft: capacity - held },
        );
      }
      const counts = await this.store.waitlistCounts(eventId, manager);
      if (counts.waiting + counts.offered >= maxEntries) {
        throw new RsvpRejectedError(
          'waitlist_full',
          'This event’s waitlist is full. Try again later.',
          { limit: maxEntries },
        );
      }
      return this.store.insertWaitlistEntry(
        {
          eventId,
          groupId: facts.groupId,
          userId: actor.userId,
          status: 'waiting',
          guests: write.guests,
          priority,
          joinedAt: now,
        },
        manager,
      );
    });

    await this.rsvpEvents.waitlistUpdated(changeOf(entry, 'joined', actor.userId));
    return this.viewOf(entry, await this.lineOf(eventId, actor));
  }

  /** Leave the queue. Allowed whatever the entry's state, including a live offer. */
  async leave(actor: RsvpActor, eventId: string, now: Date = new Date()): Promise<void> {
    const facts = await this.events.visibleTo(actor.userId, eventId);
    if (facts === undefined) throw rsvpNotFound();

    const outcome = await this.resolveEntry(facts, actor, {
      find: (manager) => this.store.waitlistEntryOf(eventId, actor.userId, manager),
      status: 'cancelled',
      now,
    });
    await this.announce(facts, outcome, actor.userId, 'cancelled');
  }

  /*
   * ------------------------------------------------------------ the organizer
   */

  /** The queue as the organizer sees it, in the order a freed place is offered. */
  async line(actor: RsvpActor, eventId: string): Promise<EventWaitlistLine> {
    // For the 404 only: a reader who does not run the event must not learn
    // that it exists, and nothing below needs the event's own facts.
    await this.loadManaged(actor.userId, eventId);
    const settings = await this.store.settingsFor(eventId);
    const context = configContextOf(actor);
    const [bonusMinutes, claimWindowMinutes] = await Promise.all([
      this.config.get('rsvp.waitlist_priority_bonus_minutes', context),
      this.config.get('rsvp.waitlist_claim_window_minutes', context),
    ]);

    const entries = await this.store.waitlistEntries(eventId);
    const ordered = eventWaitlistLine(entries.map(toLineEntry), bonusMinutes);
    const byId = new Map(entries.map((row) => [row.id, row]));
    const names = await this.names.displayNamesOf([...new Set(entries.map((row) => row.userId))]);

    const rows: OrganizerWaitlistEntry[] = [];
    for (const [index, entry] of ordered.entries()) {
      const row = byId.get(entry.id);
      if (row === undefined) continue;
      rows.push({
        ...toEntryView(row, index + 1),
        userId: row.userId,
        displayName: names.get(row.userId) ?? null,
        priority: row.priority,
        positionOverride: row.positionOverride,
      });
    }

    const counts = await this.store.waitlistCounts(eventId);
    return {
      eventId,
      open: (settings?.waitlistEnabled ?? false) && (await this.flagOn(actor)),
      entries: rows,
      waitingCount: counts.waiting,
      offeredCount: counts.offered,
      priorityBonusMinutes: bonusMinutes,
      claimWindowMinutes,
    };
  }

  /**
   * Offer this entry a place now — feature map §14's "organizer override".
   *
   * Unlike the automatic pass this does **not** check capacity: an organizer
   * who decides somebody is coming is the authority on that (PRD §12 q262's
   * "the override past capacity is P86's"). It is audited for exactly that
   * reason.
   */
  async offer(
    actor: RsvpActor,
    eventId: string,
    entryId: string,
    now: Date = new Date(),
  ): Promise<void> {
    const facts = await this.loadManaged(actor.userId, eventId);
    const claimWindowMinutes = await this.config.get(
      'rsvp.waitlist_claim_window_minutes',
      configContextOf(actor),
    );

    const entry = await this.dataSource.transaction(async (manager) => {
      await this.store.lockEvent(eventId, manager);
      const existing = await this.loadEntry(eventId, entryId, manager);
      if (existing.status === 'offered') return existing;
      // The transition table is the authority, not "is it not already
      // offered": an entry that was claimed, cancelled or removed is terminal,
      // and offering it a place would be reviving somebody who has left.
      assertMoves(existing, 'offered');
      const row = await this.store.updateWaitlistEntry(
        existing.id,
        {
          status: 'offered',
          offeredAt: now,
          claimExpiresAt: new Date(now.getTime() + claimWindowMinutes * 60_000),
        },
        manager,
      );
      await this.record(
        manager,
        actor.userId,
        WAITLIST_AUDIT_ACTIONS.offer,
        eventId,
        existing,
        row,
      );
      return row;
    });

    await this.timers.scheduleClaimExpiry(entry, now);
    await this.notifier.waitlistPromoted(facts, entry, claimWindowMinutes);
    await this.rsvpEvents.waitlistUpdated(changeOf(entry, 'offered', actor.userId));
  }

  /** Move somebody up or down the queue, or clear the override. */
  async reorder(
    actor: RsvpActor,
    eventId: string,
    entryId: string,
    position: number | null,
  ): Promise<void> {
    await this.loadManaged(actor.userId, eventId);

    const entry = await this.dataSource.transaction(async (manager) => {
      await this.store.lockEvent(eventId, manager);
      const existing = await this.loadEntry(eventId, entryId, manager);
      if (existing.positionOverride === position) return existing;
      // Where a terminal entry sits in a queue it has left is not a question.
      if (!isActive(existing)) {
        throw new RsvpRejectedError(
          'illegal_transition',
          'That person is no longer in this event’s queue.',
          { status: existing.status },
        );
      }
      const row = await this.store.updateWaitlistEntry(
        existing.id,
        { positionOverride: position },
        manager,
      );
      await this.record(
        manager,
        actor.userId,
        WAITLIST_AUDIT_ACTIONS.reorder,
        eventId,
        existing,
        row,
      );
      return row;
    });

    await this.rsvpEvents.waitlistUpdated(changeOf(entry, 'reordered', actor.userId));
  }

  /** Take somebody off the queue. Their held place, if any, goes back to it. */
  async removeEntry(
    actor: RsvpActor,
    eventId: string,
    entryId: string,
    now: Date = new Date(),
  ): Promise<void> {
    const facts = await this.loadManaged(actor.userId, eventId);
    const outcome = await this.resolveEntry(facts, actor, {
      find: async (manager) => {
        const existing = await this.loadEntry(eventId, entryId, manager);
        return existing;
      },
      status: 'removed',
      removedBy: actor.userId,
      audit: WAITLIST_AUDIT_ACTIONS.remove,
      now,
    });
    await this.announce(facts, outcome, actor.userId, 'removed');
  }

  /*
   * --------------------------------------------------------------- the timer
   */

  /**
   * A claim window has fallen due (`waitlist-claim-expiry`).
   *
   * Re-reads under the event's lock and does nothing unless the entry is still
   * the offer this job was scheduled for — a superseded job (an organizer
   * re-offered, the person claimed, the entry was removed) finds an
   * `offered_at` that disagrees and stops. Then it runs the ordinary pass,
   * which settles the lapse and offers the place on, so the timer and a
   * passer-by's cancellation reduce to the same code (the P60 rule that two
   * jobs falling due together must share one method).
   */
  async settleClaim(
    job: { readonly entryId: string; readonly eventId: string; readonly offeredAt: string },
    now: Date = new Date(),
  ): Promise<boolean> {
    const facts = await this.events.factsFor(job.eventId);
    if (facts === undefined) return false;
    const settings = await this.store.settingsFor(job.eventId);
    if (settings === undefined) return false;

    const outcome = await this.dataSource.transaction(async (manager) => {
      await this.store.lockEvent(job.eventId, manager);
      const entry = await this.store.waitlistEntry(job.entryId, manager);
      if (
        entry === undefined ||
        entry.eventId !== job.eventId ||
        entry.status !== 'offered' ||
        entry.offeredAt?.toISOString() !== job.offeredAt
      ) {
        return null;
      }
      if ((entry.claimExpiresAt?.getTime() ?? 0) > now.getTime()) return null;
      return this.promotion.run(facts, settings, manager, now);
    });

    if (outcome === null) return false;
    // No acting user: a window that closed by itself is the envelope's `system`
    // actor, not the organizer, who did nothing.
    await this.promotion.publish(facts, outcome, null);
    return true;
  }

  /*
   * ------------------------------------------------------------------ helpers
   */

  /**
   * Take one entry out of the queue and run a promotion pass in the same
   * transaction, because the place it was holding has just freed up.
   */
  private async resolveEntry(
    facts: EventRsvpFacts,
    actor: RsvpActor,
    options: {
      readonly find: (manager: EntityManager) => Promise<WaitlistEntryRow | undefined>;
      readonly status: 'cancelled' | 'removed';
      readonly removedBy?: string;
      readonly audit?: string;
      readonly now: Date;
    },
  ): Promise<{ entry: WaitlistEntryRow; promotion: PromotionOutcome | null }> {
    const settings = await this.store.settingsFor(facts.eventId);

    return this.dataSource.transaction(async (manager) => {
      await this.store.lockEvent(facts.eventId, manager);
      const existing = await options.find(manager);
      if (existing === undefined) {
        throw new RsvpRejectedError('not_found', 'You are not on this event’s waitlist.');
      }
      if (!isActive(existing)) return { entry: existing, promotion: null };

      const wasHolding = existing.status === 'offered';
      const entry = await this.store.updateWaitlistEntry(
        existing.id,
        {
          status: options.status,
          resolvedAt: options.now,
          ...(options.removedBy === undefined ? {} : { removedBy: options.removedBy }),
        },
        manager,
      );
      if (options.audit !== undefined) {
        await this.record(manager, actor.userId, options.audit, facts.eventId, existing, entry);
      }

      // Only a *held* place freed; somebody merely waiting held nothing.
      const promotion =
        wasHolding && settings !== undefined
          ? await this.promotion.run(facts, settings, manager, options.now, actor)
          : null;
      return { entry, promotion };
    });
  }

  /** After commit: the timers and the two sets of people (the P60 rule). */
  private async announce(
    facts: EventRsvpFacts,
    outcome: { entry: WaitlistEntryRow; promotion: PromotionOutcome | null },
    actorId: string,
    change: WaitlistChange,
  ): Promise<void> {
    await this.rsvpEvents.waitlistUpdated(changeOf(outcome.entry, change, actorId));
    if (outcome.promotion !== null) {
      await this.promotion.publish(facts, outcome.promotion, actorId);
    }
  }

  private async loadManaged(userId: string, eventId: string): Promise<EventRsvpFacts> {
    if ((await this.events.roleOf(userId, eventId)) !== 'editor') throw rsvpNotFound();
    const facts = await this.events.factsFor(eventId);
    if (facts === undefined) throw rsvpNotFound();
    return facts;
  }

  private async loadEntry(
    eventId: string,
    entryId: string,
    manager: EntityManager,
  ): Promise<WaitlistEntryRow> {
    const entry = await this.store.waitlistEntry(entryId, manager);
    // Scoped to its event: an entry id from another event is a 404, not a
    // window into one this organizer does not run.
    if (entry === undefined || entry.eventId !== eventId) {
      throw new RsvpRejectedError('not_found', 'No such waitlist entry.');
    }
    return entry;
  }

  private async openSettings(facts: EventRsvpFacts, now: Date): Promise<RsvpSettingsRow> {
    if (!eventTypeTakesRsvps(facts.type)) {
      throw new RsvpRejectedError(
        'event_not_rsvpable',
        'This kind of event is attended by invitation, not by RSVP.',
        { eventType: facts.type },
      );
    }
    const settings = await this.store.settingsFor(facts.eventId);
    if (settings === undefined || facts.status !== 'published') {
      throw new RsvpRejectedError('rsvp_not_open', 'This event is not taking RSVPs.');
    }
    if (facts.startsAt !== null && now.getTime() >= facts.startsAt.getTime()) {
      throw new RsvpRejectedError('rsvp_closed', 'This event has already started.');
    }
    return settings;
  }

  private async assertGuests(
    actor: RsvpActor,
    settings: RsvpSettingsRow,
    guests: number,
  ): Promise<void> {
    const ceiling = await this.config.get('rsvp.max_guests_per_rsvp', configContextOf(actor));
    const limit = Math.min(settings.maxGuests, ceiling);
    if (guests > limit) {
      throw new RsvpRejectedError(
        'too_many_guests',
        limit === 0 ? 'This event does not take guests.' : `You may bring at most ${limit} guests.`,
        { limit },
      );
    }
  }

  /** Fails **closed**: an unreadable flag is a capability that is not available. */
  private async flagOn(actor: RsvpActor): Promise<boolean> {
    try {
      return await this.flags.isOn('event_waitlist', actor.flags);
    } catch {
      return false;
    }
  }

  /** A throw is "no", as everywhere a capability is asked of somebody else. */
  private async hasPriority(actor: RsvpActor): Promise<boolean> {
    try {
      const decision = await this.resolver.can(actor.entitlement, 'waitlist.priority', {
        consume: false,
      });
      return decision.allowed;
    } catch {
      return false;
    }
  }

  private async refreshPriority(
    entry: WaitlistEntryRow,
    actor: RsvpActor,
  ): Promise<WaitlistEntryRow> {
    const priority = await this.hasPriority(actor);
    if (priority === entry.priority) return entry;
    return this.dataSource.transaction(async (manager) =>
      this.store.updateWaitlistEntry(entry.id, { priority }, manager),
    );
  }

  private async lineOf(eventId: string, actor: RsvpActor): Promise<WaitlistEntryRow[]> {
    const bonusMinutes = await this.config.get(
      'rsvp.waitlist_priority_bonus_minutes',
      configContextOf(actor),
    );
    const entries = await this.store.waitlistEntries(eventId);
    const byId = new Map(entries.map((row) => [row.id, row]));
    return eventWaitlistLine(entries.map(toLineEntry), bonusMinutes)
      .map((entry) => byId.get(entry.id))
      .filter((row): row is WaitlistEntryRow => row !== undefined);
  }

  private viewOf(
    entry: WaitlistEntryRow,
    line: readonly WaitlistEntryRow[],
  ): EventWaitlistEntryView {
    const position = eventWaitlistPositionOf(line.map(toLineEntry), entry.id);
    return toEntryView(entry, position);
  }

  private async record(
    manager: EntityManager,
    actorId: string,
    action: string,
    eventId: string,
    before: WaitlistEntryRow,
    after: WaitlistEntryRow,
  ): Promise<void> {
    await this.audit.record(
      {
        actorId,
        action,
        entityType: 'event',
        entityId: eventId,
        before: auditShape(before),
        after: auditShape(after),
      },
      manager,
    );
  }
}

function auditShape(row: WaitlistEntryRow): Record<string, unknown> {
  return {
    userId: row.userId,
    status: row.status,
    guests: row.guests,
    positionOverride: row.positionOverride,
  };
}

function isActive(row: WaitlistEntryRow): boolean {
  return row.status === 'waiting' || row.status === 'offered';
}

/** The contracts transition table, applied — a refusal, not an exception nobody reads. */
function assertMoves(row: WaitlistEntryRow, to: EventWaitlistStatus): void {
  if (canTransitionEventWaitlist(row.status, to)) return;
  throw new RsvpRejectedError(
    'illegal_transition',
    'That person is no longer in this event’s queue.',
    { status: row.status },
  );
}

function assertWindow(settings: RsvpSettingsRow, now: Date): void {
  if (now.getTime() < settings.opensAt.getTime()) {
    throw new RsvpRejectedError('rsvp_not_yet_open', 'RSVPs for this event have not opened yet.', {
      opensAt: settings.opensAt.toISOString(),
    });
  }
  if (now.getTime() >= settings.closesAt.getTime()) {
    throw new RsvpRejectedError('rsvp_closed', 'The RSVP deadline for this event has passed.', {
      closesAt: settings.closesAt.toISOString(),
    });
  }
}

function changeOf(row: WaitlistEntryRow, change: WaitlistChange, actorId: string) {
  return {
    entryId: row.id,
    eventId: row.eventId,
    userId: row.userId,
    status: row.status,
    change,
    guests: row.guests,
    actorId,
  };
}

export function toEntryView(
  row: WaitlistEntryRow,
  position: number | null,
): EventWaitlistEntryView {
  return {
    id: row.id,
    eventId: row.eventId,
    status: row.status,
    guests: row.guests,
    position,
    joinedAt: row.joinedAt.toISOString(),
    offeredAt: row.offeredAt?.toISOString() ?? null,
    claimExpiresAt: row.claimExpiresAt?.toISOString() ?? null,
    resolvedAt: row.resolvedAt?.toISOString() ?? null,
  };
}
