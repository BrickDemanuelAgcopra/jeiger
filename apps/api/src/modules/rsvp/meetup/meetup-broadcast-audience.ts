/**
 * A Meetup's guests as broadcast audiences (TASK-174 · `NOT-4`; PRD §12
 * q1281). `EventBroadcastAudience` asks here first; for anything that is not
 * a Meetup with `meetup_rsvp` and `meetup_blasts` on, it answers `null` and
 * the RSVP audiences P88a defined apply unchanged.
 *
 * | audience | who |
 * |---|---|
 * | `going` | Going and Approved guests, and accepted cost-share participants |
 * | `maybe` | Maybe |
 * | `declined` | Can't Go, guests and participants |
 * | `invited` | Invited, Sent and SendError — not answered yet — and participants still talking |
 * | `attendees` | `going` and `maybe` |
 * | `waitlist` | the guests waiting for a place |
 *
 * An account is one key (`a:<userId>`), an emailed guest another
 * (`g:<guestId>`), so one keyset pages both; the page splits them back into
 * account ids and contacts. A contact carries the bare `/events/<id>` link,
 * never their invitation link (q1281).
 */

import { Inject, Injectable } from '@nestjs/common';
import type { MeetupGuestStatus } from '@jeiger/contracts';

import { ConfigStore } from '../../config/config-store.service.js';
import {
  EVENT_MEETUP_PARTICIPANTS,
  EVENT_RSVPS,
  type EventMeetupParticipantsPort,
  type EventRsvpsPort,
  type MeetupParticipantGuest,
} from '../../event/rsvps/event-rsvps.port.js';
import { FlagsService } from '../../flags/flags.service.js';
import { CONTACT_VAULT, type ContactVault } from '../../identity/crypto/contact-vault.port.js';
import type {
  BroadcastAudiencePage,
  BroadcastContact,
  BroadcastRuleAudience,
  BroadcastSubjectRules,
} from '../../notification/broadcasts/broadcast-audience.registry.js';
import { UNANSWERED } from './meetup-guest.service.js';
import type { MeetupGuestRow } from './meetup-guest.entity.js';
import { MeetupGuestStore } from './meetup-guest.store.js';

const GUEST_STATUSES: Readonly<
  Partial<Record<BroadcastRuleAudience, readonly MeetupGuestStatus[]>>
> = {
  going: ['going', 'approved'],
  maybe: ['maybe'],
  declined: ['declined'],
  invited: ['invited', 'sent', 'send_error'],
  attendees: ['going', 'approved', 'maybe'],
  waitlist: ['waitlist'],
};

const PARTICIPANT_STATUSES: Readonly<
  Partial<Record<BroadcastRuleAudience, readonly MeetupParticipantGuest['status'][]>>
> = {
  going: ['going'],
  declined: ['declined'],
  invited: ['invited', 'sent'],
  attendees: ['going'],
};

interface Member {
  readonly key: string;
  readonly userId?: string;
  readonly row?: MeetupGuestRow;
  readonly status: string;
}

@Injectable()
export class MeetupBroadcastAudience {
  constructor(
    @Inject(EVENT_RSVPS) private readonly events: EventRsvpsPort,
    @Inject(EVENT_MEETUP_PARTICIPANTS) private readonly participants: EventMeetupParticipantsPort,
    private readonly guests: MeetupGuestStore,
    private readonly flags: FlagsService,
    private readonly config: ConfigStore,
    @Inject(CONTACT_VAULT) private readonly vault: ContactVault,
  ) {}

  /** Whether this event's audiences are its Meetup guests. */
  async applies(eventId: string): Promise<boolean> {
    const facts = await this.events.factsFor(eventId);
    if (facts === undefined || facts.type !== 'meetup') return false;
    const [rsvp, blasts] = await Promise.all([
      this.flags.isOn('meetup_rsvp'),
      this.flags.isOn('meetup_blasts'),
    ]);
    return rsvp && blasts;
  }

  async count(eventId: string, audience: BroadcastRuleAudience): Promise<number> {
    return (await this.members(eventId, audience)).length;
  }

  async page(
    eventId: string,
    audience: BroadcastRuleAudience,
    cursor: string | null,
    limit: number,
  ): Promise<BroadcastAudiencePage> {
    const all = await this.members(eventId, audience);
    const start = cursor === null ? 0 : all.findIndex((member) => member.key > cursor);
    const slice = start === -1 ? [] : all.slice(start, start + limit);
    const link = new URL(
      `/events/${encodeURIComponent(eventId)}`,
      await this.config.get('notification.web_base_url', {}),
    ).toString();
    const contacts: BroadcastContact[] = [];
    const userIds: string[] = [];
    for (const member of slice) {
      if (member.userId !== undefined) userIds.push(member.userId);
      else if (member.row?.emailEncrypted != null) {
        contacts.push({
          key: member.row.id,
          email: this.vault.open('event_guests.email', member.row.emailEncrypted),
          displayName: member.row.name,
          link,
        });
      }
    }
    const last = slice.at(-1);
    return {
      userIds,
      contacts,
      nextCursor: slice.length < limit || last === undefined ? null : last.key,
    };
  }

  /** Which of these accounts are a guest or participant of this Meetup. */
  async among(eventId: string, userIds: readonly string[]): Promise<ReadonlySet<string>> {
    const wanted = new Set(userIds);
    const everyone = await this.members(eventId, 'attendees', true);
    return new Set(
      everyone.flatMap((member) =>
        member.userId !== undefined && wanted.has(member.userId) ? [member.userId] : [],
      ),
    );
  }

  /** Each account's status on the guest list, for the export. */
  async statusesOf(
    eventId: string,
    userIds: readonly string[],
  ): Promise<ReadonlyMap<string, string>> {
    const wanted = new Set(userIds);
    const everyone = await this.members(eventId, 'attendees', true);
    return new Map(
      everyone.flatMap((member) =>
        member.userId !== undefined && wanted.has(member.userId)
          ? [[member.userId, member.status] as const]
          : [],
      ),
    );
  }

  /** q1281: the plan key, the lifetime cap, and the unanswered guard. */
  async rules(eventId: string): Promise<BroadcastSubjectRules> {
    const [maxEver, unansweredMax, rows, mirrored] = await Promise.all([
      this.config.get('broadcast.event_blasts_max'),
      this.config.get('broadcast.event_blast_unanswered_max'),
      this.guests.guestsOf(eventId),
      this.participants.meetupParticipants(eventId),
    ]);
    const unanswered =
      rows.filter((row) => UNANSWERED.has(row.status)).length +
      mirrored.filter((guest) => guest.status === 'invited' || guest.status === 'sent').length;
    return {
      capability: 'event.blast',
      maxEver,
      unanswered: { count: unanswered, max: unansweredMax },
    };
  }

  /**
   * Everybody in an audience, sorted by key. `everyone` reads every guest and
   * participant whatever their status (the custom population).
   */
  private async members(
    eventId: string,
    audience: BroadcastRuleAudience,
    everyone = false,
  ): Promise<Member[]> {
    const guestStatuses = new Set<string>(GUEST_STATUSES[audience] ?? []);
    const participantStatuses = new Set<string>(PARTICIPANT_STATUSES[audience] ?? []);
    const [rows, mirrored] = await Promise.all([
      this.guests.guestsOf(eventId),
      this.participants.meetupParticipants(eventId),
    ]);
    const byKey = new Map<string, Member>();
    for (const guest of mirrored) {
      if (guest.userId === null) continue;
      if (!everyone && !participantStatuses.has(guest.status)) continue;
      byKey.set(`a:${guest.userId}`, {
        key: `a:${guest.userId}`,
        userId: guest.userId,
        status: guest.status,
      });
    }
    for (const row of rows) {
      if (!everyone && !guestStatuses.has(row.status)) continue;
      if (row.userId !== null) {
        byKey.set(`a:${row.userId}`, {
          key: `a:${row.userId}`,
          userId: row.userId,
          status: row.status,
        });
      } else if (row.emailEncrypted !== null) {
        byKey.set(`g:${row.id}`, { key: `g:${row.id}`, row, status: row.status });
      }
    }
    return [...byKey.values()].toSorted((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  }
}
