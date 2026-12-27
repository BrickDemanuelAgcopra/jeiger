/**
 * Everything the Restaurant Suite tells anyone after a decision commits (P81 ·
 * `RST-1`): `reservation.updated`, `waitlist.updated`, and the guest's notices
 * — confirmation, reminders, changes, "you joined", "you're next", "your table
 * is ready", "you left the line" — and, since P85d, "how was your visit?".
 *
 * **Best-effort, after commit** (the `VenueBookingService` rule): the row is
 * the record, and a host told "seating failed" when it did not would seat
 * again. A failure here is logged and never raised.
 *
 * **Who hears it is the guest the row names**: the account when there is one
 * (push and inbox — PRD §12 q247 still keeps an account's own address from the
 * engine) and the number and address the guest typed for this booking, opened
 * from `CONTACT_VAULT` by the caller. A guest who gave no number gets no SMS.
 * Times are ISO instants: the engine does not know the recipient's zone (P60).
 *
 * **The venue's own members** hear what a guest did (TASK-309), by the two
 * `staff…` methods; what a host did is not announced back to the hosts.
 *
 * Two kinds of link leave here and they are not interchangeable: `statusUrl`
 * and `reservationUrl` are **absolute**, for an email or an SMS body, and may
 * be empty (a guest with no account has no page); `reservationId` and
 * `partyId` are what a template's **push deep link** is built from, because
 * `DeepLinkTemplateSchema` takes a path and reads a whole URL as no link at
 * all (PRD §12 q541).
 */

import { Injectable, Logger, Optional } from '@nestjs/common';
import {
  reservationPath,
  surveyAnswerPath,
  waitlistPartyPath,
  waitlistStatusPath,
  type ReservationSource,
  type ReservationStatus,
  type WaitlistSource,
  type WaitlistStatus,
} from '@jeiger/contracts';

import { EventBusPublisher } from '../../infra/event-bus/event-bus.publisher.js';
import { ConfigStore } from '../config/config-store.service.js';
import { permissionHoldersAt } from '../config/rbac/permission-holders.js';
import { RbacService } from '../config/rbac/rbac.service.js';
import { NotificationsService } from '../notification/notifications.service.js';

export type ReservationChange =
  | 'held'
  | 'confirmed'
  | 'modified'
  | 'arrived'
  | 'seated'
  | 'completed'
  | 'cancelled'
  | 'no_show'
  | 'expired';

export type WaitlistChange = 'joined' | 'notified' | 'seated' | 'no_show' | 'cancelled' | 'removed';

/**
 * Who acted. A kiosk acts for its business (`business`, the business's id); a
 * partner, a sweep and a timer are `system` — the envelope's closed actor list.
 */
export interface RestaurantActor {
  readonly type: 'user' | 'business' | 'system';
  readonly id: string | null;
}

/** Where a guest's notices go: their account and what they typed for this booking. */
export interface GuestContact {
  readonly userId: string | null;
  readonly phone: string | null;
  readonly email: string | null;
  /**
   * P97b: the language the guest chose at a kiosk. Absent or null: the
   * account's own, else `notification.default_locale` (the template ladder).
   */
  readonly locale?: string | null;
}

interface ReservationFacts {
  readonly id: string;
  readonly businessId: string;
  readonly userId: string | null;
  readonly status: ReservationStatus;
  readonly source: ReservationSource;
  readonly partySize: number;
  readonly startsAt: Date;
  readonly code: string;
}

interface PartyFacts {
  readonly id: string;
  readonly businessId: string;
  readonly userId: string | null;
  readonly status: WaitlistStatus;
  readonly source: WaitlistSource;
  readonly partySize: number;
}

/** How a guest's change is worded to the venue. */
const STAFF_CHANGE = {
  confirmed: 'New reservation',
  modified: 'Reservation changed',
  cancelled: 'Reservation cancelled',
} as const;

@Injectable()
export class RestaurantAnnouncer {
  private readonly logger = new Logger(RestaurantAnnouncer.name);

  constructor(
    private readonly events: EventBusPublisher,
    private readonly notifications: NotificationsService,
    private readonly config: ConfigStore,
    /** Who works at the business. Absent: no member is told. */
    @Optional() private readonly rbac?: RbacService,
  ) {}

  /* ------------------------------------------------------------ domain events */

  async reservationChanged(
    row: ReservationFacts,
    change: ReservationChange,
    actor: RestaurantActor,
  ): Promise<void> {
    await this.safely(`reservation.updated(${change}) for ${row.id}`, () =>
      this.events.publish({
        name: 'reservation.updated',
        actor: actorOf(actor),
        subject: { type: 'reservation', id: row.id },
        payload: {
          reservationId: row.id,
          businessId: row.businessId,
          userId: row.userId,
          status: row.status,
          change,
          source: row.source,
          partySize: row.partySize,
        },
      }),
    );
  }

  async partyChanged(
    row: PartyFacts,
    change: WaitlistChange,
    actor: RestaurantActor,
  ): Promise<void> {
    await this.safely(`waitlist.updated(${change}) for ${row.id}`, () =>
      this.events.publish({
        name: 'waitlist.updated',
        actor: actorOf(actor),
        subject: { type: 'waitlist_party', id: row.id },
        payload: {
          partyId: row.id,
          businessId: row.businessId,
          userId: row.userId,
          status: row.status,
          change,
          source: row.source,
          partySize: row.partySize,
        },
      }),
    );
  }

  /* ------------------------------------------------------ reservation notices */

  async reservationConfirmed(
    row: ReservationFacts,
    businessName: string,
    contact: GuestContact,
  ): Promise<void> {
    await this.notify(
      'business.reservation_confirmed',
      contact,
      `reservation-confirmed:${row.id}`,
      {
        businessName,
        startsAt: row.startsAt.toISOString(),
        partySize: String(row.partySize),
        code: row.code,
        reservationId: row.id,
        reservationUrl: await this.reservationUrl(row),
      },
    );
  }

  async reservationReminder(
    row: ReservationFacts,
    businessName: string,
    contact: GuestContact,
    offsetMinutes: number,
  ): Promise<void> {
    await this.notify(
      'business.reservation_reminder',
      contact,
      `reservation-reminder:${row.id}:${row.startsAt.toISOString()}:${offsetMinutes}`,
      {
        businessName,
        startsAt: row.startsAt.toISOString(),
        partySize: String(row.partySize),
        code: row.code,
        reservationId: row.id,
        reservationUrl: await this.reservationUrl(row),
      },
    );
  }

  /** A change the guest did not necessarily make: moved, cancelled, a no-show recorded. */
  async reservationUpdate(
    row: ReservationFacts,
    businessName: string,
    contact: GuestContact,
    update: string,
    key: string,
  ): Promise<void> {
    await this.notify(
      'business.reservation_update',
      contact,
      `reservation-update:${row.id}:${key}`,
      {
        businessName,
        startsAt: row.startsAt.toISOString(),
        update,
        reservationId: row.id,
        reservationUrl: await this.reservationUrl(row),
      },
    );
  }

  /* ------------------------------------------------------------ staff notices */

  /** A guest made, moved or cancelled a booking: told to whoever runs reservations. */
  async staffReservation(
    row: ReservationFacts,
    businessName: string,
    change: 'confirmed' | 'modified' | 'cancelled',
    key: string,
  ): Promise<void> {
    await this.notifyStaff(
      'business.guest_reservation',
      row,
      `staff-reservation:${row.id}:${key}`,
      {
        businessName,
        change: STAFF_CHANGE[change],
        partySize: String(row.partySize),
        startsAt: row.startsAt.toISOString(),
      },
    );
  }

  /** A party joined the line by itself: told to whoever runs it. */
  async staffWaitlist(row: PartyFacts, businessName: string): Promise<void> {
    await this.notifyStaff('business.guest_waitlist', row, `staff-waitlist:${row.id}`, {
      businessName,
      partySize: String(row.partySize),
    });
  }

  /* --------------------------------------------------------- waitlist notices */

  async waitlistJoined(
    row: PartyFacts,
    businessName: string,
    contact: GuestContact,
    position: number,
    waitMinutes: number | null,
    statusUrl: string,
  ): Promise<void> {
    await this.notify('business.waitlist_joined', contact, `waitlist-joined:${row.id}`, {
      businessName,
      partySize: String(row.partySize),
      position: String(position),
      waitMinutes: waitMinutes === null ? '' : String(waitMinutes),
      partyId: row.id,
      statusUrl,
    });
  }

  async waitlistReady(
    row: PartyFacts,
    businessName: string,
    contact: GuestContact,
    statusUrl: string,
  ): Promise<void> {
    await this.notify('business.waitlist_ready', contact, `waitlist-ready:${row.id}`, {
      businessName,
      partyId: row.id,
      statusUrl,
    });
  }

  async tableReady(
    row: PartyFacts,
    businessName: string,
    contact: GuestContact,
    claimMinutes: number,
    statusUrl: string,
    notifiedAt: Date,
  ): Promise<void> {
    await this.notify(
      'business.table_ready',
      contact,
      `table-ready:${row.id}:${notifiedAt.toISOString()}`,
      { businessName, claimMinutes: String(claimMinutes), partyId: row.id, statusUrl },
    );
  }

  async waitlistUpdate(
    row: PartyFacts,
    businessName: string,
    contact: GuestContact,
    update: string,
    statusUrl: string,
  ): Promise<void> {
    await this.notify(
      'business.waitlist_update',
      contact,
      `waitlist-update:${row.id}:${row.status}`,
      {
        businessName,
        update,
        partyId: row.id,
        statusUrl,
      },
    );
  }

  /* ------------------------------------------------------- the guest survey */

  /**
   * "How was your visit?", by the link the guest was texted (P85d · `REV-3`).
   *
   * The link **is** the credential, so it rides as an absolute
   * `{{{surveyUrl}}}` in the SMS and email bodies and there is no push or inbox
   * copy to put a token in an `inbox_items` row (the settlement rule,
   * inverted). The idempotency key is the survey's id: a survey is sent once,
   * and a redelivered job that finds the row already there never gets here.
   *
   * **This one is not best-effort**, unlike every other notice in this file,
   * and the difference is that here the message *is* the act. A host told
   * "seating failed" when it did not would seat again; a survey whose text was
   * never enqueued is a row holding a link nobody will ever be given, and
   * nothing would ever notice. So it raises, and `SurveyService` undoes the row
   * it had just written so the job's retry starts clean.
   */
  async surveyInvite(
    row: Pick<ReservationFacts, 'startsAt'>,
    surveyId: string,
    businessName: string,
    contact: GuestContact,
    token: string,
  ): Promise<void> {
    await this.notify(
      'business.guest_survey',
      contact,
      `guest-survey:${surveyId}`,
      {
        businessName,
        visitedAt: row.startsAt.toISOString(),
        surveyUrl: await this.surveyUrl(token),
      },
      'raise',
    );
  }

  /* ----------------------------------------------------------------- links */

  /** The survey page. Absolute, because the only way in is the link itself. */
  async surveyUrl(token: string): Promise<string> {
    return `${await this.webBaseUrl()}${surveyAnswerPath(token)}`;
  }

  /**
   * An account's reservation page; nothing for a guest with no account to sign
   * in with.
   *
   * The path comes from `@jeiger/contracts` rather than a literal, so this and
   * `apps/web`'s route cannot drift — the two never import each other, and a
   * link that points nowhere is exactly what PRD §12 q541 is about.
   */
  async reservationUrl(row: Pick<ReservationFacts, 'id' | 'userId'>): Promise<string> {
    if (row.userId === null) return '';
    return `${await this.webBaseUrl()}${reservationPath(row.id)}`;
  }

  /** An account's waitlist page, or the bearer link a party with no account was just given. */
  async statusUrl(row: Pick<PartyFacts, 'id' | 'userId'>, token: string | null): Promise<string> {
    const base = await this.webBaseUrl();
    if (row.userId !== null) return `${base}${waitlistPartyPath(row.id)}`;
    return token === null ? '' : `${base}${waitlistStatusPath(token)}`;
  }

  private async webBaseUrl(): Promise<string> {
    return (await this.config.get('notification.web_base_url')).replace(/\/+$/u, '');
  }

  /* --------------------------------------------------------- Guest Manager */

  /**
   * P97b: a text the front of house typed (feature map §22 "two-way
   * texting"). Unlike every other notice here a failure is **raised**: the
   * host is looking at the thread and must not be told it went.
   */
  async guestText(
    textId: string,
    businessName: string,
    phone: string,
    locale: string | null,
    body: string,
  ): Promise<void> {
    await this.notify(
      'business.guest_text',
      { userId: null, phone, email: null, locale },
      `guest-text:${textId}`,
      { businessName, body },
      'raise',
    );
  }

  /** P97b: a to-go order is ready (feature map §22 "to-go"). Once per order. */
  async toGoReady(
    orderId: string,
    businessName: string,
    guestName: string,
    phone: string,
  ): Promise<void> {
    await this.notify(
      'business.to_go_ready',
      { userId: null, phone, email: null },
      `to-go-ready:${orderId}`,
      { businessName, guestName },
    );
  }

  /* --------------------------------------------------------------- private */

  /** The venue's members who run reservations, less the guest when they are one. */
  private async notifyStaff(
    templateKey: string,
    row: { readonly businessId: string; readonly userId: string | null },
    idempotencyKey: string,
    variables: Record<string, string>,
  ): Promise<void> {
    const { rbac } = this;
    if (rbac === undefined) return;
    await this.safely(`${templateKey} (${idempotencyKey})`, async () => {
      const holders = await permissionHoldersAt(
        rbac,
        'permission.reservation.manage',
        row.businessId,
      );
      const recipients = holders
        .filter((userId) => userId !== row.userId)
        .map((userId) => ({ userId }));
      if (recipients.length === 0) return;
      await this.notifications.trigger({
        templateKey,
        recipients,
        variables: { ...variables, businessId: row.businessId },
        idempotencyKey,
      });
    });
  }

  private async notify(
    templateKey: string,
    contact: GuestContact,
    idempotencyKey: string,
    variables: Record<string, string>,
    onFailure: 'swallow' | 'raise' = 'swallow',
  ): Promise<void> {
    const recipient = {
      ...(contact.userId === null ? {} : { userId: contact.userId }),
      ...(contact.phone === null ? {} : { phone: contact.phone }),
      ...(contact.email === null ? {} : { email: contact.email }),
    };
    if (Object.keys(recipient).length === 0) return;
    if (contact.locale !== undefined && contact.locale !== null) {
      Object.assign(recipient, { locale: contact.locale });
    }
    const send = async (): Promise<void> => {
      await this.notifications.trigger({
        templateKey,
        recipients: [recipient],
        variables,
        idempotencyKey,
      });
    };
    if (onFailure === 'raise') {
      await send();
      return;
    }
    await this.safely(`${templateKey} (${idempotencyKey})`, send);
  }

  private async safely(what: string, work: () => Promise<unknown>): Promise<void> {
    try {
      await work();
    } catch (error) {
      this.logger.error(
        `could not announce ${what}: ${error instanceof Error ? error.message : 'unknown error'}`,
      );
    }
  }
}

function actorOf(actor: RestaurantActor): { type: RestaurantActor['type']; id?: string } {
  return actor.id === null ? { type: actor.type } : { type: actor.type, id: actor.id };
}
