/**
 * Everything the Restaurant Suite tells anyone after a decision commits (P81 ·
 * `RST-1`): `reservation.updated`, `waitlist.updated`, and the guest's notices
 * — confirmation, reminders, changes, "you joined", "you're next", "your table
 * is ready", "you left the line".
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
 * Two kinds of link leave here and they are not interchangeable: `statusUrl`
 * and `reservationUrl` are **absolute**, for an email or an SMS body, and may
 * be empty (a guest with no account has no page); `reservationId` and
 * `partyId` are what a template's **push deep link** is built from, because
 * `DeepLinkTemplateSchema` takes a path and reads a whole URL as no link at
 * all (PRD §12 q541).
 */

import { Injectable, Logger } from '@nestjs/common';
import {
  reservationPath,
  waitlistPartyPath,
  waitlistStatusPath,
  type ReservationSource,
  type ReservationStatus,
  type WaitlistSource,
  type WaitlistStatus,
} from '@jeiger/contracts';

import { EventBusPublisher } from '../../infra/event-bus/event-bus.publisher.js';
import { ConfigStore } from '../config/config-store.service.js';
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

@Injectable()
export class RestaurantAnnouncer {
  private readonly logger = new Logger(RestaurantAnnouncer.name);

  constructor(
    private readonly events: EventBusPublisher,
    private readonly notifications: NotificationsService,
    private readonly config: ConfigStore,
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

  /* ----------------------------------------------------------------- links */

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

  /* --------------------------------------------------------------- private */

  private async notify(
    templateKey: string,
    contact: GuestContact,
    idempotencyKey: string,
    variables: Record<string, string>,
  ): Promise<void> {
    const recipient = {
      ...(contact.userId === null ? {} : { userId: contact.userId }),
      ...(contact.phone === null ? {} : { phone: contact.phone }),
      ...(contact.email === null ? {} : { email: contact.email }),
    };
    if (Object.keys(recipient).length === 0) return;
    await this.safely(`${templateKey} (${idempotencyKey})`, async () => {
      await this.notifications.trigger({
        templateKey,
        recipients: [recipient],
        variables,
        idempotencyKey,
      });
    });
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
