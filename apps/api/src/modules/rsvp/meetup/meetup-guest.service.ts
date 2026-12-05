/**
 * A Meetup Event's guests and their RSVPs (TASK-173 · `RSVP-6`–`RSVP-9`;
 * PRD §12 q1260, q1262, q1264, q1274–q1276; PDD §8.13).
 *
 * Who answers how (q1274):
 *
 * - a **cost-share participant** through the cost share — mirrored here on
 *   read (`EVENT_MEETUP_PARTICIPANTS`), never written;
 * - a **signed-in person** as themself (`answerAsUser`);
 * - a **share-link visitor** after proving an email (`startEmailCode`,
 *   `verifyEmailCode`), and from then on with the guest pass that verify
 *   handed back (`answerWithPass`), which the web keeps as a cookie (q1275).
 *
 * Every write runs in one transaction holding `RsvpStore.lockEvent`, asks the
 * pure policy (`meetup-guest-policy.ts`) what changes — capacity, the FIFO
 * waitlist, approval, admit — and writes exactly that. The hosts' decisions
 * are audited.
 *
 * **Open** means a Meetup while `meetup_rsvp` is on; closed, every read says
 * so and every write is a 404. A share-link visitor needs the event's
 * `share_link_rsvp` on as well.
 */

import { createHash, randomBytes } from 'node:crypto';

import { Inject, Injectable, Logger } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import {
  ADDRESS_STATUSES,
  checkRegistrationAnswers,
  isRegistrationForm,
  validateRegistrationForm,
  withdrawClosed,
  PUBLIC_LIST_STATUSES,
  type FormAnswer,
  type MeetupAnswerWrite,
  type MeetupGuestCounts,
  type MeetupGuestDecision,
  type MeetupGuestList,
  type MeetupGuestPass,
  type MeetupGuestRow as MeetupGuestRowView,
  type MeetupGuestStatus,
  type MeetupGuestViewStatus,
  type MeetupPublicGuests,
  type MeetupRsvpSettingsView,
  type MeetupRsvpSettingsWrite,
  type MyMeetupGuest,
} from '@jeiger/contracts';
import { DataSource, type EntityManager } from 'typeorm';

import { AuditService } from '../../config/audit.service.js';
import { EntitlementResolver } from '../../entitlement/can/entitlement-resolver.service.js';
import { ConfigStore } from '../../config/config-store.service.js';
import {
  EVENT_MEETUP_PARTICIPANTS,
  EVENT_RSVPS,
  type EventMeetupParticipantsPort,
  type EventRsvpFacts,
  type EventRsvpsPort,
  type MeetupParticipantGuest,
} from '../../event/rsvps/event-rsvps.port.js';
import { FlagsService } from '../../flags/flags.service.js';
import { CONTACT_VAULT, type ContactVault } from '../../identity/crypto/contact-vault.port.js';
import {
  CREDENTIAL_VAULT,
  type CredentialVault,
} from '../../identity/crypto/credential-vault.port.js';
import {
  EMAIL_CHALLENGE,
  type EmailChallengePort,
} from '../../identity/otp/email-challenge.port.js';
import {
  EMAIL_SUPPRESSIONS,
  type EmailSuppressionsPort,
} from '../../notification/email-suppressions.port.js';
import {
  PROFILE_NAMES,
  type ProfileNameLookup,
} from '../../profile/directory/profile-names.port.js';
import type { RsvpSettingsRow } from '../entities/rsvp.entity.js';
import { RegistrationFormPolicy } from '../forms/registration-form-policy.service.js';
import { RsvpRejectedError } from '../rsvp-errors.js';
import { RsvpStore } from '../rsvp.store.js';
import type { RsvpActor } from '../rsvp.types.js';
import { capability } from '../settings/rsvp-settings.service.js';
import {
  applyAnswer,
  applyDecision,
  holdsPlace,
  placesTaken,
  settle,
  waitlistOrder,
  type PolicyGuest,
} from './meetup-guest-policy.js';
import type { MeetupGuestRow } from './meetup-guest.entity.js';
import { MeetupGuestStore } from './meetup-guest.store.js';

export const MEETUP_GUEST_AUDIT_ACTIONS = {
  approve: 'rsvp.meetup_guest.approve',
  settings: 'rsvp.meetup_settings.set',
  decline: 'rsvp.meetup_guest.decline',
  admit: 'rsvp.meetup_guest.admit',
} as const;

/** Who is answering, as the request proved it. */
export type GuestIdentity =
  | { readonly kind: 'user'; readonly userId: string }
  | { readonly kind: 'pass'; readonly pass: string };

export interface AnswerContext {
  /** The request's country, for the questions a region refuses. */
  readonly country?: string | undefined;
}

const MS_PER_DAY = 86_400_000;

/** Invited and not answered (TASK-174): the statuses an invitation writes. */
export const UNANSWERED: ReadonlySet<MeetupGuestStatus> = new Set<MeetupGuestStatus>([
  'invited',
  'sent',
  'send_error',
  'delivery_error',
]);
const MS_PER_MINUTE = 60_000;

export function hashPass(pass: string): string {
  return createHash('sha256').update(pass, 'utf8').digest('hex');
}

@Injectable()
export class MeetupGuestService {
  private readonly logger = new Logger(MeetupGuestService.name);

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly rsvps: RsvpStore,
    private readonly guests: MeetupGuestStore,
    @Inject(EVENT_RSVPS) private readonly events: EventRsvpsPort,
    @Inject(EVENT_MEETUP_PARTICIPANTS) private readonly participants: EventMeetupParticipantsPort,
    private readonly flags: FlagsService,
    private readonly config: ConfigStore,
    private readonly forms: RegistrationFormPolicy,
    private readonly audit: AuditService,
    @Inject(CONTACT_VAULT) private readonly vault: ContactVault,
    @Inject(EMAIL_CHALLENGE) private readonly challenges: EmailChallengePort,
    @Inject(PROFILE_NAMES) private readonly names: ProfileNameLookup,
    private readonly resolver: EntitlementResolver,
    @Inject(CREDENTIAL_VAULT) private readonly credentials: CredentialVault,
    @Inject(EMAIL_SUPPRESSIONS) private readonly suppressions: EmailSuppressionsPort,
  ) {}

  /* ------------------------------------------------------------------ reads */

  /** What other guests see. For whoever may see the event. */
  async publicView(
    viewerId: string | null,
    eventId: string,
    context: AnswerContext = {},
  ): Promise<MeetupPublicGuests> {
    const event = await this.events.visibleTo(viewerId, eventId);
    if (event === undefined) throw notFound();
    const settings = await this.settingsOf(event);
    if (!(await this.open(event)) || settings === undefined) return closedPublic();
    const [rows, mirrored] = await Promise.all([
      this.guests.guestsOf(eventId),
      this.participants.meetupParticipants(eventId),
    ]);
    const listed = new Set<MeetupGuestStatus>(PUBLIC_LIST_STATUSES);
    const going = [
      ...mirrored.filter((guest) => guest.status === 'going').map((guest) => guest.name),
      ...rows
        .filter((row) => row.status === 'going' || row.status === 'approved')
        .map((row) => row.name),
    ];
    const maybe = rows
      .filter((row) => row.status === 'maybe' && listed.has('maybe'))
      .map((row) => row.name);
    return {
      open: true,
      listHidden: settings.hideGuestList,
      countHidden: settings.hideGuestCount,
      going: settings.hideGuestList ? [] : going,
      maybe: settings.hideGuestList ? [] : maybe,
      goingCount: settings.hideGuestCount ? null : going.length,
      maybeCount: settings.hideGuestCount ? null : maybe.length,
      allowMaybe: settings.allowMaybe,
      shareLinkRsvp: settings.shareLinkRsvp,
      plusOnesMax: settings.maxGuests,
      plusOneNamesRequired: settings.plusOneNamesRequired,
      closesAt: settings.closesAt.toISOString(),
      questions: settings.questions,
      restrictedQuestionIds: [
        ...(await this.forms.restrictedFor(context.country, settings.questions)),
      ],
    };
  }

  /** The caller's own answer, or `null` when they have none. */
  async mine(identity: GuestIdentity, eventId: string): Promise<MyMeetupGuest | null> {
    const row = await this.find(identity, eventId);
    if (row === undefined) return null;
    return this.myView(row, await this.guests.guestsOf(eventId));
  }

  /** The hosts' list: every guest, the participants mirrored. Editors and hosts. */
  async hostList(userId: string, eventId: string): Promise<MeetupGuestList> {
    const role = await this.events.roleOf(userId, eventId);
    if (role === 'none') throw notFound();
    const event = await this.factsOf(eventId);
    const settings = await this.settingsOf(event);
    if (!(await this.open(event))) return { open: false, counts: emptyCounts(null), items: [] };
    const [rows, mirrored] = await Promise.all([
      this.guests.guestsOf(eventId),
      this.participants.meetupParticipants(eventId),
    ]);
    const order = waitlistOrder(rows.map(toPolicy)).map((guest) => guest.id);
    const delivery = await this.deliveryOf(rows);
    const items: MeetupGuestRowView[] = [
      ...mirrored.map((guest) => mirroredRow(guest)),
      ...rows.map((row) => ({
        ...rowView(row),
        status: delivery.get(row.id) ?? row.status,
        waitlistPosition: row.status === 'waitlist' ? order.indexOf(row.id) + 1 : null,
      })),
    ];
    return { open: true, counts: countsOf(rows, mirrored, settings?.capacity ?? null), items };
  }

  /** q1276: may this viewer see the street address? Hosts, accepted participants, answered guests. */
  async seesAddress(eventId: string, viewer: GuestIdentity | null): Promise<boolean> {
    if (viewer === null) return false;
    if (viewer.kind === 'user') {
      const role = await this.events.roleOf(viewer.userId, eventId);
      if (role !== 'none') return true;
      const mirrored = await this.participants.meetupParticipants(eventId);
      if (mirrored.some((guest) => guest.userId === viewer.userId && guest.status === 'going')) {
        return true;
      }
    }
    const row = await this.find(viewer, eventId);
    if (row === undefined) return false;
    // TASK-260 (q1486): a party may keep its address from a Maybe.
    if (await this.events.addressGoingOnly?.(eventId)) {
      return row.status === 'going' || row.status === 'approved';
    }
    return (ADDRESS_STATUSES as readonly string[]).includes(row.status);
  }

  /**
   * TASK-258b · q1486: is this viewer on the Meetup's guest list at all — invited,
   * answered or waiting, anything but withdrawn? A private event opens to them.
   */
  async isOnList(eventId: string, viewer: GuestIdentity): Promise<boolean> {
    const row = await this.find(viewer, eventId);
    return row !== undefined && row.status !== 'withdrawn';
  }

  /**
   * TASK-264 (q1486): what refunds a guest who leaves a paid Meetup. The
   * ticket orders depend on this service, so they register the refund here
   * rather than this service importing them.
   */
  private paidPlaceLeft: ((eventId: string, userId: string) => Promise<void>) | undefined;

  onPaidPlaceLeft(hook: (eventId: string, userId: string) => Promise<void>): void {
    this.paidPlaceLeft = hook;
  }

  /** After commit: a guest who held a paid place no longer does. Logged, never thrown. */
  private async refundLeaver(eventId: string, userId: string | null): Promise<void> {
    if (userId === null || this.paidPlaceLeft === undefined) return;
    try {
      await this.paidPlaceLeft(eventId, userId);
    } catch (error) {
      this.logger.warn(
        `could not refund ${userId}'s tickets for ${eventId}: ` +
          (error instanceof Error ? error.message : String(error)),
      );
    }
  }

  /**
   * TASK-264 (q1486): when the hosts approve guests, a paid Meetup sells a
   * ticket only to a guest they approved (or one already going) — the buyer
   * asks first, as everyone else does, and pays once approved.
   */
  async mayBuyTicket(eventId: string, userId: string): Promise<boolean> {
    const settings = await this.rsvps.settingsFor(eventId);
    if (settings === undefined || !settings.approvalRequired) return true;
    const row = await this.guests.byUser(eventId, userId);
    return row !== undefined && (row.status === 'approved' || row.status === 'going');
  }

  /**
   * TASK-258c (q1486): a paid Meetup's ticket order settled (or was refunded) —
   * the buyer's place on the guest list follows the tickets they hold: Going
   * with one fewer plus-ones than tickets, or declined at none. Runs inside the
   * order's transaction; the checkout already held the places under the event
   * lock. Answers `false` for anything but a Meetup, which keeps `rsvps`.
   */
  async placeTicketHolder(
    manager: EntityManager,
    eventId: string,
    userId: string,
    party: number,
    now: Date,
  ): Promise<boolean> {
    const event = await this.events.factsFor(eventId);
    if (event?.type !== 'meetup') return false;
    const row = await this.guests.byUser(eventId, userId, manager);
    if (party === 0) {
      if (row !== undefined && holdsPlace(row.status)) {
        await this.guests.update(
          row.id,
          { status: 'declined', plusOnes: 0, plusOneNames: [], answeredAt: now },
          manager,
        );
      }
      return true;
    }
    if (row === undefined) {
      const name = (await this.names.displayNamesOf([userId])).get(userId) ?? 'A JEIGER member';
      await this.guests.insert(
        {
          eventId,
          userId,
          name,
          emailEncrypted: null,
          emailIndex: null,
          source: 'in_app',
          status: 'going',
          plusOnes: party - 1,
          plusOneNames: [],
          answers: [],
          firstRsvpAt: now,
          answeredAt: now,
          approvedBy: null,
          passHash: null,
          passExpiresAt: null,
          invitedBy: null,
          invitedAt: null,
          inviteTokenEncrypted: null,
          lastSentAt: null,
        },
        manager,
      );
      return true;
    }
    await this.guests.update(
      row.id,
      { status: 'going', plusOnes: party - 1, answeredAt: now },
      manager,
    );
    return true;
  }

  /* ----------------------------------------------------------------- writes */

  /** A signed-in person answers as themself. */
  async answerAsUser(
    userId: string,
    eventId: string,
    write: MeetupAnswerWrite,
    context: AnswerContext,
  ): Promise<MyMeetupGuest> {
    const event = await this.events.visibleTo(userId, eventId);
    if (event === undefined || !(await this.open(event))) throw notFound();
    const name = (await this.names.displayNamesOf([userId])).get(userId) ?? 'A JEIGER member';
    return this.answer(event, write, context, {
      find: async (manager) => this.guests.byUser(eventId, userId, manager),
      create: { userId, name, emailEncrypted: null, emailIndex: null, source: 'in_app' },
    });
  }

  /** A share-link visitor asks for a code to their email. Same answer for any address. */
  async startEmailCode(
    eventId: string,
    request: { readonly email: string; readonly name: string },
    ip: string | undefined,
  ): Promise<{ readonly sent: true } | { readonly retryAfterSeconds: number }> {
    const event = await this.events.visibleTo(null, eventId);
    if (event === undefined || !(await this.open(event))) throw notFound();
    const settings = await this.settingsOf(event);
    if (settings === undefined || !settings.shareLinkRsvp) throw notFound();
    const started = await this.challenges.start({
      email: request.email,
      purpose: `meetup_guest:${eventId}`,
      displayName: request.name,
      ip,
    });
    return started.kind === 'sent'
      ? { sent: true }
      : { retryAfterSeconds: started.retryAfterSeconds };
  }

  /** The code, and the visitor's first answer. Hands back the guest pass, once. */
  async verifyEmailCode(
    eventId: string,
    input: {
      readonly email: string;
      readonly code: string;
      readonly name: string;
      readonly answer: MeetupAnswerWrite;
    },
    context: AnswerContext,
  ): Promise<MeetupGuestPass> {
    const event = await this.events.visibleTo(null, eventId);
    if (event === undefined || !(await this.open(event))) throw notFound();
    const settings = await this.settingsOf(event);
    if (settings === undefined || !settings.shareLinkRsvp) throw notFound();
    const verdict = await this.challenges.verify({
      email: input.email,
      purpose: `meetup_guest:${eventId}`,
      code: input.code,
    });
    if (verdict !== 'ok') {
      throw new RsvpRejectedError('invalid', codeSentence(verdict), {
        field: 'code',
        problem: verdict,
      });
    }

    const sealed = this.vault.seal('event_guests.email', input.email);
    // An emailed invitee proving the same address keeps one credential: their
    // invitation link's token becomes this browser's pass too (q1277), so the
    // link in their inbox and the one the hosts copy keep working.
    const invited = await this.guests.byEmail(eventId, sealed.index);
    const pass =
      invited?.inviteTokenEncrypted == null
        ? randomBytes(32).toString('base64url')
        : this.credentials.open('event_guests.invite_token', invited.inviteTokenEncrypted);
    const expiresAt = await this.passExpiry(event);
    const guest = await this.answer(event, input.answer, context, {
      find: async (manager) => this.guests.byEmail(eventId, sealed.index, manager),
      create: {
        userId: null,
        name: input.name,
        emailEncrypted: sealed.envelope,
        emailIndex: sealed.index,
        source: 'share_link',
      },
      pass: { hash: hashPass(pass), expiresAt },
    });
    return { guest, pass, expiresAt: expiresAt.toISOString() };
  }

  /** A visitor changes their answer with the pass verify handed back. */
  async answerWithPass(
    pass: string,
    eventId: string,
    write: MeetupAnswerWrite,
    context: AnswerContext,
  ): Promise<MyMeetupGuest> {
    const event = await this.events.visibleTo(null, eventId);
    if (event === undefined || !(await this.open(event))) throw notFound();
    const row = await this.guests.byPass(eventId, hashPass(pass), new Date());
    if (row === undefined)
      throw new RsvpRejectedError('not_found', 'That answer link has expired.');
    return this.answer(event, write, context, {
      find: async (manager) => this.guests.byId(eventId, row.id, manager),
      create: null,
    });
  }

  /** A host approves, declines, or admits one guest. */
  async decide(
    userId: string,
    eventId: string,
    guestId: string,
    decision: MeetupGuestDecision,
  ): Promise<MeetupGuestRowView> {
    const role = await this.events.roleOf(userId, eventId);
    if (role !== 'editor') throw notFound();
    const event = await this.factsOf(eventId);
    if (!(await this.open(event))) throw notFound();
    // TASK-264: a declined guest who had paid is refunded after commit.
    let declinedPaid: string | null = null;
    const view = await this.dataSource.transaction(async (manager) => {
      await this.rsvps.lockEvent(eventId, manager);
      const settings = await this.ensureSettings(event, manager);
      const rows = await this.guests.guestsOf(eventId, manager);
      const target = rows.find((row) => row.id === guestId);
      if (target === undefined) throw notFound();
      const result = applyDecision(
        rows.map(toPolicy),
        { capacity: settings.capacity, approvalRequired: settings.approvalRequired },
        await this.participantsTaking(eventId),
        { guestId, decision },
      );
      if (typeof result === 'string') {
        throw new RsvpRejectedError(
          'invalid',
          'Only a guest waiting for approval can be approved.',
          {
            problem: result,
          },
        );
      }
      await this.writeChanges(
        rows,
        result.guests,
        result.changed,
        manager,
        decision === 'decline' ? null : userId,
      );
      if (
        decision === 'decline' &&
        event.isPaid &&
        holdsPlace(target.status) &&
        target.userId !== null
      ) {
        declinedPaid = target.userId;
      }
      await this.audit.record(
        {
          actorId: userId,
          action: MEETUP_GUEST_AUDIT_ACTIONS[decision],
          entityType: 'event',
          entityId: eventId,
          before: { guestId, status: target.status },
          after: {
            guestId,
            status: result.guests.find((guest) => guest.id === guestId)?.status ?? null,
            promoted: result.changed.filter((id) => id !== guestId),
          },
        },
        manager,
      );
      const after = await this.guests.byId(eventId, guestId, manager);
      if (after === undefined) throw notFound();
      return { ...rowView(after), waitlistPosition: null };
    });
    await this.refundLeaver(eventId, declinedPaid);
    return view;
  }

  /** The hosts' settings, current or the Meetup defaults. Editors only. */
  async settingsView(userId: string, eventId: string): Promise<MeetupRsvpSettingsView> {
    if ((await this.events.roleOf(userId, eventId)) !== 'editor') throw notFound();
    const event = await this.factsOf(eventId);
    const settings = await this.settingsOf(event);
    const [ceiling, rows, taking] = await Promise.all([
      this.config.get('rsvp.max_guests_per_rsvp'),
      this.guests.guestsOf(eventId),
      this.participantsTaking(eventId),
    ]);
    const open = await this.open(event);
    return settingsViewOf(
      open,
      settings ?? (await this.defaultSettings(event)),
      ceiling,
      placesTaken(rows.map(toPolicy), taking),
      open && (await this.flags.isOn('meetup_guest_import')),
    );
  }

  /** The hosts set capacity, the deadline, +1s, questions and the options. */
  async setSettings(
    actor: RsvpActor,
    eventId: string,
    write: MeetupRsvpSettingsWrite,
  ): Promise<MeetupRsvpSettingsView> {
    if ((await this.events.roleOf(actor.userId, eventId)) !== 'editor') throw notFound();
    const event = await this.factsOf(eventId);
    if (!(await this.open(event))) throw notFound();
    const [maxCapacity, ceiling, formRules] = await Promise.all([
      this.config.get('rsvp.max_capacity'),
      this.config.get('rsvp.max_guests_per_rsvp'),
      this.forms.formRules(actor),
    ]);
    if (write.capacity !== null && write.capacity > maxCapacity) {
      throw new RsvpRejectedError('invalid', `No event may take more than ${maxCapacity}.`, {
        field: 'capacity',
        limit: maxCapacity,
      });
    }
    if (write.maxGuests > ceiling) {
      throw new RsvpRejectedError('too_many_guests', `A guest may bring at most ${ceiling}.`, {
        limit: ceiling,
      });
    }
    const existing = await this.rsvps.settingsFor(eventId);
    const problems = validateRegistrationForm(write.questions, formRules, existing?.questions);
    const [first] = problems;
    if (first !== undefined) {
      throw new RsvpRejectedError('invalid', first.message, {
        field: 'questions',
        problem: first.code,
      });
    }
    if (isRegistrationForm(write.questions)) {
      const decision = await this.resolver.can(actor.entitlement, 'registration.forms', {
        consume: false,
      });
      if (!decision.allowed) throw capability('registration.forms', decision);
    }
    // A deadline not sent keeps the saved one, pulled back to the start when the
    // start has since moved earlier (TASK-258: a Meetup's settings now exist from
    // its first screen, before its organizer settles the time).
    const kept = existing?.closesAt ?? null;
    const closesAt =
      write.closesAt !== undefined
        ? new Date(write.closesAt)
        : kept !== null && event.startsAt !== null && kept.getTime() > event.startsAt.getTime()
          ? event.startsAt
          : (kept ?? event.startsAt);
    if (closesAt === null) {
      throw new RsvpRejectedError('invalid', 'Give the event a start, or RSVPs a deadline.', {
        field: 'closesAt',
      });
    }
    if (event.startsAt !== null && closesAt.getTime() > event.startsAt.getTime()) {
      throw new RsvpRejectedError('invalid', 'RSVPs must close by the time the event starts.', {
        field: 'closesAt',
      });
    }
    const opensAt = existing?.opensAt ?? new Date();
    if (closesAt.getTime() <= opensAt.getTime()) {
      throw new RsvpRejectedError('invalid', 'RSVPs must close after they open.', {
        field: 'closesAt',
      });
    }

    return this.dataSource.transaction(async (manager) => {
      await this.rsvps.lockEvent(eventId, manager);
      const rows = await this.guests.guestsOf(eventId, manager);
      const taking = await this.participantsTaking(eventId);
      const taken = placesTaken(rows.map(toPolicy), taking);
      if (write.capacity !== null && write.capacity < taken) {
        throw new RsvpRejectedError(
          'capacity_below_headcount',
          `${taken} places are already taken; take people off before lowering the capacity.`,
          { headcount: taken },
        );
      }
      const saved = await this.rsvps.saveSettings(
        {
          eventId,
          capacity: write.capacity,
          opensAt,
          closesAt,
          maxGuests: write.maxGuests,
          questions: write.questions,
          // TASK-260 (q1486): a party may turn its waitlist off; absent keeps what was saved.
          waitlistEnabled: write.waitlistEnabled ?? existing?.waitlistEnabled ?? true,
          updatedBy: actor.userId,
          ...write.options,
        },
        manager,
      );
      // A capacity raised (or approval switched) may let the queue in.
      const settled = settle(
        rows.map(toPolicy),
        { capacity: saved.capacity, approvalRequired: saved.approvalRequired },
        taking,
      );
      await this.writeChanges(rows, settled.guests, settled.changed, manager, null);
      await this.audit.record(
        {
          actorId: actor.userId,
          action: MEETUP_GUEST_AUDIT_ACTIONS.settings,
          entityType: 'event',
          entityId: eventId,
          before: existing === undefined ? null : settingsAudit(existing),
          after: { ...settingsAudit(saved), promoted: settled.changed },
        },
        manager,
      );
      return settingsViewOf(
        true,
        saved,
        ceiling,
        placesTaken(settled.guests, taking),
        await this.flags.isOn('meetup_guest_import'),
      );
    });
  }

  /* ---------------------------------------------------------------- helpers */

  /**
   * q1279: an unanswered emailed guest whose address bounced is DeliveryError;
   * one who complained or unsubscribed is Unsubscribed. Read from the
   * suppression list, so nothing about delivery is stored on the guest — an
   * answer, when it comes, outranks it.
   */
  private async deliveryOf(
    rows: readonly MeetupGuestRow[],
  ): Promise<ReadonlyMap<string, MeetupGuestViewStatus>> {
    const statuses = new Map<string, MeetupGuestViewStatus>();
    const addresses = new Map<string, string>();
    for (const row of rows) {
      if (row.source !== 'email' || row.emailEncrypted === null || !UNANSWERED.has(row.status)) {
        continue;
      }
      addresses.set(row.id, this.vault.open('event_guests.email', row.emailEncrypted));
    }
    if (addresses.size === 0) return statuses;
    const reasons = await this.suppressions.reasonsFor([...addresses.values()]);
    for (const [id, address] of addresses) {
      const reason = reasons.get(address);
      if (reason === 'bounce') statuses.set(id, 'delivery_error');
      else if (reason !== undefined) statuses.set(id, 'unsubscribed');
    }
    return statuses;
  }

  private async open(event: EventRsvpFacts): Promise<boolean> {
    if (event.type !== 'meetup') return false;
    return this.flags.isOn('meetup_rsvp');
  }

  private async factsOf(eventId: string): Promise<EventRsvpFacts> {
    const event = await this.events.factsFor(eventId);
    if (event === undefined) throw notFound();
    return event;
  }

  private async settingsOf(event: EventRsvpFacts): Promise<RsvpSettingsRow | undefined> {
    return (await this.rsvps.settingsFor(event.eventId)) ?? this.defaultSettings(event);
  }

  /** What a Meetup that never opened its settings answers with (nothing written). */
  private async defaultSettings(event: EventRsvpFacts): Promise<RsvpSettingsRow> {
    const [plusOnes, ceiling, shareLink] = await Promise.all([
      this.config.get('rsvp.plus_ones_max'),
      this.config.get('rsvp.max_guests_per_rsvp'),
      this.config.get('event.share_link_rsvp'),
    ]);
    return {
      eventId: event.eventId,
      capacity: null,
      opensAt: new Date(0),
      closesAt: event.startsAt ?? new Date(Date.now() + 365 * MS_PER_DAY),
      maxGuests: Math.min(plusOnes, ceiling),
      questions: [],
      waitlistEnabled: true,
      allowMaybe: true,
      approvalRequired: false,
      plusOneNamesRequired: false,
      shareLinkRsvp: shareLink,
      hideGuestList: false,
      hideGuestCount: false,
      remindersEnabled: true,
      guestUploads: true,
      updatedBy: null,
      createdAt: new Date(0),
      updatedAt: new Date(0),
    } as RsvpSettingsRow;
  }

  /** The settings row, created with the Meetup defaults the first time anybody answers. */
  private async ensureSettings(
    event: EventRsvpFacts,
    manager: EntityManager,
  ): Promise<RsvpSettingsRow> {
    const existing = await this.rsvps.settingsFor(event.eventId, manager);
    if (existing !== undefined) return existing;
    const defaults = await this.defaultSettings(event);
    await manager.query(
      `INSERT INTO event_rsvp_settings (event_id, capacity, opens_at, closes_at, max_guests,
                                        questions_json, waitlist_enabled, share_link_rsvp)
       VALUES ($1, NULL, $2, $3, $4, '[]'::jsonb, true, $5)
       ON CONFLICT (event_id) DO NOTHING`,
      [
        event.eventId,
        defaults.opensAt,
        defaults.closesAt,
        defaults.maxGuests,
        defaults.shareLinkRsvp,
      ],
    );
    const created = await this.rsvps.settingsFor(event.eventId, manager);
    if (created === undefined) throw new Error(`rsvp settings for ${event.eventId} vanished`);
    return created;
  }

  private async participantsTaking(eventId: string): Promise<number> {
    const mirrored = await this.participants.meetupParticipants(eventId);
    return mirrored.filter((guest) => guest.status === 'going').length;
  }

  private async passExpiry(event: EventRsvpFacts): Promise<Date> {
    const days = await this.config.get('rsvp.guest_pass_days');
    const end =
      event.startsAt === null
        ? Date.now()
        : event.startsAt.getTime() + (event.durationMin ?? 0) * MS_PER_MINUTE;
    return new Date(Math.max(end, Date.now()) + days * MS_PER_DAY);
  }

  private async find(
    identity: GuestIdentity,
    eventId: string,
  ): Promise<MeetupGuestRow | undefined> {
    return identity.kind === 'user'
      ? this.guests.byUser(eventId, identity.userId)
      : this.guests.byPass(eventId, hashPass(identity.pass), new Date());
  }

  /** One answer, under the event's lock, through the policy. */
  private async answer(
    event: EventRsvpFacts,
    write: MeetupAnswerWrite,
    context: AnswerContext,
    who: {
      readonly find: (manager: EntityManager) => Promise<MeetupGuestRow | undefined>;
      readonly create: Pick<
        MeetupGuestRow,
        'userId' | 'name' | 'emailEncrypted' | 'emailIndex' | 'source'
      > | null;
      readonly pass?: { readonly hash: string; readonly expiresAt: Date };
    },
  ): Promise<MyMeetupGuest> {
    const now = new Date();
    // TASK-261 (q1486): a friendly game's drop-out cutoff, read before the lock.
    const cutoffHours = (await this.events.withdrawCutoffHours?.(event.eventId)) ?? null;
    const paidTickets = event.isPaid && (await this.flags.isOn('meetup_tickets'));
    // TASK-264: a ticket holder who answers Can't go is refunded after commit.
    let leftPaid: string | null = null;
    const view = await this.dataSource.transaction(async (manager) => {
      await this.rsvps.lockEvent(event.eventId, manager);
      const settings = await this.ensureSettings(event, manager);
      if (now > settings.closesAt) {
        throw new RsvpRejectedError('rsvp_closed', 'RSVPs for this event have closed.');
      }
      if (write.answer === 'maybe' && !settings.allowMaybe) {
        throw new RsvpRejectedError('invalid', 'This event takes Going or Can’t Go.', {
          field: 'answer',
        });
      }
      const plusOnes = write.answer === 'declined' ? 0 : write.plusOnes;
      if (plusOnes > settings.maxGuests) {
        throw new RsvpRejectedError('invalid', `You can bring up to ${settings.maxGuests}.`, {
          field: 'plusOnes',
          limit: settings.maxGuests,
        });
      }
      const plusOneNames = plusOnes === 0 ? [] : write.plusOneNames;
      if (settings.plusOneNamesRequired && plusOneNames.length !== plusOnes) {
        throw new RsvpRejectedError('invalid', 'Name each guest you are bringing.', {
          field: 'plusOneNames',
        });
      }
      const answers = await this.checkAnswers(settings, write.answers, context);

      let row = await who.find(manager);
      // TASK-258c (q1486): a paid Meetup's Going is a ticket. TASK-264: with
      // approval on, the guest asks first and buys once approved.
      if (
        paidTickets &&
        write.answer === 'going' &&
        !settings.approvalRequired &&
        (row === undefined || !holdsPlace(row.status))
      ) {
        // TASK-264 (q1486): a ticket needs an account (the receipt, the wallet,
        // the refund), so a guest who came by email is asked to sign in.
        const account = row?.userId ?? who.create?.userId ?? null;
        throw new RsvpRejectedError(
          'ticket_required',
          account === null
            ? 'Sign in or join JEIGER to buy a ticket — a ticket needs an account.'
            : 'Buy a ticket to say you are going.',
          { field: 'answer', signInRequired: account === null },
        );
      }
      if (
        row !== undefined &&
        holdsPlace(row.status) &&
        write.answer !== 'going' &&
        withdrawClosed({ cutoffHours, startsAt: event.startsAt, now })
      ) {
        throw new RsvpRejectedError(
          'rsvp_closed',
          'It is too late to drop out of this game. Tell the host instead.',
          { field: 'answer' },
        );
      }
      if (row === undefined) {
        if (who.create === null) throw notFound();
        row = await this.guests.insert(
          {
            eventId: event.eventId,
            ...who.create,
            status: 'invited',
            plusOnes: 0,
            plusOneNames: [],
            answers: [],
            firstRsvpAt: now,
            answeredAt: now,
            approvedBy: null,
            passHash: null,
            passExpiresAt: null,
            invitedBy: null,
            invitedAt: null,
            inviteTokenEncrypted: null,
            lastSentAt: null,
          },
          manager,
        );
      } else if (UNANSWERED.has(row.status)) {
        // An invitee's first answer: their place in a queue is from now, not
        // from when a host typed their address (q1277).
        await this.guests.update(row.id, { firstRsvpAt: now, answeredAt: now }, manager);
      }

      const rows = await this.guests.guestsOf(event.eventId, manager);
      const result = applyAnswer(
        rows.map(toPolicy),
        {
          capacity: settings.capacity,
          approvalRequired: settings.approvalRequired,
          waitlistEnabled: settings.waitlistEnabled,
        },
        await this.participantsTaking(event.eventId),
        { guestId: row.id, answer: write.answer, plusOnes },
      );
      if (result === 'full') {
        // TASK-260 (q1486): the host turned the waitlist off and every place is taken.
        throw new RsvpRejectedError('capacity_reached', 'This event is full.', {
          field: 'answer',
        });
      }
      if (typeof result === 'string') {
        throw new RsvpRejectedError('capacity_reached', 'There is no room for that many guests.', {
          field: 'plusOnes',
        });
      }
      await this.guests.update(
        row.id,
        {
          plusOnes,
          plusOneNames,
          answers,
          answeredAt: now,
          ...(who.pass === undefined
            ? {}
            : { passHash: who.pass.hash, passExpiresAt: who.pass.expiresAt }),
        },
        manager,
      );
      await this.writeChanges(rows, result.guests, result.changed, manager, null);
      const after = await this.guests.byId(event.eventId, row.id, manager);
      if (after === undefined) throw notFound();
      const before = rows.find((one) => one.id === row.id);
      if (
        event.isPaid &&
        before !== undefined &&
        holdsPlace(before.status) &&
        !holdsPlace(after.status)
      ) {
        leftPaid = after.userId;
      }
      return this.myView(after, await this.guests.guestsOf(event.eventId, manager));
    });
    await this.refundLeaver(event.eventId, leftPaid);
    return view;
  }

  private async checkAnswers(
    settings: RsvpSettingsRow,
    answers: readonly FormAnswer[],
    context: AnswerContext,
  ): Promise<FormAnswer[]> {
    if (settings.questions.length === 0) return [];
    const [answerMaxLength, restricted] = await Promise.all([
      this.config.get(
        'rsvp.answer_max_length',
        context.country === undefined ? {} : { region: context.country },
      ),
      this.forms.restrictedFor(context.country, settings.questions),
    ]);
    const result = checkRegistrationAnswers(settings.questions, answers, {
      answerMaxLength,
      restricted,
    });
    if (result.ok) return result.answers;
    const { fieldId, code, message } = result.problem;
    throw new RsvpRejectedError(code === 'required' ? 'answer_required' : 'invalid', message, {
      field: 'answers',
      questionId: fieldId,
      problem: code,
    });
  }

  private async writeChanges(
    before: readonly MeetupGuestRow[],
    after: readonly PolicyGuest[],
    changed: readonly string[],
    manager: EntityManager,
    approver: string | null,
  ): Promise<void> {
    const statuses = changed.flatMap((id) => {
      const now = after.find((guest) => guest.id === id);
      const was = before.find((row) => row.id === id);
      return now === undefined || was?.status === now.status ? [] : [{ id, status: now.status }];
    });
    await this.guests.setStatuses(statuses, manager);
    if (approver !== null) {
      for (const id of changed) {
        const now = after.find((guest) => guest.id === id);
        if (now?.status === 'approved') {
          // oxlint-disable-next-line no-await-in-loop -- one transaction, one connection
          await this.guests.update(id, { approvedBy: approver }, manager);
        }
      }
    }
  }

  private myView(row: MeetupGuestRow, all: readonly MeetupGuestRow[]): MyMeetupGuest {
    const order = waitlistOrder(all.map(toPolicy)).map((guest) => guest.id);
    return {
      guestId: row.id,
      status: row.status,
      plusOnes: row.plusOnes,
      plusOneNames: row.plusOneNames,
      waitlistPosition: row.status === 'waitlist' ? order.indexOf(row.id) + 1 : null,
    };
  }
}

function settingsViewOf(
  open: boolean,
  settings: RsvpSettingsRow,
  ceiling: number,
  taken: number,
  invitationsOpen: boolean,
): MeetupRsvpSettingsView {
  return {
    open,
    invitationsOpen,
    capacity: settings.capacity,
    closesAt: settings.closesAt.toISOString(),
    maxGuests: settings.maxGuests,
    maxGuestsCeiling: ceiling,
    questions: settings.questions,
    waitlistEnabled: settings.waitlistEnabled,
    options: {
      allowMaybe: settings.allowMaybe,
      approvalRequired: settings.approvalRequired,
      plusOneNamesRequired: settings.plusOneNamesRequired,
      shareLinkRsvp: settings.shareLinkRsvp,
      hideGuestList: settings.hideGuestList,
      hideGuestCount: settings.hideGuestCount,
      remindersEnabled: settings.remindersEnabled,
      guestUploads: settings.guestUploads,
    },
    placesTaken: taken,
  };
}

function settingsAudit(settings: RsvpSettingsRow): Record<string, unknown> {
  return {
    capacity: settings.capacity,
    closesAt: settings.closesAt.toISOString(),
    maxGuests: settings.maxGuests,
    questionCount: settings.questions.length,
    allowMaybe: settings.allowMaybe,
    approvalRequired: settings.approvalRequired,
    plusOneNamesRequired: settings.plusOneNamesRequired,
    shareLinkRsvp: settings.shareLinkRsvp,
    hideGuestList: settings.hideGuestList,
    hideGuestCount: settings.hideGuestCount,
    remindersEnabled: settings.remindersEnabled,
    guestUploads: settings.guestUploads,
  };
}

function toPolicy(row: MeetupGuestRow): PolicyGuest {
  return {
    id: row.id,
    status: row.status,
    plusOnes: row.plusOnes,
    firstRsvpAt: row.firstRsvpAt.getTime(),
    approved: row.approvedBy !== null,
  };
}

/** A stored guest as the hosts see it (the status before any delivery overlay). */
export function rowView(row: MeetupGuestRow): MeetupGuestRowView {
  return {
    id: row.id,
    source: row.source,
    name: row.name,
    status: row.status,
    plusOnes: row.plusOnes,
    plusOneNames: row.plusOneNames,
    answers: row.answers,
    firstRsvpAt: UNANSWERED.has(row.status) ? null : row.firstRsvpAt.toISOString(),
    waitlistPosition: null,
    lastSentAt: row.lastSentAt?.toISOString() ?? null,
    checkedInAt: row.checkedInAt?.toISOString() ?? null,
  };
}

function mirroredRow(guest: MeetupParticipantGuest): MeetupGuestRowView {
  return {
    id: `participant:${guest.participantId}`,
    source: 'participant',
    name: guest.name,
    status: guest.status,
    plusOnes: 0,
    plusOneNames: [],
    answers: [],
    firstRsvpAt: null,
    waitlistPosition: null,
    lastSentAt: null,
    // q1343: a participant answers through the cost share and is not on this door list.
    checkedInAt: null,
  };
}

function countsOf(
  rows: readonly MeetupGuestRow[],
  mirrored: readonly MeetupParticipantGuest[],
  capacity: number | null,
): MeetupGuestCounts {
  const count = (status: MeetupGuestStatus): number =>
    rows.filter((row) => row.status === status).length;
  const participantsGoing = mirrored.filter((guest) => guest.status === 'going').length;
  return {
    going: count('going') + count('approved') + participantsGoing,
    maybe: count('maybe'),
    waitlist: count('waitlist'),
    pendingApproval: count('pending_approval'),
    declined: count('declined') + mirrored.filter((guest) => guest.status === 'declined').length,
    unanswered:
      rows.filter((row) => UNANSWERED.has(row.status)).length +
      mirrored.filter((guest) => guest.status === 'invited' || guest.status === 'sent').length,
    placesTaken: placesTaken(rows.map(toPolicy), participantsGoing),
    capacity,
  };
}

function emptyCounts(capacity: number | null): MeetupGuestCounts {
  return {
    going: 0,
    maybe: 0,
    waitlist: 0,
    pendingApproval: 0,
    declined: 0,
    unanswered: 0,
    placesTaken: 0,
    capacity,
  };
}

function closedPublic(): MeetupPublicGuests {
  return {
    open: false,
    listHidden: false,
    countHidden: false,
    going: [],
    maybe: [],
    goingCount: null,
    maybeCount: null,
    allowMaybe: false,
    shareLinkRsvp: false,
    plusOnesMax: 0,
    plusOneNamesRequired: false,
    closesAt: null,
    questions: [],
    restrictedQuestionIds: [],
  };
}

function notFound(): RsvpRejectedError {
  return new RsvpRejectedError('not_found', 'No such event.');
}

function codeSentence(verdict: 'wrong' | 'expired' | 'too_many_attempts'): string {
  switch (verdict) {
    case 'wrong':
      return 'That code is not right. Check the email and try again.';
    case 'expired':
      return 'That code has expired. Ask for a new one.';
    case 'too_many_attempts':
      return 'Too many tries. Ask for a new code.';
  }
}
