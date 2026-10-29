/**
 * Co-hosts of a Meetup Event (TASK-171 · `EVT-14`; PRD §12 q1268, q1271;
 * PDD §8.13).
 *
 * The creator — `events.organizer_user_id` — invites people the invitee
 * picker would offer them; an invitation is **pending** until the invitee
 * answers it in the app. An **accepted** co-host is an editor
 * (`EventAccess.canEdit`), so every edit route, the guest list, the cost share
 * and the cancel let them in without knowing this file exists. What stays the
 * creator's is decided here: the co-host list, the hand-over, and (in
 * `EventService`) deleting a draft.
 *
 * ## The rules
 *
 * - **Meetup Events only**, while `meetup_cohosts` is on. The routes that
 *   change something carry `@Requires('event.cohosts')`, which the flag
 *   gates; the answers carry no `@Requires()` (answering is not a tier of
 *   anything) and ask the flag here.
 * - **Invite**: the creator; somebody they know (`InviteeSuggestionsService.knows`
 *   — a friend, a past guest or a fellow group member, never blocked either
 *   way); not already pending or accepted; pending + accepted at most
 *   `event.max_cohosts`. A declined or removed person may be asked again.
 * - **Answer**: the invitee, on their own pending row.
 * - **Remove**: the creator takes anybody off; a co-host takes themself off
 *   (leaving). Either way the row becomes `removed`.
 * - **Hand-over**: the creator, to an accepted co-host, while the cost share
 *   is still a Draft (q1271). The co-host becomes the organizer; the old
 *   creator becomes an accepted co-host.
 *
 * Every change is one transaction holding the event's row lock (so two
 * invitations cannot both take the last place, and a hand-over cannot cross
 * an invitation), with its audit row inside it; the notices go after commit,
 * best-effort (`CohostAnnouncer`).
 */

import { Inject, Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import type {
  CohostAnswer,
  CohostInvitationList,
  EventCohost,
  EventCohostList,
} from '@jeiger/contracts';
import { DataSource, type EntityManager } from 'typeorm';

import { AuditService } from '../../config/audit.service.js';
import { ConfigStore } from '../../config/config-store.service.js';
import type { EntitlementContext } from '../../entitlement/can/entitlement-context.js';
import { FlagsService } from '../../flags/flags.service.js';
import {
  PROFILE_NAMES,
  type ProfileNameLookup,
} from '../../profile/directory/profile-names.port.js';
import { EventAccess } from '../access/event-access.service.js';
import type { EventRow } from '../entities/event.entity.js';
import { EVENT_AUDIT_ACTIONS, EVENT_ENTITY_TYPES } from '../event.constants.js';
import { EventRejectedError } from '../event-errors.js';
import { EventStore } from '../event.store.js';
import { InviteeSuggestionsService } from '../invitees/invitee-suggestions.service.js';
import { CohostAnnouncer } from './cohost-announcer.js';
import type { EventCohostRow } from './event-cohost.entity.js';
import { EventCohostStore } from './event-cohost.store.js';

/** How many pending invitations the in-app list shows. */
export const COHOST_INVITATIONS_LIMIT = 50;

/** The name a co-host is shown under when their profile has none. */
export const UNNAMED_COHOST = 'A JEIGER member';

export interface CohostActor {
  readonly userId: string;
  readonly entitlement: EntitlementContext;
}

@Injectable()
export class CohostService {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly access: EventAccess,
    private readonly events: EventStore,
    private readonly cohosts: EventCohostStore,
    private readonly invitees: InviteeSuggestionsService,
    private readonly flags: FlagsService,
    private readonly config: ConfigStore,
    private readonly audit: AuditService,
    private readonly announcer: CohostAnnouncer,
    @Inject(PROFILE_NAMES) private readonly names: ProfileNameLookup,
  ) {}

  /** The editors' list. A 404 to anybody who may not edit the event. */
  async list(userId: string, eventId: string): Promise<EventCohostList> {
    const event = await this.access.loadEditable(userId, eventId);
    const max = await this.config.get('event.max_cohosts', {});
    if (!(await this.open(event, userId))) return { open: false, manage: false, max, items: [] };
    const rows = await this.cohosts.liveFor(eventId);
    const named = await this.namesOf(rows.map((row) => row.userId));
    return {
      open: true,
      manage: this.access.isCreator(userId, event),
      max,
      items: rows.map((row) => toWire(row, named, userId)),
    };
  }

  async invite(actor: CohostActor, eventId: string, targetId: string): Promise<EventCohost> {
    const at = new Date();
    const { event, row } = await this.dataSource.transaction(async (manager) => {
      const current = await this.lockCreatorsMeetup(actor.userId, eventId, manager);
      if (targetId === current.organizerUserId) {
        throw new EventRejectedError('invalid', 'The creator is already in charge of this event.');
      }
      const existing = await this.cohosts.find(eventId, targetId, manager);
      if (
        existing !== undefined &&
        (existing.status === 'pending' || existing.status === 'accepted')
      ) {
        throw new EventRejectedError(
          'duplicate_participant',
          existing.status === 'pending'
            ? 'They have already been asked and have not answered yet.'
            : 'They are already a co-host.',
        );
      }
      const max = await this.config.get('event.max_cohosts', {});
      if ((await this.cohosts.countLive(eventId, manager)) >= max) {
        throw new EventRejectedError('too_many', `An event can have at most ${max} co-hosts.`, {
          max,
        });
      }
      if (!(await this.invitees.knows(actor.userId, eventId, targetId, actor.entitlement))) {
        throw new EventRejectedError(
          'invitee_not_eligible',
          'You can ask friends, past guests and people in your groups to co-host.',
        );
      }
      if (
        !(await this.cohosts.invite(
          { eventId, userId: targetId, invitedBy: actor.userId, at },
          manager,
        ))
      ) {
        throw new EventRejectedError('illegal_transition', 'That invitation changed; try again.');
      }
      const saved = await this.cohosts.find(eventId, targetId, manager);
      if (saved === undefined) throw new Error(`co-host row ${eventId}/${targetId} vanished`);
      await this.record(manager, actor.userId, EVENT_AUDIT_ACTIONS.cohostInvite, current, {
        cohostUserId: targetId,
        status: 'pending',
        previousStatus: existing?.status ?? null,
      });
      return { event: current, row: saved };
    });
    await this.announcer.invited(event, targetId, actor.userId, at);
    const named = await this.namesOf([targetId]);
    return toWire(row, named, actor.userId);
  }

  /** The invitee's answer. A 404 to anybody without a pending invitation on it. */
  async answer(userId: string, eventId: string, answer: CohostAnswer): Promise<void> {
    const at = new Date();
    const event = await this.dataSource.transaction(async (manager) => {
      const current = await this.events.findForUpdate(eventId, manager);
      if (current === undefined || !(await this.open(current, userId))) throw notFound();
      const to = answer === 'accept' ? 'accepted' : 'declined';
      if (!(await this.cohosts.transition({ eventId, userId }, ['pending'], to, at, manager))) {
        throw notFound();
      }
      await this.record(
        manager,
        userId,
        answer === 'accept' ? EVENT_AUDIT_ACTIONS.cohostAccept : EVENT_AUDIT_ACTIONS.cohostDecline,
        current,
        { cohostUserId: userId, status: to },
      );
      return current;
    });
    await this.announcer.answered(event, userId, answer, at);
  }

  /**
   * The creator takes `targetId` off, or a co-host (`targetId` = themself)
   * leaves. Either way the row becomes `removed`; the audit says which.
   */
  async remove(actorId: string, eventId: string, targetId: string): Promise<void> {
    await this.dataSource.transaction(async (manager) => {
      const leaving = actorId === targetId;
      const current = await this.events.findForUpdate(eventId, manager);
      if (current === undefined || !(await this.open(current, actorId))) throw notFound();
      if (!leaving) {
        if (!(await this.access.canEdit(actorId, current))) throw notFound();
        if (!this.access.isCreator(actorId, current)) throw creatorOnly();
      }
      const removed = await this.cohosts.transition(
        { eventId, userId: targetId },
        leaving ? ['accepted'] : ['pending', 'accepted'],
        'removed',
        new Date(),
        manager,
      );
      if (!removed) throw notFound();
      await this.record(
        manager,
        actorId,
        leaving ? EVENT_AUDIT_ACTIONS.cohostLeave : EVENT_AUDIT_ACTIONS.cohostRemove,
        current,
        { cohostUserId: targetId, status: 'removed' },
      );
    });
  }

  /** The creator hands "creator" to an accepted co-host (q1271: before Send). */
  async handOver(actorId: string, eventId: string, targetId: string): Promise<void> {
    await this.dataSource.transaction(async (manager) => {
      const current = await this.lockCreatorsMeetup(actorId, eventId, manager);
      if (current.state !== 'Draft') {
        throw new EventRejectedError(
          'illegal_transition',
          'The invitations have gone out, so the creator stays the creator.',
        );
      }
      const row = await this.cohosts.find(eventId, targetId, manager);
      if (row?.status !== 'accepted') {
        throw new EventRejectedError('invalid', 'Only an accepted co-host can become the creator.');
      }
      const saved = await this.events.update(eventId, { organizerUserId: targetId }, manager);
      if (saved === undefined) throw notFound();
      await this.cohosts.swapForHandover(
        { eventId, newCreatorId: targetId, oldCreatorId: actorId, at: new Date() },
        manager,
      );
      await this.record(manager, actorId, EVENT_AUDIT_ACTIONS.creatorHandover, current, {
        organizerUserId: targetId,
        previousOrganizerUserId: actorId,
      });
    });
  }

  /** The caller's unanswered invitations, newest first. Empty while co-hosts are off. */
  async invitationsFor(userId: string): Promise<CohostInvitationList> {
    if (!(await this.flags.isOn('meetup_cohosts', { userId }))) return { items: [] };
    const pending = await this.cohosts.pendingFor(userId, COHOST_INVITATIONS_LIMIT);
    const named = await this.namesOf(
      pending.map((row) => row.invitedBy).filter((id): id is string => id !== null),
    );
    return {
      items: pending.map((row) => ({
        eventId: row.eventId,
        eventTitle: row.eventTitle ?? '',
        invitedByName:
          (row.invitedBy === null ? undefined : named.get(row.invitedBy)) ?? UNNAMED_COHOST,
        invitedAt: row.invitedAt.toISOString(),
      })),
    };
  }

  /* ------------------------------------------------------------------ helpers */

  /** A Meetup with co-hosts on for `userId`, so a beta cohort sees the same answer on every route. */
  private async open(event: EventRow, userId: string): Promise<boolean> {
    if (event.type !== 'meetup') return false;
    return this.flags.isOn('meetup_cohosts', { userId });
  }

  /**
   * The event under its row lock, if it is a Meetup the caller created and
   * co-hosts are on: a 404 to a stranger, a 403 to a co-host (who can see it
   * exists), a refusal for an event that is over.
   */
  private async lockCreatorsMeetup(
    userId: string,
    eventId: string,
    manager: EntityManager,
  ): Promise<EventRow> {
    const current = await this.events.findForUpdate(eventId, manager);
    if (current === undefined || !(await this.access.canEdit(userId, current))) throw notFound();
    if (!(await this.open(current, userId))) throw notFound();
    if (!this.access.isCreator(userId, current)) throw creatorOnly();
    if (current.status === 'cancelled' || current.status === 'archived') {
      throw new EventRejectedError('illegal_transition', 'This event is over.');
    }
    return current;
  }

  private async namesOf(userIds: readonly string[]): Promise<ReadonlyMap<string, string>> {
    if (userIds.length === 0) return new Map();
    return this.names.displayNamesOf(userIds);
  }

  private async record(
    manager: EntityManager,
    actorId: string,
    action: string,
    event: EventRow,
    after: Record<string, unknown>,
  ): Promise<void> {
    await this.audit.record(
      {
        actorId,
        action,
        entityType: EVENT_ENTITY_TYPES.event,
        entityId: event.id,
        before: null,
        after,
      },
      manager,
    );
  }
}

function toWire(
  row: EventCohostRow,
  named: ReadonlyMap<string, string>,
  viewerId: string,
): EventCohost {
  if (row.status !== 'pending' && row.status !== 'accepted') {
    throw new Error(`co-host ${row.eventId}/${row.userId} is ${row.status}, not live`);
  }
  return {
    userId: row.userId,
    displayName: (named.get(row.userId) ?? UNNAMED_COHOST).slice(0, 120),
    status: row.status,
    invitedAt: row.invitedAt.toISOString(),
    answeredAt: row.answeredAt?.toISOString() ?? null,
    self: row.userId === viewerId,
  };
}

function notFound(): EventRejectedError {
  return new EventRejectedError('not_found', 'No such event.');
}

function creatorOnly(): EventRejectedError {
  return new EventRejectedError('not_permitted', 'Only the creator can change who co-hosts.');
}
