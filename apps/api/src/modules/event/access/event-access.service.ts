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
 * attendee list. **An accepted co-host of a Meetup Event** (TASK-171 ·
 * `EVT-14`) is an editor while `meetup_cohosts` is on; a pending one is not.
 * What only the creator may do — the co-host list, the hand-over, deleting a
 * draft — is `isCreator`, not this.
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
 * | `draft` | whoever may change it, its hosts, and (TASK-171) whoever was asked to co-host it |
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

import { Inject, Injectable, Optional } from '@nestjs/common';
import { UNINDEXED_EVENT_TYPES } from '@jeiger/contracts';

import { RbacService } from '../../config/rbac/rbac.service.js';
import { FlagsService } from '../../flags/flags.service.js';
import { EventCohostStore } from '../cohosts/event-cohost.store.js';
import { GROUP_EVENTS, type GroupEventsPort } from '../../group/group-events.port.js';
import type { EventRow } from '../entities/event.entity.js';
import { EventRejectedError } from '../event-errors.js';
import { EventStore } from '../event.store.js';
import { isNetworkEvent, NetworkEventRules } from '../network/network-event-rules.js';
import { EventVisibilityStore } from '../visibility/event-visibility.store.js';
import { EventGuestListRegistry } from './event-guest-list.registry.js';
import type { AddressViewer } from './meetup-address-gate.registry.js';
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
    private readonly cohosts: EventCohostStore,
    private readonly flags: FlagsService,
    // TASK-258b: optional so a hand-built access (the unit suites) reads every event as public.
    @Optional() private readonly visibility?: EventVisibilityStore,
    @Optional() private readonly guestList?: EventGuestListRegistry,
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
    if (await this.isAcceptedCohost(userId, event)) return true;
    if (isNetworkEvent(event)) return this.networks.mayEdit(userId, event);
    if (event.groupId === null) return false;
    return this.rbac.can(userId, EVENT_EDIT_PERMISSION, event.groupId);
  }

  /** The creator — the organizer of record — and nobody else, whatever `canEdit` says. */
  isCreator(userId: string, event: EventRow): boolean {
    return event.organizerUserId === userId;
  }

  /**
   * TASK-171: may this account edit the event **only** because it co-hosts it?
   * What stays the creator's (deleting a draft) is refused to exactly them —
   * a group's event editors keep what they had.
   */
  async editsOnlyAsCohost(userId: string, event: EventRow): Promise<boolean> {
    if (event.organizerUserId === userId) return false;
    if (!(await this.isAcceptedCohost(userId, event))) return false;
    if (event.type === OFFICIAL_EVENT_TYPE) return false;
    if (isNetworkEvent(event)) return !(await this.networks.mayEdit(userId, event));
    if (event.groupId === null) return true;
    return !(await this.rbac.can(userId, EVENT_EDIT_PERMISSION, event.groupId));
  }

  /** TASK-171: a pending or accepted co-host of a Meetup Event, while co-hosts are on. */
  private async isLiveCohost(userId: string, event: EventRow): Promise<boolean> {
    if (event.type !== 'meetup') return false;
    if (!(await this.cohosts.isLive(event.id, userId))) return false;
    return this.flags.isOn('meetup_cohosts');
  }

  /** TASK-171: an accepted co-host of a Meetup Event, while co-hosts are on. */
  private async isAcceptedCohost(userId: string, event: EventRow): Promise<boolean> {
    if (event.type !== 'meetup') return false;
    if (!(await this.cohosts.isAccepted(event.id, userId))) return false;
    return this.flags.isOn('meetup_cohosts');
  }

  /** The event, if this account may change it. A 404 otherwise — see the header. */
  async loadEditable(userId: string, eventId: string): Promise<EventRow> {
    const event = await this.load(eventId);
    if (!(await this.canEdit(userId, event))) {
      throw new EventRejectedError('not_found', 'No such event.');
    }
    return event;
  }

  /**
   * May this viewer (or an anonymous one) see this event at all? `pass` is a
   * Meetup visitor's guest pass, which opens a private event to a guest on its
   * list (TASK-258b).
   */
  async canView(userId: string | null, event: EventRow, pass?: string | null): Promise<boolean> {
    if (userId !== null && (await this.canEdit(userId, event))) return true;
    if (userId !== null && (await this.store.isHost(event.id, userId))) return true;
    // TASK-171: somebody asked to co-host sees what they are deciding about.
    if (userId !== null && (await this.isLiveCohost(userId, event))) return true;

    if (event.status === 'draft') return false;

    // TASK-258b · `EVT-24`: a private event is its participants' and its guests'.
    if (this.visibility !== undefined && (await this.visibility.of(event.id)) === 'private') {
      return this.onPrivateList(userId, event, pass ?? null);
    }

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

  /** A participant of the event, or a guest on its list (by account or by pass). */
  private async onPrivateList(
    userId: string | null,
    event: EventRow,
    pass: string | null,
  ): Promise<boolean> {
    if (userId !== null) {
      const participants = await this.store.participantsFor(event.id);
      if (participants.some((participant) => participant.userId === userId)) return true;
    }
    const viewer: AddressViewer =
      userId !== null
        ? { kind: 'user', userId }
        : pass !== null && pass.length > 0
          ? { kind: 'pass', pass }
          : null;
    return (await this.guestList?.includes(event.id, viewer)) ?? false;
  }

  /** The event, if this viewer may see it. A 404 otherwise. */
  async loadVisible(
    userId: string | null,
    eventId: string,
    pass?: string | null,
  ): Promise<EventRow> {
    const event = await this.load(eventId);
    if (!(await this.canView(userId, event, pass))) {
      throw new EventRejectedError('not_found', 'No such event.');
    }
    return event;
  }
}
