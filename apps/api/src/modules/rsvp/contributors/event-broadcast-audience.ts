/**
 * The `event` subject of organizer broadcasts (P88a · `NOT-1`; ADR-112).
 *
 * §32 names "attendees, RSVP yes/maybe/waitlist". Four rule audiences:
 *
 * | audience | who |
 * |---|---|
 * | `attendees` | the attendee list P48 defines — Going **or** Maybe (`LISTED_RSVP_STATUSES`), the same people Instant Match and the door treat as "on the list" |
 * | `going` | Going only (§32's "yes") |
 * | `maybe` | Maybe only |
 * | `waitlist` | the live queue — `waiting` or `offered` (`ACTIVE_EVENT_WAITLIST_STATUSES`) |
 *
 * A custom segment is drawn from the union of the attendee list and the live
 * queue: anybody a rule audience could have named. A draft has nobody to
 * reach, so only a published, cancelled or archived event can be addressed —
 * and a cancelled one deliberately can, because "where the refunds are" is
 * exactly what its organizer needs to tell people.
 *
 * Who may broadcast is `EVENT_RSVPS.roleOf`: the organizer and anybody holding
 * `permission.event.edit` at its group (`editor`), and an Event Host
 * (`host` — §10's "on-the-day messages"). On an **official** event the editor
 * is every holder of `permission.community.manage` (P88c), which is all §38's
 * "platform broadcasts" are (PRD §12 q700) — and such a broadcast goes out
 * under the platform's name rather than the staff member's (`sentAs`, P88f,
 * q703). The export's columns are what the organizer's attendee list already
 * shows: status, guests, when they answered, and whether they were checked in.
 *
 * **A Meetup** (TASK-174 · `NOT-4`, q1281), while `meetup_rsvp` and
 * `meetup_blasts` are on, is addressed through its guests instead
 * (`MeetupBroadcastAudience`): the same audience names read from
 * `event_guests` and the mirrored participants, plus `declined` and
 * `invited`; emailed guests come back as contacts; and its rules — the
 * `event.blast` key, `broadcast.event_blasts_max`, the unanswered guard — ride
 * along as `subjectRules`. `declined` and `invited` name nobody on any other
 * event.
 */

import { Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import { LISTED_RSVP_STATUSES, isOfficialEventType, type RsvpStatus } from '@jeiger/contracts';

import { EVENT_RSVPS, type EventRsvpsPort } from '../../event/rsvps/event-rsvps.port.js';
import {
  BroadcastAudienceRegistry,
  type BroadcastAudiencePage,
  type BroadcastAudienceSource,
  type BroadcastRuleAudience,
  type BroadcastSubjectDescription,
  type BroadcastSubjectRules,
} from '../../notification/broadcasts/broadcast-audience.registry.js';
import { MeetupBroadcastAudience } from '../meetup/meetup-broadcast-audience.js';
import { RsvpStore } from '../rsvp.store.js';

/** The RSVP statuses each RSVP audience reads. `waitlist` reads the queue instead. */
const RSVP_AUDIENCE_STATUSES: Readonly<
  Partial<Record<BroadcastRuleAudience, readonly RsvpStatus[]>>
> = {
  attendees: LISTED_RSVP_STATUSES,
  going: ['going'],
  maybe: ['maybe'],
};

/** TASK-174: audiences only a Meetup's guest list answers. */
const MEETUP_ONLY: ReadonlySet<BroadcastRuleAudience> = new Set(['declined', 'invited']);

/** What a recipient calls an event whose organizer never gave it a title. */
const UNTITLED_EVENT = 'An event';

@Injectable()
export class EventBroadcastAudience implements BroadcastAudienceSource, OnModuleInit {
  readonly subjectType = 'event' as const;
  readonly exportColumns = ['status', 'guests', 'responded_at', 'attendance'] as const;

  constructor(
    private readonly registry: BroadcastAudienceRegistry,
    private readonly store: RsvpStore,
    @Inject(EVENT_RSVPS) private readonly events: EventRsvpsPort,
    private readonly meetup: MeetupBroadcastAudience,
  ) {}

  onModuleInit(): void {
    this.registry.register(this);
  }

  async describe(eventId: string): Promise<BroadcastSubjectDescription | null> {
    const facts = await this.events.factsFor(eventId);
    if (facts === undefined || facts.status === 'draft') return null;
    const name = facts.title ?? UNTITLED_EVENT;
    // An official event's broadcast is the platform's, not the Community
    // Manager's who pressed Send (P88f, PRD §12 q703).
    return isOfficialEventType(facts.type) ? { name, sentAs: 'platform' } : { name };
  }

  async mayBroadcast(userId: string, eventId: string): Promise<boolean> {
    const role = await this.events.roleOf(userId, eventId);
    return role === 'editor' || role === 'host';
  }

  async count(eventId: string, audience: BroadcastRuleAudience): Promise<number> {
    if (await this.meetup.applies(eventId)) return this.meetup.count(eventId, audience);
    if (MEETUP_ONLY.has(audience)) return 0;
    if (audience === 'waitlist') return this.store.activeWaitlistCount(eventId);
    return this.store.rsvpCountWith(eventId, this.statusesOf(audience));
  }

  async page(
    eventId: string,
    audience: BroadcastRuleAudience,
    cursor: string | null,
    limit: number,
  ): Promise<BroadcastAudiencePage> {
    if (await this.meetup.applies(eventId)) {
      return this.meetup.page(eventId, audience, cursor, limit);
    }
    if (MEETUP_ONLY.has(audience)) return { userIds: [], nextCursor: null };
    const userIds =
      audience === 'waitlist'
        ? await this.store.activeWaitlistPage(eventId, cursor, limit)
        : await this.store.rsvpPageWith(eventId, this.statusesOf(audience), cursor, limit);
    return {
      userIds,
      nextCursor: userIds.length < limit ? null : (userIds.at(-1) ?? null),
    };
  }

  async among(eventId: string, userIds: readonly string[]): Promise<ReadonlySet<string>> {
    if (await this.meetup.applies(eventId)) return this.meetup.among(eventId, userIds);
    const rows = await this.store.broadcastFactsAmong(eventId, userIds);
    return new Set(rows.map((row) => row.userId));
  }

  async exportCells(
    eventId: string,
    userIds: readonly string[],
  ): Promise<ReadonlyMap<string, readonly (string | number | null)[]>> {
    if (await this.meetup.applies(eventId)) {
      const statuses = await this.meetup.statusesOf(eventId, userIds);
      return new Map([...statuses].map(([userId, status]) => [userId, [status, null, null, null]]));
    }
    const rows = await this.store.broadcastFactsAmong(eventId, userIds);
    return new Map(
      rows.map((row) => [
        row.userId,
        [row.status, row.guests, row.respondedAt.toISOString(), row.attendance],
      ]),
    );
  }

  /** TASK-174: a Meetup's own rules; none for any other event. */
  async subjectRules(eventId: string): Promise<BroadcastSubjectRules | null> {
    return (await this.meetup.applies(eventId)) ? this.meetup.rules(eventId) : null;
  }

  private statusesOf(audience: BroadcastRuleAudience): readonly RsvpStatus[] {
    const statuses = RSVP_AUDIENCE_STATUSES[audience];
    // The service never asks an event for a group audience; a caller that did is a bug.
    if (statuses === undefined) throw new Error(`An event has no "${audience}" audience.`);
    return statuses;
  }
}
