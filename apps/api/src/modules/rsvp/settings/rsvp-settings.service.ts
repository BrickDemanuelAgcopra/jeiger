/**
 * Opening RSVPs on an event, and the limits they run under (`RSVP-1`; feature
 * map §14 "Set limits"; ADR-056 §2).
 *
 * ## `attendees.max` is the ceiling on the capacity an organizer may set
 *
 * The route carries `@Requires('attendees.max')` and passes the resolved limit
 * here, read off the guard's own decision with `@Entitlement()` — the
 * `groups.max` shape, so nothing resolves the capability twice. The limit bounds
 * `capacity`; an unmetered grant (`null`) is the only one that may leave capacity
 * unset, and even then `rsvp.max_capacity` bounds the event at RSVP time.
 *
 * **A consequence worth stating out loud:** `attendees.max` is an
 * `organizer`-audience key and there is no default organizer plan, so no event
 * takes RSVPs until an organizer plan grants it (PRD §12 q260, the q219 trap).
 *
 * ## A registration form is a second capability, asked here
 *
 * One optional free-text question is the RSVP question everybody gets; anything
 * more is a form (`isRegistrationForm`, q263), and `registration.forms` is asked
 * as a peek with the pipeline's own reason on refusal — the `EventCapabilities`
 * arrangement for a capability a route cannot gate on.
 *
 * ## Capacity cannot drop below the people already coming
 *
 * Checked under the event's advisory lock, so a Yes landing at the same moment
 * is either counted or refused, never lost. Removing people is the organizer's
 * explicit act (`DELETE …/attendees/:userId`), not a side effect of a setting.
 */

import { Inject, Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import {
  eventTypeTakesRsvps,
  isRegistrationForm,
  type Decision,
  type RsvpSettingsView,
  type RsvpSettingsWrite,
} from '@jeiger/contracts';
import { DataSource } from 'typeorm';

import { AuditService } from '../../config/audit.service.js';
import { ConfigStore } from '../../config/config-store.service.js';
import { EntitlementResolver } from '../../entitlement/can/entitlement-resolver.service.js';
import { EVENT_RSVPS, type EventRsvpsPort } from '../../event/rsvps/event-rsvps.port.js';
import type { RsvpSettingsRow } from '../entities/rsvp.entity.js';
import { RsvpRejectedError, rsvpNotFound } from '../rsvp-errors.js';
import { RsvpStore } from '../rsvp.store.js';
import { configContextOf, type RsvpActor } from '../rsvp.types.js';

export const RSVP_AUDIT_ACTIONS = {
  settingsSet: 'rsvp.settings.set',
  attendeeAdd: 'rsvp.attendee.add',
  attendeeGuests: 'rsvp.attendee.guests',
  attendeeRemove: 'rsvp.attendee.remove',
} as const;

@Injectable()
export class RsvpSettingsService {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly store: RsvpStore,
    @Inject(EVENT_RSVPS) private readonly events: EventRsvpsPort,
    private readonly config: ConfigStore,
    private readonly resolver: EntitlementResolver,
    private readonly audit: AuditService,
  ) {}

  /** The settings, for anybody who may see the event. A 404 when RSVPs were never opened. */
  async view(viewerId: string | null, eventId: string): Promise<RsvpSettingsView> {
    const facts = await this.events.visibleTo(viewerId, eventId);
    if (facts === undefined) throw rsvpNotFound();
    const row = await this.store.settingsFor(eventId);
    if (row === undefined) {
      throw new RsvpRejectedError('not_found', 'This event has not opened RSVPs.');
    }
    return toSettingsView(row, await this.store.headcount(eventId));
  }

  /**
   * Open RSVPs, or change their limits.
   *
   * @param limit the `attendees.max` ceiling the `can()` pipeline resolved; `null` is unmetered.
   */
  async set(
    actor: RsvpActor,
    eventId: string,
    write: RsvpSettingsWrite,
    limit: number | null,
    now: Date = new Date(),
  ): Promise<RsvpSettingsView> {
    if ((await this.events.roleOf(actor.userId, eventId)) !== 'editor') throw rsvpNotFound();
    const facts = await this.events.factsFor(eventId);
    if (facts === undefined) throw rsvpNotFound();

    if (!eventTypeTakesRsvps(facts.type)) {
      throw new RsvpRejectedError(
        'event_not_rsvpable',
        'This kind of event is attended by invitation, not by RSVP.',
        { eventType: facts.type },
      );
    }
    if (facts.status !== 'draft' && facts.status !== 'published') {
      throw new RsvpRejectedError(
        'illegal_transition',
        'RSVPs can only be opened on a draft or published event.',
      );
    }

    const context = configContextOf(actor);
    const [maxCapacity, guestCeiling, maxQuestions, questionMaxLength] = await Promise.all([
      this.config.get('rsvp.max_capacity', context),
      this.config.get('rsvp.max_guests_per_rsvp', context),
      this.config.get('rsvp.max_questions', context),
      this.config.get('rsvp.question_max_length', context),
    ]);

    if (write.capacity === null && limit !== null) {
      throw invalid('capacity', `This plan allows at most ${limit} attendees; set a capacity.`, {
        limit,
      });
    }
    if (write.capacity !== null && limit !== null && write.capacity > limit) {
      throw invalid('capacity', `This plan allows at most ${limit} attendees.`, { limit });
    }
    if (write.capacity !== null && write.capacity > maxCapacity) {
      throw invalid('capacity', `No event may take more than ${maxCapacity} attendees.`, {
        limit: maxCapacity,
      });
    }
    if (write.maxGuests > guestCeiling) {
      throw new RsvpRejectedError(
        'too_many_guests',
        `An RSVP may bring at most ${guestCeiling} guests.`,
        { limit: guestCeiling },
      );
    }
    if (write.questions.length > maxQuestions) {
      throw invalid('questions', `An event may ask at most ${maxQuestions} questions.`, {
        limit: maxQuestions,
      });
    }
    const tooLong = write.questions.find((question) => question.label.length > questionMaxLength);
    if (tooLong !== undefined) {
      throw invalid('questions', `A question may be at most ${questionMaxLength} characters.`, {
        questionId: tooLong.id,
        limit: questionMaxLength,
      });
    }
    if (isRegistrationForm(write.questions)) {
      const decision = await this.resolver.can(actor.entitlement, 'registration.forms', {
        consume: false,
      });
      if (!decision.allowed) throw capability('registration.forms', decision);
    }

    const existing = await this.store.settingsFor(eventId);
    const opensAt =
      write.opensAt === undefined ? (existing?.opensAt ?? now) : new Date(write.opensAt);
    const closesAt =
      write.closesAt === undefined
        ? (existing?.closesAt ?? facts.startsAt)
        : new Date(write.closesAt);
    if (closesAt === null) {
      throw invalid('closesAt', 'Give the event a start, or RSVPs a deadline.');
    }
    if (facts.startsAt !== null && closesAt.getTime() > facts.startsAt.getTime()) {
      throw invalid('closesAt', 'RSVPs must close by the time the event starts.');
    }
    if (closesAt.getTime() <= opensAt.getTime()) {
      throw invalid('closesAt', 'RSVPs must close after they open.');
    }

    const saved = await this.dataSource.transaction(async (manager) => {
      await this.store.lockEvent(eventId, manager);
      const headcount = await this.store.headcount(eventId, manager);
      if (write.capacity !== null && write.capacity < headcount) {
        throw new RsvpRejectedError(
          'capacity_below_headcount',
          `${headcount} people are already coming; remove some before lowering the capacity.`,
          { headcount },
        );
      }
      const row = await this.store.saveSettings(
        {
          eventId,
          capacity: write.capacity,
          opensAt,
          closesAt,
          maxGuests: write.maxGuests,
          questions: write.questions,
          updatedBy: actor.userId,
        },
        manager,
      );
      await this.audit.record(
        {
          actorId: actor.userId,
          action: RSVP_AUDIT_ACTIONS.settingsSet,
          entityType: 'event',
          entityId: eventId,
          before: existing === undefined ? null : auditShape(existing),
          after: auditShape(row),
        },
        manager,
      );
      return { row, headcount };
    });

    return toSettingsView(saved.row, saved.headcount);
  }
}

export function toSettingsView(row: RsvpSettingsRow, headcount: number): RsvpSettingsView {
  return {
    eventId: row.eventId,
    capacity: row.capacity,
    opensAt: row.opensAt.toISOString(),
    closesAt: row.closesAt.toISOString(),
    maxGuests: row.maxGuests,
    questions: row.questions,
    headcount,
    placesLeft: row.capacity === null ? null : Math.max(0, row.capacity - headcount),
  };
}

/** What the audit row records: the limits, and how many questions — never their text. */
function auditShape(row: RsvpSettingsRow): Record<string, unknown> {
  return {
    capacity: row.capacity,
    opensAt: row.opensAt.toISOString(),
    closesAt: row.closesAt.toISOString(),
    maxGuests: row.maxGuests,
    questionCount: row.questions.length,
  };
}

function invalid(
  field: string,
  message: string,
  extra: Record<string, unknown> = {},
): RsvpRejectedError {
  return new RsvpRejectedError('invalid', message, { field, ...extra });
}

export function capability(featureKey: string, decision: Decision): RsvpRejectedError {
  const denied = decision.allowed ? undefined : decision;
  return new RsvpRejectedError('capability', 'You do not have access to this capability.', {
    featureKey,
    reason: denied?.reason,
    ...(denied?.upgradePath === undefined ? {} : { upgradePath: denied.upgradePath }),
    ...(denied?.resetsAt === undefined ? {} : { resetsAt: denied.resetsAt }),
  });
}
