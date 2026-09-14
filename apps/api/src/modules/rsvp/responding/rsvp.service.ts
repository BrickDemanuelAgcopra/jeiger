/**
 * Yes, Maybe, cancel — and the organizer's add, remove and guest count
 * (`RSVP-1`; feature map §14 row 1; ADR-056).
 *
 * ## The checks, in the order a refusal is reported
 *
 * 1. **The event is one this person may see** (`EVENT_RSVPS.visibleTo`) — a 404
 *    otherwise, never a 403, so an id cannot be used to find a private event.
 * 2. **Its kind takes RSVPs** (`RSVP_EVENT_TYPES`, q258).
 * 3. **RSVPs are open on it**: a settings row exists (q260), the event is
 *    published, and it has not started.
 * 4. **The window**: not before `opens_at`, not at or after `closes_at` — the
 *    deadline. Cancelling ignores the deadline (q261); an organizer ignores the
 *    window entirely (q262).
 * 5. **The body**: guests within both the event's `max_guests` and
 *    `rsvp.max_guests_per_rsvp`; every required question answered, every answer
 *    within `rsvp.answer_max_length` and, for a choice, one of its options.
 * 6. **The status move** (`canTransitionRsvp`): an attendee cannot undo a removal.
 * 7. **Capacity**, last and under the event's advisory lock: the going headcount
 *    without this person's own row, plus `1 + guests`, must fit. Maybe takes no
 *    place (q259). An event with no capacity of its own is bounded by
 *    `rsvp.max_capacity`.
 *
 * ## After commit
 *
 * `rsvp.updated`; `events.rsvp_confirmed` when the status changed (a guest-count
 * edit is not a new confirmation); and the reminders for the event's start.
 * Each is best-effort and none can fail the request.
 */

import { Inject, Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import {
  canTransitionRsvp,
  eventTypeTakesRsvps,
  type RsvpAnswer,
  type RsvpStatus,
  type RsvpView,
  type RsvpWrite,
} from '@jeiger/contracts';
import { DataSource, type EntityManager } from 'typeorm';

import { AuditService } from '../../config/audit.service.js';
import { ConfigStore } from '../../config/config-store.service.js';
import {
  EVENT_RSVPS,
  type EventRsvpFacts,
  type EventRsvpsPort,
} from '../../event/rsvps/event-rsvps.port.js';
import {
  PROFILE_NAMES,
  type ProfileNameLookup,
} from '../../profile/directory/profile-names.port.js';
import type { RsvpRow, RsvpSettingsRow } from '../entities/rsvp.entity.js';
import { RsvpNotifier } from '../notifications/rsvp-notifier.service.js';
import { RsvpReminders } from '../reminders/rsvp-reminders.service.js';
import { RsvpRejectedError, rsvpNotFound } from '../rsvp-errors.js';
import { RsvpEvents } from '../rsvp.events.js';
import { RsvpStore } from '../rsvp.store.js';
import { configContextOf, type RsvpActor } from '../rsvp.types.js';
import { RSVP_AUDIT_ACTIONS } from '../settings/rsvp-settings.service.js';

interface Outcome {
  readonly row: RsvpRow;
  readonly statusChanged: boolean;
}

@Injectable()
export class RsvpService {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly store: RsvpStore,
    @Inject(EVENT_RSVPS) private readonly events: EventRsvpsPort,
    @Inject(PROFILE_NAMES) private readonly names: ProfileNameLookup,
    private readonly config: ConfigStore,
    private readonly audit: AuditService,
    private readonly notifier: RsvpNotifier,
    private readonly reminders: RsvpReminders,
    private readonly rsvpEvents: RsvpEvents,
  ) {}

  /*
   * ------------------------------------------------------------ the attendee
   */

  /** This account's own RSVP on the event. A 404 when there is none. */
  async mine(userId: string, eventId: string): Promise<RsvpView> {
    if ((await this.events.visibleTo(userId, eventId)) === undefined) throw rsvpNotFound();
    const row = await this.store.find(eventId, userId);
    if (row === undefined)
      throw new RsvpRejectedError('not_found', 'You have not RSVPed to this event.');
    return toRsvpView(row);
  }

  /** Yes or Maybe, with guests and answers. Creates or changes the one RSVP. */
  async respond(
    actor: RsvpActor,
    eventId: string,
    write: RsvpWrite,
    now: Date = new Date(),
  ): Promise<RsvpView> {
    const facts = await this.events.visibleTo(actor.userId, eventId);
    if (facts === undefined) throw rsvpNotFound();
    const settings = await this.openSettings(facts, now);
    assertWindow(settings, now);
    await this.assertGuests(actor, settings, write.guests);
    const answers = await this.checkAnswers(actor, settings, write.answers);

    const outcome = await this.dataSource.transaction(async (manager) => {
      await this.store.lockEvent(eventId, manager);
      const existing = await this.store.find(eventId, actor.userId, manager);
      if (
        existing !== undefined &&
        existing.status !== write.response &&
        !canTransitionRsvp(existing.status, write.response, 'attendee')
      ) {
        throw new RsvpRejectedError(
          'illegal_transition',
          existing.status === 'removed'
            ? 'The organizer has taken you off this event.'
            : 'That RSVP cannot be changed that way.',
          { status: existing.status },
        );
      }
      if (write.response === 'going') {
        await this.assertCapacity(actor, eventId, settings, write.guests, actor.userId, manager);
      }
      return this.write(
        manager,
        facts,
        existing,
        actor.userId,
        { status: write.response, guests: write.guests, answers },
        now,
      );
    });

    await this.afterCommit(outcome, facts, actor.userId);
    return toRsvpView(outcome.row);
  }

  /**
   * "Not going". Allowed until the event starts, past the deadline too: a place
   * given back after the deadline is still a place (q261).
   */
  async cancel(userId: string, eventId: string, now: Date = new Date()): Promise<RsvpView> {
    const facts = await this.events.visibleTo(userId, eventId);
    if (facts === undefined) throw rsvpNotFound();
    if (hasStarted(facts, now)) {
      throw new RsvpRejectedError('rsvp_closed', 'This event has already started.');
    }

    const outcome = await this.dataSource.transaction(async (manager) => {
      await this.store.lockEvent(eventId, manager);
      const existing = await this.store.find(eventId, userId, manager);
      if (existing === undefined) {
        throw new RsvpRejectedError('not_found', 'You have not RSVPed to this event.');
      }
      if (existing.status === 'not_going') return { row: existing, statusChanged: false };
      if (!canTransitionRsvp(existing.status, 'not_going', 'attendee')) {
        throw new RsvpRejectedError(
          'illegal_transition',
          'The organizer has taken you off this event.',
          {
            status: existing.status,
          },
        );
      }
      return this.write(manager, facts, existing, userId, { status: 'not_going', guests: 0 }, now);
    });

    if (outcome.statusChanged) {
      await this.rsvpEvents.updated(changeOf(outcome.row, userId));
    }
    return toRsvpView(outcome.row);
  }

  /*
   * ------------------------------------------------------------ the organizer
   */

  /**
   * Put somebody on the list as a Yes (feature map §14, "add … attendees").
   * The window does not apply; capacity and the guest limits do (q262).
   */
  async add(
    actor: RsvpActor,
    eventId: string,
    target: { readonly userId: string; readonly guests: number },
    now: Date = new Date(),
  ): Promise<RsvpView> {
    const facts = await this.loadManaged(actor.userId, eventId);
    const settings = await this.openSettings(facts, now);
    await this.assertGuests(actor, settings, target.guests);
    if ((await this.events.visibleTo(target.userId, eventId)) === undefined) {
      throw new RsvpRejectedError('invalid', 'That account cannot see this event.', {
        field: 'userId',
      });
    }
    if (!(await this.names.displayNamesOf([target.userId])).has(target.userId)) {
      throw new RsvpRejectedError('invalid', 'No such account.', { field: 'userId' });
    }

    const outcome = await this.dataSource.transaction(async (manager) => {
      await this.store.lockEvent(eventId, manager);
      const existing = await this.store.find(eventId, target.userId, manager);
      if (existing?.status === 'going' && existing.guests === target.guests) {
        return { row: existing, statusChanged: false };
      }
      await this.assertCapacity(actor, eventId, settings, target.guests, target.userId, manager);
      const result = await this.write(
        manager,
        facts,
        existing,
        target.userId,
        { status: 'going', guests: target.guests, addedBy: actor.userId, removedBy: null },
        now,
      );
      await this.record(
        manager,
        actor.userId,
        RSVP_AUDIT_ACTIONS.attendeeAdd,
        eventId,
        existing,
        result.row,
      );
      return result;
    });

    await this.afterCommit(outcome, facts, actor.userId);
    return toRsvpView(outcome.row);
  }

  /** Change how many guests somebody brings (feature map §14, "edit guest count"). */
  async setGuests(
    actor: RsvpActor,
    eventId: string,
    userId: string,
    guests: number,
    now: Date = new Date(),
  ): Promise<RsvpView> {
    const facts = await this.loadManaged(actor.userId, eventId);
    const settings = await this.openSettings(facts, now);
    await this.assertGuests(actor, settings, guests);

    const outcome = await this.dataSource.transaction(async (manager) => {
      await this.store.lockEvent(eventId, manager);
      const existing = await this.store.find(eventId, userId, manager);
      if (existing === undefined || (existing.status !== 'going' && existing.status !== 'maybe')) {
        throw new RsvpRejectedError('not_found', 'That account is not on the attendee list.');
      }
      if (existing.guests === guests) return { row: existing, changed: false };
      if (existing.status === 'going') {
        await this.assertCapacity(actor, eventId, settings, guests, userId, manager);
      }
      const row = await this.store.update(existing.id, { guests }, manager);
      await this.record(
        manager,
        actor.userId,
        RSVP_AUDIT_ACTIONS.attendeeGuests,
        eventId,
        existing,
        row,
      );
      return { row, changed: true };
    });

    if (outcome.changed) {
      await this.rsvpEvents.updated(changeOf(outcome.row, actor.userId));
    }
    return toRsvpView(outcome.row);
  }

  /** Take somebody off the list. They cannot put themselves back. */
  async remove(
    actor: RsvpActor,
    eventId: string,
    userId: string,
    now: Date = new Date(),
  ): Promise<void> {
    const facts = await this.loadManaged(actor.userId, eventId);

    const outcome = await this.dataSource.transaction(async (manager) => {
      await this.store.lockEvent(eventId, manager);
      const existing = await this.store.find(eventId, userId, manager);
      if (existing === undefined) {
        throw new RsvpRejectedError('not_found', 'That account is not on the attendee list.');
      }
      if (existing.status === 'removed') return { row: existing, statusChanged: false };
      const result = await this.write(
        manager,
        facts,
        existing,
        userId,
        { status: 'removed', guests: 0, removedBy: actor.userId },
        now,
      );
      await this.record(
        manager,
        actor.userId,
        RSVP_AUDIT_ACTIONS.attendeeRemove,
        eventId,
        existing,
        result.row,
      );
      return result;
    });

    if (outcome.statusChanged) {
      await this.rsvpEvents.updated(changeOf(outcome.row, actor.userId));
    }
  }

  /*
   * ------------------------------------------------------------------ helpers
   */

  private async loadManaged(userId: string, eventId: string): Promise<EventRsvpFacts> {
    if ((await this.events.roleOf(userId, eventId)) !== 'editor') throw rsvpNotFound();
    const facts = await this.events.factsFor(eventId);
    if (facts === undefined) throw rsvpNotFound();
    return facts;
  }

  /** Steps 2 and 3 of the header. */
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
    if (hasStarted(facts, now)) {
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

  private async checkAnswers(
    actor: RsvpActor,
    settings: RsvpSettingsRow,
    answers: readonly RsvpAnswer[],
  ): Promise<RsvpAnswer[]> {
    const maxLength = await this.config.get('rsvp.answer_max_length', configContextOf(actor));
    const questions = new Map(settings.questions.map((question) => [question.id, question]));
    const given = new Map<string, string>();

    for (const answer of answers) {
      const question = questions.get(answer.questionId);
      if (question === undefined) {
        throw new RsvpRejectedError('invalid', 'That is not one of this event’s questions.', {
          field: 'answers',
          questionId: answer.questionId,
        });
      }
      if (given.has(answer.questionId)) {
        throw new RsvpRejectedError('invalid', 'A question was answered twice.', {
          field: 'answers',
          questionId: answer.questionId,
        });
      }
      const value = answer.value.trim();
      if (value.length > maxLength) {
        throw new RsvpRejectedError(
          'invalid',
          `An answer may be at most ${maxLength} characters.`,
          {
            field: 'answers',
            questionId: answer.questionId,
            limit: maxLength,
          },
        );
      }
      if (
        value.length > 0 &&
        ((question.type === 'single_select' && !(question.options ?? []).includes(value)) ||
          (question.type === 'yes_no' && value !== 'yes' && value !== 'no'))
      ) {
        throw new RsvpRejectedError('invalid', 'That is not one of the question’s choices.', {
          field: 'answers',
          questionId: answer.questionId,
        });
      }
      if (value.length > 0) given.set(answer.questionId, value);
    }

    const missing = settings.questions.find(
      (question) => question.required && !given.has(question.id),
    );
    if (missing !== undefined) {
      throw new RsvpRejectedError('answer_required', 'Please answer every required question.', {
        questionId: missing.id,
      });
    }
    return [...given].map(([questionId, value]) => ({ questionId, value }));
  }

  /** Step 7. Inside the transaction, after `lockEvent`. */
  private async assertCapacity(
    actor: RsvpActor,
    eventId: string,
    settings: RsvpSettingsRow,
    guests: number,
    userId: string,
    manager: EntityManager,
  ): Promise<void> {
    const capacity =
      settings.capacity ?? (await this.config.get('rsvp.max_capacity', configContextOf(actor)));
    const others = await this.store.headcount(eventId, manager, userId);
    if (others + 1 + guests > capacity) {
      throw new RsvpRejectedError('capacity_reached', 'This event is full.', {
        capacity,
        placesLeft: Math.max(0, capacity - others),
      });
    }
  }

  private async write(
    manager: EntityManager,
    facts: EventRsvpFacts,
    existing: RsvpRow | undefined,
    userId: string,
    change: {
      readonly status: RsvpStatus;
      readonly guests: number;
      readonly answers?: RsvpAnswer[];
      readonly addedBy?: string | null;
      readonly removedBy?: string | null;
    },
    now: Date,
  ): Promise<Outcome> {
    const firstGoingAt = existing?.firstGoingAt ?? (change.status === 'going' ? now : null);
    if (existing === undefined) {
      const row = await this.store.insert(
        {
          eventId: facts.eventId,
          groupId: facts.groupId,
          userId,
          status: change.status,
          guests: change.guests,
          answers: change.answers ?? [],
          respondedAt: now,
          firstGoingAt,
          addedBy: change.addedBy ?? null,
          removedBy: change.removedBy ?? null,
        },
        manager,
      );
      return { row, statusChanged: true };
    }
    const statusChanged = existing.status !== change.status;
    const row = await this.store.update(
      existing.id,
      {
        status: change.status,
        guests: change.guests,
        ...(change.answers === undefined ? {} : { answers: change.answers }),
        ...(statusChanged ? { respondedAt: now } : {}),
        firstGoingAt,
        ...(change.addedBy === undefined ? {} : { addedBy: change.addedBy }),
        ...(change.removedBy === undefined ? {} : { removedBy: change.removedBy }),
      },
      manager,
    );
    return { row, statusChanged };
  }

  private async record(
    manager: EntityManager,
    actorId: string,
    action: string,
    eventId: string,
    before: RsvpRow | undefined,
    after: RsvpRow,
  ): Promise<void> {
    await this.audit.record(
      {
        actorId,
        action,
        entityType: 'event',
        entityId: eventId,
        // The attendee and the numbers; never the answers.
        before:
          before === undefined
            ? null
            : { userId: before.userId, status: before.status, guests: before.guests },
        after: { userId: after.userId, status: after.status, guests: after.guests },
      },
      manager,
    );
  }

  private async afterCommit(
    outcome: Outcome,
    facts: EventRsvpFacts,
    actorId: string,
  ): Promise<void> {
    await this.rsvpEvents.updated(changeOf(outcome.row, actorId));
    if (
      outcome.statusChanged &&
      (outcome.row.status === 'going' || outcome.row.status === 'maybe')
    ) {
      await this.notifier.confirmed(outcome.row, facts);
    }
    await this.reminders.schedule(facts);
  }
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

function hasStarted(facts: EventRsvpFacts, now: Date): boolean {
  return facts.startsAt !== null && now.getTime() >= facts.startsAt.getTime();
}

function changeOf(row: RsvpRow, actorId: string) {
  return {
    rsvpId: row.id,
    eventId: row.eventId,
    userId: row.userId,
    status: row.status,
    guests: row.guests,
    actorId,
  };
}

export function toRsvpView(row: RsvpRow): RsvpView {
  return {
    id: row.id,
    eventId: row.eventId,
    status: row.status,
    guests: row.guests,
    answers: row.answers,
    respondedAt: row.respondedAt.toISOString(),
  };
}
