/**
 * A Meetup's hosts invite people by email (TASK-174 · `NOT-3`; PRD §12
 * q1277–q1279; PDD §8.13).
 *
 * - **Preview** reads typed lines or one CSV/XLSX file into guests and
 *   per-line problems, adds what only the database knows (`already_invited`,
 *   `over_limit`), and stores nothing.
 * - **Invite** checks the rows it is given again — never the preview's word —
 *   counts them against `event.email_invites_max` (per event) and
 *   `event.participant_invites_per_day` (per host, `EVENT_INVITE_QUOTA`), and
 *   creates each guest under the event lock: source `email`, status Invited,
 *   an invitation link whose token is the guest's pass (only its SHA-256
 *   matches; the token is sealed for "copy their link" and the reminders).
 *   **After** the commit each invitation is enqueued, and the guest becomes
 *   Sent — or SendError when the enqueue threw (q242: no longer log-only).
 * - **Resend** enqueues the same link again; **link** shows it; **new link**
 *   replaces it, ending the old one.
 *
 * Hosts only (`roleOf` = editor: the creator or a co-host). Open while the
 * event is a Meetup and both `meetup_rsvp` and `meetup_guest_import` are on;
 * sending needs the Meetup published, because its page is what the link opens.
 */

import { randomBytes } from 'node:crypto';

import { Inject, Injectable, Logger } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import {
  guestsFromRecords,
  recordsFromText,
  type GuestImportPreview,
  type GuestImportProblem,
  type GuestInviteRow,
  type MeetupInvitationsResult,
  type MeetupInviteLink,
} from '@jeiger/contracts';
import { DataSource } from 'typeorm';

import { AuditService } from '../../config/audit.service.js';
import { ConfigStore } from '../../config/config-store.service.js';
import {
  EVENT_INVITE_QUOTA,
  EVENT_RSVPS,
  type EventInviteQuotaPort,
  type EventRsvpFacts,
  type EventRsvpsPort,
} from '../../event/rsvps/event-rsvps.port.js';
import { FlagsService } from '../../flags/flags.service.js';
import { CONTACT_VAULT, type ContactVault } from '../../identity/crypto/contact-vault.port.js';
import {
  CREDENTIAL_VAULT,
  type CredentialVault,
} from '../../identity/crypto/credential-vault.port.js';
import { NotificationsService } from '../../notification/notifications.service.js';
import {
  PROFILE_NAMES,
  type ProfileNameLookup,
} from '../../profile/directory/profile-names.port.js';
import { RsvpRejectedError } from '../rsvp-errors.js';
import { RsvpStore } from '../rsvp.store.js';
import { readGuestFile } from './guest-import-file.js';
import { hashPass, UNANSWERED } from './meetup-guest.service.js';
import type { MeetupGuestRow } from './meetup-guest.entity.js';
import { MeetupGuestStore } from './meetup-guest.store.js';

export const MEETUP_INVITATION_TEMPLATE = 'events.meetup_invitation';

export const MEETUP_INVITATION_AUDIT_ACTIONS = {
  invite: 'rsvp.meetup_guest.invite',
  newLink: 'rsvp.meetup_guest.new_link',
} as const;

/** An XLSX may unpack to this many times the file's own limit (q1278). */
const UNPACK_FACTOR = 8;
const MS_PER_DAY = 86_400_000;
const MS_PER_MINUTE = 60_000;

export type GuestImportInput =
  | { readonly kind: 'text'; readonly text: string }
  | { readonly kind: 'file'; readonly buffer: Buffer };

/** The invitation link: `/events/<id>/rsvp?t=<token>` on the web's own origin. */
export function inviteUrlFor(webBaseUrl: string, eventId: string, token: string): string {
  const url = new URL(`/events/${encodeURIComponent(eventId)}/rsvp`, webBaseUrl);
  url.searchParams.set('t', token);
  return url.toString();
}

/** The start as a guest reads it: in the event's own zone, named. */
export function startsAtText(event: Pick<EventRsvpFacts, 'startsAt' | 'timezone'>): string {
  if (event.startsAt === null) return 'Date to be confirmed';
  const zone = event.timezone ?? 'UTC';
  const text = new Intl.DateTimeFormat('en', {
    dateStyle: 'full',
    timeStyle: 'short',
    timeZone: zone,
  }).format(event.startsAt);
  return `${text} (${zone})`;
}

@Injectable()
export class MeetupInvitationService {
  private readonly logger = new Logger(MeetupInvitationService.name);

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly rsvps: RsvpStore,
    private readonly guests: MeetupGuestStore,
    @Inject(EVENT_RSVPS) private readonly events: EventRsvpsPort,
    @Inject(EVENT_INVITE_QUOTA) private readonly quota: EventInviteQuotaPort,
    private readonly flags: FlagsService,
    private readonly config: ConfigStore,
    private readonly audit: AuditService,
    private readonly notifications: NotificationsService,
    @Inject(CONTACT_VAULT) private readonly vault: ContactVault,
    @Inject(CREDENTIAL_VAULT) private readonly credentials: CredentialVault,
    @Inject(PROFILE_NAMES) private readonly names: ProfileNameLookup,
  ) {}

  /* ---------------------------------------------------------------- preview */

  async preview(
    userId: string,
    eventId: string,
    input: GuestImportInput,
  ): Promise<GuestImportPreview> {
    const event = await this.hostEvent(userId, eventId);
    const max = await this.config.get('event.email_invites_max');
    let records: readonly (readonly string[])[];
    let lines: readonly number[] | undefined;
    if (input.kind === 'text') {
      ({ records, lines } = recordsFromText(input.text));
    } else {
      const maxBytes = await this.config.get('event.guest_import_max_bytes');
      if (input.buffer.length > maxBytes) {
        return refusedFile(
          `The file is larger than ${String(Math.floor(maxBytes / 1024))} KB.`,
          await this.remaining(event, max),
        );
      }
      const read = await readGuestFile(input.buffer, maxBytes * UNPACK_FACTOR);
      if (!read.ok) return refusedFile(read.message, await this.remaining(event, max));
      records = read.records;
    }
    const parsed = guestsFromRecords(records, lines);
    const known = await this.knownIndexes(eventId);
    const remaining = await this.remaining(event, max);
    const rows: GuestImportPreview['rows'] = [];
    const problems: GuestImportProblem[] = [...parsed.problems];
    for (const row of parsed.rows) {
      if (known.has(this.vault.seal('event_guests.email', row.email).index)) {
        problems.push({
          line: row.line,
          code: 'already_invited',
          message: `${row.email} is already on the guest list.`,
        });
      } else if (rows.length >= remaining) {
        problems.push({
          line: row.line,
          code: 'over_limit',
          message: `This Meetup can invite ${String(max)} people by email; line ${String(row.line)} is past that.`,
        });
      } else {
        rows.push(row);
      }
    }
    problems.sort((a, b) => a.line - b.line);
    return { rows, problems, remaining };
  }

  /* ----------------------------------------------------------------- invite */

  async invite(
    userId: string,
    eventId: string,
    input: readonly GuestInviteRow[],
  ): Promise<MeetupInvitationsResult> {
    const event = await this.hostEvent(userId, eventId);
    return this.sendInvitations(userId, event, input, null);
  }

  /**
   * TASK-260 (q1486, Partiful's "guests can invite mutuals"): a guest who is
   * going invites friends by email, when the party allows it, up to its cap
   * per guest (`EVENT_RSVPS.guestInviteCap`). The same rules and the same
   * per-event and daily limits as the hosts' invitations; the rows record the
   * guest as who invited them.
   */
  async inviteAsGuest(
    userId: string,
    eventId: string,
    input: readonly GuestInviteRow[],
  ): Promise<MeetupInvitationsResult> {
    const event = await this.events.factsFor(eventId);
    if (event === undefined || event.type !== 'meetup') throw notFound();
    const [rsvp, importing] = await Promise.all([
      this.flags.isOn('meetup_rsvp'),
      this.flags.isOn('meetup_guest_import'),
    ]);
    if (!rsvp || !importing) throw notFound();
    const cap = (await this.events.guestInviteCap?.(eventId)) ?? 0;
    const me = await this.guests.byUser(eventId, userId);
    if (cap <= 0 || me === undefined || (me.status !== 'going' && me.status !== 'approved')) {
      throw notFound();
    }
    return this.sendInvitations(userId, event, input, cap);
  }

  private async sendInvitations(
    userId: string,
    event: EventRsvpFacts,
    input: readonly GuestInviteRow[],
    guestCap: number | null,
  ): Promise<MeetupInvitationsResult> {
    const eventId = event.eventId;
    if (event.status !== 'published') {
      throw new RsvpRejectedError(
        'invalid',
        'Publish the Meetup first: the invitation opens its page.',
        {
          field: 'rows',
        },
      );
    }
    const max = await this.config.get('event.email_invites_max');
    // The second check: the same rules as the preview, on what was sent.
    const parsed = guestsFromRecords(input.map((row) => [row.name, row.email]));
    const problems: GuestImportProblem[] = [...parsed.problems];

    const created = await this.dataSource.transaction(async (manager) => {
      await this.rsvps.lockEvent(eventId, manager);
      const existing = await this.guests.guestsOf(eventId, manager);
      const known = new Set(
        existing.flatMap((row) => (row.emailIndex === null ? [] : [row.emailIndex])),
      );
      const emailed = existing.filter((row) => row.source === 'email').length;
      // TASK-260: a guest's own invitations, against the party's cap per guest.
      const mine = existing.filter((row) => row.invitedBy === userId).length;
      const fresh: { row: (typeof parsed.rows)[number]; index: string; envelope: Buffer }[] = [];
      for (const row of parsed.rows) {
        const sealed = this.vault.seal('event_guests.email', row.email);
        if (known.has(sealed.index)) {
          problems.push({
            line: row.line,
            code: 'already_invited',
            message: `${row.email} is already on the guest list.`,
          });
          continue;
        }
        if (guestCap !== null && mine + fresh.length >= guestCap) {
          problems.push({
            line: row.line,
            code: 'over_limit',
            message: `Each guest can invite ${String(guestCap)} people to this party.`,
          });
          continue;
        }
        if (emailed + fresh.length >= max) {
          problems.push({
            line: row.line,
            code: 'over_limit',
            message: `This Meetup can invite ${String(max)} people by email.`,
          });
          continue;
        }
        known.add(sealed.index);
        fresh.push({ row, index: sealed.index, envelope: sealed.envelope });
      }
      if (fresh.length === 0) return [];

      const spent = await this.quota.consume(userId, fresh.length);
      if (!spent.allowed) {
        throw new RsvpRejectedError(
          'throttled',
          `You can invite ${String(spent.limit)} people a day; try again tomorrow.`,
          { retryAfterSeconds: spent.retryAfterSeconds, limit: spent.limit },
        );
      }

      const now = new Date();
      const expiresAt = await this.passExpiry(event);
      const rows: { guest: MeetupGuestRow; token: string }[] = [];
      for (const item of fresh) {
        const token = randomBytes(32).toString('base64url');
        // oxlint-disable-next-line no-await-in-loop -- one transaction, one connection
        const guest = await this.guests.insert(
          {
            eventId,
            userId: null,
            name: item.row.name,
            emailEncrypted: item.envelope,
            emailIndex: item.index,
            status: 'invited',
            plusOnes: 0,
            plusOneNames: [],
            answers: [],
            firstRsvpAt: now,
            answeredAt: now,
            approvedBy: null,
            passHash: hashPass(token),
            passExpiresAt: expiresAt,
            source: 'email',
            invitedBy: userId,
            invitedAt: now,
            inviteTokenEncrypted: this.credentials.seal('event_guests.invite_token', token),
            lastSentAt: null,
          },
          manager,
        );
        rows.push({ guest, token });
      }
      await this.audit.record(
        {
          actorId: userId,
          action: MEETUP_INVITATION_AUDIT_ACTIONS.invite,
          entityType: 'event',
          entityId: eventId,
          before: null,
          after: { invited: rows.length, guestIds: rows.map((row) => row.guest.id) },
        },
        manager,
      );
      return rows;
    });

    // After the commit: a rolled-back invite never sends.
    let sent = 0;
    let sendErrors = 0;
    for (const { guest, token } of created) {
      // oxlint-disable-next-line no-await-in-loop -- each enqueue is one Redis round trip
      if (await this.send(event, userId, guest, token)) sent += 1;
      else sendErrors += 1;
    }
    problems.sort((a, b) => a.line - b.line);
    return { sent, sendErrors, problems };
  }

  /* --------------------------------------------------------- one guest's link */

  /** The same link, again. */
  async resend(
    userId: string,
    eventId: string,
    guestId: string,
  ): Promise<{ readonly sent: boolean }> {
    const event = await this.hostEvent(userId, eventId);
    if (event.status !== 'published') {
      throw new RsvpRejectedError(
        'invalid',
        'Publish the Meetup first: the invitation opens its page.',
      );
    }
    const guest = await this.emailedGuest(eventId, guestId);
    if (!UNANSWERED.has(guest.status)) {
      throw new RsvpRejectedError('invalid', `${guest.name} has already answered.`);
    }
    return { sent: await this.send(event, userId, guest, this.tokenOf(guest)) };
  }

  /** "Copy their link": the link the guest was sent. */
  async link(userId: string, eventId: string, guestId: string): Promise<MeetupInviteLink> {
    await this.hostEvent(userId, eventId);
    const guest = await this.emailedGuest(eventId, guestId);
    return { url: inviteUrlFor(await this.webBaseUrl(), eventId, this.tokenOf(guest)) };
  }

  /** A new link; the old one stops working. */
  async newLink(userId: string, eventId: string, guestId: string): Promise<MeetupInviteLink> {
    const event = await this.hostEvent(userId, eventId);
    const token = randomBytes(32).toString('base64url');
    const expiresAt = await this.passExpiry(event);
    await this.dataSource.transaction(async (manager) => {
      await this.rsvps.lockEvent(eventId, manager);
      const guest = await this.guests.byId(eventId, guestId, manager);
      if (guest === undefined || guest.source !== 'email') throw notFound();
      await this.guests.update(
        guestId,
        {
          passHash: hashPass(token),
          passExpiresAt: expiresAt,
          inviteTokenEncrypted: this.credentials.seal('event_guests.invite_token', token),
        },
        manager,
      );
      await this.audit.record(
        {
          actorId: userId,
          action: MEETUP_INVITATION_AUDIT_ACTIONS.newLink,
          entityType: 'event',
          entityId: eventId,
          before: { guestId },
          after: { guestId },
        },
        manager,
      );
    });
    return { url: inviteUrlFor(await this.webBaseUrl(), eventId, token) };
  }

  /* ---------------------------------------------------------------- helpers */

  /**
   * Enqueue one invitation; the guest is Sent when it was, SendError when the
   * enqueue threw. An answer that arrived meanwhile is never overwritten.
   */
  private async send(
    event: EventRsvpFacts,
    hostId: string,
    guest: MeetupGuestRow,
    token: string,
  ): Promise<boolean> {
    const now = new Date();
    let ok = true;
    try {
      if (guest.emailEncrypted === null) throw new Error('an emailed guest without an email');
      const [webBaseUrl, hostName] = await Promise.all([
        this.webBaseUrl(),
        this.names.displayNamesOf([hostId]).then((names) => names.get(hostId) ?? 'Your host'),
      ]);
      await this.notifications.trigger({
        templateKey: MEETUP_INVITATION_TEMPLATE,
        recipients: [
          {
            email: this.vault.open('event_guests.email', guest.emailEncrypted),
            displayName: guest.name,
          },
        ],
        variables: {
          eventId: event.eventId,
          eventTitle: event.title ?? 'a Meetup',
          hostName,
          startsAt: startsAtText(event),
          inviteUrl: inviteUrlFor(webBaseUrl, event.eventId, token),
        },
        idempotencyKey: `meetup-invite:${guest.id}:${String(now.getTime())}`,
        correlationId: event.eventId,
      });
    } catch (error) {
      ok = false;
      this.logger.error(
        `could not enqueue the invitation for guest ${guest.id}: ` +
          (error instanceof Error ? error.message : 'unknown error'),
      );
    }
    await this.dataSource.transaction(async (manager) => {
      await this.rsvps.lockEvent(event.eventId, manager);
      const current = await this.guests.byId(event.eventId, guest.id, manager);
      if (current === undefined || !UNANSWERED.has(current.status)) return;
      await this.guests.update(
        guest.id,
        ok ? { status: 'sent', lastSentAt: now } : { status: 'send_error' },
        manager,
      );
    });
    return ok;
  }

  private async hostEvent(userId: string, eventId: string): Promise<EventRsvpFacts> {
    if ((await this.events.roleOf(userId, eventId)) !== 'editor') throw notFound();
    const event = await this.events.factsFor(eventId);
    if (event === undefined || event.type !== 'meetup') throw notFound();
    const [rsvp, importing] = await Promise.all([
      this.flags.isOn('meetup_rsvp'),
      this.flags.isOn('meetup_guest_import'),
    ]);
    if (!rsvp || !importing) throw notFound();
    return event;
  }

  private async emailedGuest(eventId: string, guestId: string): Promise<MeetupGuestRow> {
    const guest = await this.guests.byId(eventId, guestId);
    if (guest === undefined || guest.source !== 'email' || guest.inviteTokenEncrypted === null) {
      throw notFound();
    }
    return guest;
  }

  private tokenOf(guest: MeetupGuestRow): string {
    if (guest.inviteTokenEncrypted === null) throw notFound();
    return this.credentials.open('event_guests.invite_token', guest.inviteTokenEncrypted);
  }

  private async knownIndexes(eventId: string): Promise<ReadonlySet<string>> {
    const rows = await this.guests.guestsOf(eventId);
    return new Set(rows.flatMap((row) => (row.emailIndex === null ? [] : [row.emailIndex])));
  }

  private async remaining(event: EventRsvpFacts, max: number): Promise<number> {
    const emailed = (await this.guests.guestsOf(event.eventId)).filter(
      (row) => row.source === 'email',
    ).length;
    return Math.max(0, max - emailed);
  }

  private async webBaseUrl(): Promise<string> {
    return this.config.get('notification.web_base_url', {});
  }

  /** The guest pass rule (q1275): good until `rsvp.guest_pass_days` after the event ends. */
  private async passExpiry(event: EventRsvpFacts): Promise<Date> {
    const days = await this.config.get('rsvp.guest_pass_days');
    const end =
      event.startsAt === null
        ? Date.now()
        : event.startsAt.getTime() + (event.durationMin ?? 0) * MS_PER_MINUTE;
    return new Date(Math.max(end, Date.now()) + days * MS_PER_DAY);
  }
}

function refusedFile(message: string, remaining: number): GuestImportPreview {
  return { rows: [], problems: [{ line: 0, code: 'unreadable', message }], remaining };
}

function notFound(): RsvpRejectedError {
  return new RsvpRejectedError('not_found', 'No such guest.');
}
