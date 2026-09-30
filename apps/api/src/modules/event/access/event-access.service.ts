/**
 * Who may see an event, and who may change it (`EVT-2`, `EVT-3`).
 *
 * Every route, the media owner and the content subject ask the same two
 * questions. Answering them in one place is the P42 lesson from
 * `GroupViewerService`: four surfaces each deciding what "private" means is four
 * opinions, and the one that drifts is the one that leaks.
 *
 * ## Who may change an event
 *
 * **The organizer**, always. **For a group event, anybody holding
 * `permission.event.edit` at the group** as well: feature map §10 gives
 * Co-Organizers, Assistant Organizers and Event Organizers events, so an event
 * whose organizer went quiet is still somebody's to run. A host is *not* an
 * editor; a host runs the day (`permission.event.host`), and P48 gives them the
 * attendee list.
 *
 * **An official community event is the community team's** (P88c): anybody
 * holding `permission.community.manage` may change it, and nobody else — not
 * even the staff member who created it, once they no longer hold the
 * permission. Everything that asks "editor?" follows from this one answer: the
 * edit routes, the RSVP consoles and the door (`EVENT_RSVPS.roleOf`), and so
 * the event's broadcasts — which is what §38's "platform broadcasts" are
 * (`OfficialEventRules`, ADR-114).
 *
 * ## Who may see an event
 *
 * | status | who |
 * |---|---|
 * | `draft` | whoever may change it, and its hosts |
 * | `published`, `cancelled`, `archived` | everybody — unless the group is private, not approved, or the kind is never public |
 *
 * A published event in a **private** group is visible to the group's active
 * members and to its editors, and a 404 to everyone else. An event in a group
 * that is no longer approved (closed, suspended, deleted) is visible only to its
 * editors: the group's suspension is a Trust & Safety decision, and its events
 * staying live would be the decision not taking effect.
 *
 * A **network event** (P100b, ADR-136) is its network's: an admin of the
 * network edits it while the network is approved (`permission.event.edit` at
 * the network), and it is seen by the private-group rule **per participating
 * group** — anybody when one of them is public; when all are private, whoever
 * one of them admits to its own events (its active members and its editors);
 * nobody else while the network is not approved (`NetworkEventRules`,
 * `networkEventAudience`).
 *
 * A **Date Event** and an **Elite-only event** are visible to their organizer,
 * hosts and participants only. They are never in the directory
 * (`UNINDEXED_EVENT_TYPES`), and an id somebody guessed must not be a page.
 *
 * Every "no" is a 404, never a 403, so an id cannot be used to find out what
 * exists.
 */

import { Inject, Injectable } from '@nestjs/common';
import { UNINDEXED_EVENT_TYPES } from '@jeiger/contracts';

import { RbacService } from '../../config/rbac/rbac.service.js';
import { GROUP_EVENTS, type GroupEventsPort } from '../../group/group-events.port.js';
import type { EventRow } from '../entities/event.entity.js';
import { EventRejectedError } from '../event-errors.js';
import { EventStore } from '../event.store.js';
import { isNetworkEvent, NetworkEventRules } from '../network/network-event-rules.js';
import {
  COMMUNITY_MANAGE_PERMISSION,
  OFFICIAL_EVENT_TYPE,
} from '../official/official-event-rules.js';

/** The permission that lets a group's organizers run its events. */
export const EVENT_EDIT_PERMISSION = 'permission.event.edit';

@Injectable()
export class EventAccess {
  constructor(
    private readonly store: EventStore,
    private readonly rbac: RbacService,
    @Inject(GROUP_EVENTS) private readonly groups: GroupEventsPort,
    private readonly networks: NetworkEventRules,
  ) {}

  /** The event, if it exists. A 404 otherwise. */
  async load(eventId: string): Promise<EventRow> {
    const row = await this.store.findById(eventId);
    if (row === undefined) throw new EventRejectedError('not_found', 'No such event.');
    return row;
  }

  /** May this account change this event? */
  async canEdit(userId: string, event: EventRow): Promise<boolean> {
    if (event.type === OFFICIAL_EVENT_TYPE) {
      return this.rbac.can(userId, COMMUNITY_MANAGE_PERMISSION);
    }
    if (event.organizerUserId === userId) return true;
    if (isNetworkEvent(event)) return this.networks.mayEdit(userId, event);
    if (event.groupId === null) return false;
    return this.rbac.can(userId, EVENT_EDIT_PERMISSION, event.groupId);
  }

  /** The event, if this account may change it. A 404 otherwise — see the header. */
  async loadEditable(userId: string, eventId: string): Promise<EventRow> {
    const event = await this.load(eventId);
    if (!(await this.canEdit(userId, event))) {
      throw new EventRejectedError('not_found', 'No such event.');
    }
    return event;
  }

  /** May this viewer (or an anonymous one) see this event at all? */
  async canView(userId: string | null, event: EventRow): Promise<boolean> {
    if (userId !== null && (await this.canEdit(userId, event))) return true;
    if (userId !== null && (await this.store.isHost(event.id, userId))) return true;

    if (event.status === 'draft') return false;

    if (UNINDEXED_EVENT_TYPES.includes(event.type)) {
      if (userId === null) return false;
      const participants = await this.store.participantsFor(event.id);
      return participants.some((participant) => participant.userId === userId);
    }

    if (isNetworkEvent(event)) return this.networks.mayView(userId, event);

    if (event.groupId === null) return true;

    const group = await this.groups.contextFor(event.groupId);
    if (group === undefined || group.status !== 'approved') return false;
    if (group.visibility === 'public') return true;
    return userId !== null && (await this.groups.isActiveMember(event.groupId, userId));
  }

  /** The event, if this viewer may see it. A 404 otherwise. */
  async loadVisible(userId: string | null, eventId: string): Promise<EventRow> {
    const event = await this.load(eventId);
    if (!(await this.canView(userId, event))) {
      throw new EventRejectedError('not_found', 'No such event.');
    }
    return event;
  }
}
