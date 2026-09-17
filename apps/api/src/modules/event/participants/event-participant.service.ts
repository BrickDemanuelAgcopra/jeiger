/**
 * `EVT-6` — the participant list: names, emails, phone numbers, non-members.
 *
 * > "Participant list with names, emails, phone numbers; non-members invitable;
 * > admin max participants and anti-spam"
 *
 * ## Five rules, in the order an add meets them
 *
 * 1. **Only somebody who may change the event may add to it**, and only while
 *    the event is a draft or published. A cancelled event has nobody to invite.
 * 2. **The daily throttle is consumed first** (`event.participant_invites_per_day`,
 *    per organizer, failing closed). First, so that a scripted run of refused
 *    adds is still counted.
 * 3. **A Date Event invitee must be a match** while `date_event.require_match`
 *    is on (P61, `DateEventMatchRegistry`) — refused before anything is sealed,
 *    and asked again at send, because a match can end in between.
 * 4. **The cap is counted inside the transaction, with the event row locked**
 *    (`event.max_participants`, PDD §21). Counting outside it lets two concurrent
 *    adds both see forty-nine.
 * 5. **The contact is sealed before it touches the store.** `CONTACT_VAULT`
 *    returns an envelope and a blind index, and the unique indexes on the index
 *    refuse the same address or number twice on one event — a 409, because the
 *    organizer already has that person.
 *
 * ## Inviting happens at send
 *
 * A participant row here is `Invited` and nothing has been sent. The link, the
 * form, the email and the SMS are cost-share's, at `POST
 * /events/:eventId/participants/send` (P46, ADR-054); this is the list they are
 * sent to.
 *
 * ## The contact is never audited
 *
 * `admin_audit` is append-only, and an address in an append-only table is an
 * address an erasure cannot remove. The audit row says who added a participant
 * named what, and whether they came with an account, an email, a phone.
 */

import { Inject, Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, QueryFailedError } from 'typeorm';
import {
  DATE_EVENT_INVITEE_REFUSAL_MESSAGES,
  type ConfigContext,
  type EventParticipantWrite,
  type EventState,
} from '@jeiger/contracts';

import { AuditService } from '../../config/audit.service.js';
import { ConfigStore } from '../../config/config-store.service.js';
import { CONTACT_VAULT, type ContactVault } from '../../identity/crypto/contact-vault.port.js';
import { EventAccess } from '../access/event-access.service.js';
import type { EventParticipantRow } from '../entities/event-children.entity.js';
import { EventRejectedError } from '../event-errors.js';
import { EVENT_AUDIT_ACTIONS, EVENT_ENTITY_TYPES } from '../event.constants.js';
import { EventEvents } from '../event.events.js';
import { EventStore } from '../event.store.js';
import { DateEventMatchRegistry } from './date-event-match.registry.js';
import { InviteThrottle } from './invite-throttle.js';

/** A participant as its organizer sees them: contacts opened, indexes never. */
export interface ParticipantView {
  readonly id: string;
  readonly userId: string | null;
  readonly name: string;
  readonly email: string | null;
  readonly phone: string | null;
  readonly status: EventParticipantRow['status'];
  readonly createdAt: Date;
}

/** PostgreSQL's unique-violation code. */
const UNIQUE_VIOLATION = '23505';

@Injectable()
export class EventParticipantService {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly store: EventStore,
    private readonly access: EventAccess,
    private readonly config: ConfigStore,
    private readonly throttle: InviteThrottle,
    private readonly audit: AuditService,
    private readonly events: EventEvents,
    @Inject(CONTACT_VAULT) private readonly vault: ContactVault,
    private readonly matches: DateEventMatchRegistry,
  ) {}

  async add(
    userId: string,
    eventId: string,
    input: EventParticipantWrite,
  ): Promise<ParticipantView> {
    const event = await this.access.loadEditable(userId, eventId);
    if (event.status !== 'draft' && event.status !== 'published') {
      throw new EventRejectedError(
        'illegal_transition',
        `A ${event.status} event takes no new participants.`,
      );
    }
    assertNegotiationOpen(event.state);

    const context: ConfigContext = {};
    const [perDay, max] = await Promise.all([
      this.config.get('event.participant_invites_per_day', context),
      this.config.get('event.max_participants', context),
    ]);

    const decision = await this.throttle.consume(userId, perDay);
    if (!decision.allowed) {
      throw new EventRejectedError('throttled', 'You have added as many people as you can today.', {
        retryAfterSeconds: decision.retryAfterSeconds,
        limit: perDay,
      });
    }

    if (event.type === 'date') {
      const eligibility = await this.matches.decide({
        organizerUserId: event.organizerUserId,
        inviteeUserId: input.userId ?? null,
      });
      if (!eligibility.allowed) {
        throw new EventRejectedError(
          'invitee_not_eligible',
          DATE_EVENT_INVITEE_REFUSAL_MESSAGES[eligibility.reason],
          { refusal: eligibility.reason },
        );
      }
    }

    const email =
      input.email === undefined
        ? undefined
        : this.vault.seal('event_participants.email', input.email);
    const phone =
      input.phone === undefined
        ? undefined
        : this.vault.seal('event_participants.phone', input.phone);

    let saved: EventParticipantRow;
    try {
      saved = await this.dataSource.transaction(async (manager) => {
        const count = await this.store.countParticipantsForUpdate(eventId, manager);
        // Read again under the lock: a send may have committed since the check above.
        assertNegotiationOpen((await this.store.findById(eventId, manager))?.state ?? event.state);
        if (count >= max) {
          throw new EventRejectedError(
            'too_many',
            `An event may have at most ${max} participants.`,
            { max },
          );
        }

        const row = await this.store.insertParticipant(
          {
            eventId,
            userId: input.userId ?? null,
            name: input.name,
            emailEncrypted: email?.envelope ?? null,
            emailIndex: email?.index ?? null,
            phoneEncrypted: phone?.envelope ?? null,
            phoneIndex: phone?.index ?? null,
            createdBy: userId,
          },
          manager,
        );

        await this.audit.record(
          {
            actorId: userId,
            action: EVENT_AUDIT_ACTIONS.participantAdd,
            entityType: EVENT_ENTITY_TYPES.participant,
            entityId: row.id,
            before: null,
            // Never the contact itself — see the header.
            after: {
              eventId,
              name: row.name,
              hasAccount: row.userId !== null,
              hasEmail: email !== undefined,
              hasPhone: phone !== undefined,
            },
          },
          manager,
        );
        return row;
      });
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new EventRejectedError(
          'duplicate_participant',
          'That person is already on this event.',
        );
      }
      throw error;
    }

    if (event.status === 'published') {
      await this.events.updated({
        eventId,
        actorId: userId,
        groupId: event.groupId,
        change: 'participants',
      });
    }
    return this.present(saved);
  }

  /** The list, for somebody who may change the event. Contacts opened. */
  async list(userId: string, eventId: string): Promise<ParticipantView[]> {
    await this.access.loadEditable(userId, eventId);
    return (await this.store.participantsFor(eventId)).map((row) => this.present(row));
  }

  async remove(userId: string, eventId: string, participantId: string): Promise<void> {
    const event = await this.access.loadEditable(userId, eventId);
    assertNegotiationOpen(event.state);
    const removed = await this.dataSource.transaction(async (manager) => {
      const locked = await this.store.findForUpdate(eventId, manager);
      assertNegotiationOpen(locked?.state ?? event.state);
      const gone = await this.store.removeParticipant(eventId, participantId, manager);
      if (gone) {
        await this.audit.record(
          {
            actorId: userId,
            action: EVENT_AUDIT_ACTIONS.participantRemove,
            entityType: EVENT_ENTITY_TYPES.participant,
            entityId: participantId,
            before: { eventId },
            after: null,
          },
          manager,
        );
      }
      return gone;
    });
    if (!removed) throw new EventRejectedError('not_found', 'No such participant.');

    if (event.status === 'published') {
      await this.events.updated({
        eventId,
        actorId: userId,
        groupId: event.groupId,
        change: 'participants',
      });
    }
  }

  private present(row: EventParticipantRow): ParticipantView {
    return {
      id: row.id,
      userId: row.userId,
      name: row.name,
      email:
        row.emailEncrypted === null
          ? null
          : this.vault.open('event_participants.email', row.emailEncrypted),
      phone:
        row.phoneEncrypted === null
          ? null
          : this.vault.open('event_participants.phone', row.phoneEncrypted),
      status: row.status,
      createdAt: row.createdAt,
    };
  }
}

/**
 * P45 · `CS-7`. The list is the apportionment: once an event has been sent,
 * adding or removing somebody would change every share already put to the
 * people on it. A change after sending is a counter-proposal (P47) or a new event.
 */
function assertNegotiationOpen(state: EventState): void {
  if (state !== 'Draft') {
    throw new EventRejectedError(
      'illegal_transition',
      'The participant list is fixed once the invitations have been sent.',
      { state },
    );
  }
}

function isUniqueViolation(error: unknown): boolean {
  return (
    error instanceof QueryFailedError &&
    (error.driverError as { code?: string }).code === UNIQUE_VIOLATION
  );
}
