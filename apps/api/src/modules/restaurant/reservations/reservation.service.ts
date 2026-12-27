/**
 * Reservations — feature map §22 row 1 (P81 · `RST-1`; ADR-089).
 *
 * ## Every write that changes who is seated when takes the venue's lock
 *
 * A table is a question about several rows — the area's and the room's peak
 * over the slot, venue bookings included — so a hold, a modification and a
 * front-of-house booking each take `RestaurantStore.lockVenue` (the key P44's
 * acceptance takes), read the holdings **under** it, ask the pure
 * `reservationFit`, and write. Two guests racing for the last covers end as one
 * hold and one `slot_refused`.
 *
 * ## The business's capability is asked of the business, at the act
 *
 * `can('reservations')` on the owner's plan (flag, `TAX-4` category, plan) at
 * the hold, again at the confirmation and again at a modification (P61):
 * a plan that lapsed a minute after the hold stops the confirmation. The guest's
 * side asks the `restaurant` flag directly; a guest holds no plan that sells
 * this. Every such question runs before any lock (P60).
 *
 * ## A lapsed hold is settled where it is found
 *
 * A hold counts only while `hold_expires_at` is ahead, so it frees its covers
 * on its own. A confirmation that finds its hold lapsed marks it `expired`,
 * **commits**, and raises `hold_expired` outside the transaction — a throw
 * inside would roll the settlement back with it (P58). The sweep only tidies
 * holds nobody touched.
 *
 * ## The terms are fixed when the table is confirmed
 *
 * The business's cancellation policy is copied onto the row at confirmation;
 * a later edit to the business's terms never moves a booking already made (the
 * P76 rule). The policy's fees are computed and recorded, never charged (q537).
 */

import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  HostReservationCreateSchema,
  NO_FEE_POLICY,
  RESERVATION_CODE_ALPHABET,
  RESERVATION_CODE_LENGTH,
  RESERVATION_HOST_ACTION_STATUS,
  ReservationConfirmSchema,
  ReservationHoldRequestSchema,
  ReservationModifySchema,
  canTransitionReservation,
  cancellationCharge,
  cardRequiredFor,
  isModifiableReservation,
  noShowAllowed,
  noShowCharge,
  normaliseReservationCode,
  reservationFit,
  type BusinessReservation,
  type FlagContext,
  type KioskCheckInResult,
  type Reservation,
  type ReservationHostActionName,
  type ReservationModify,
  type ReservationRefusal,
  type ReservationStatus,
} from '@jeiger/contracts';
import { randomInt } from 'node:crypto';
import type { EntityManager } from 'typeorm';

import type { ServiceProviderFacts } from '../../business/service-providers/service-providers.port.js';
import { CARD_HOLDS, type CardHoldsPort } from '../../commerce/card-holds/card-holds.port.js';
import { ConfigStore } from '../../config/config-store.service.js';
import { CONTACT_VAULT, type ContactVault } from '../../identity/crypto/contact-vault.port.js';
import { openGuestContact } from '../guest-contact.js';
import { GuestManagerStore } from '../guest-manager/guest-manager.store.js';
import type { ReservationRow } from '../entities/restaurant.entities.js';
import {
  RestaurantAnnouncer,
  type GuestContact,
  type RestaurantActor,
} from '../restaurant.announcer.js';
import { RestaurantCapabilities } from '../restaurant-capabilities.service.js';
import { RestaurantRejectedError, parse } from '../restaurant.errors.js';
import type { ReservationReminderJob } from '../restaurant.jobs.js';
import {
  RestaurantStore,
  guestKeyOf,
  type Page,
  type ReservationFilter,
  type ReservationPatch,
} from '../restaurant.store.js';
import { RestaurantTimers } from '../restaurant-timers.service.js';
import { EMPTY_GUEST_HISTORY, toBusinessReservation, toReservation } from '../restaurant.views.js';
import {
  ReservationInventoryService,
  type ReservationInventory,
} from './reservation-inventory.service.js';
import { ReservationPartnerRegistry } from './reservation-partners.js';

const MS_PER_MINUTE = 60_000;
const MS_PER_HOUR = 60 * MS_PER_MINUTE;
/** How early before its start a reservation may be checked in at a kiosk (PRD §12 q536). */
const CHECK_IN_LEAD_MS = 2 * MS_PER_HOUR;

/** Who is asking, from the authenticated request. */
export interface ReservationCaller {
  readonly userId: string;
  readonly flags: FlagContext;
}

/** Outcomes a timer or a sweep reports, for logs and tests. */
export type ReminderOutcome = 'sent' | 'stale' | 'missing';

/**
 * P99b · Host mode: who is on the line — the restaurant called, the caller's
 * number (E.164; a withheld number never reaches here), and the restaurant's
 * market for the `restaurant` flag.
 */
export interface PhoneCaller {
  readonly businessId: string;
  readonly phone: string;
  readonly flags: FlagContext;
}

/** What a phone booking asks for, already read from the call. */
export interface PhoneBookingRequest {
  readonly startsAt: Date;
  readonly partySize: number;
  readonly guestName: string;
  readonly areaId: string | null;
  readonly guaranteeArea: boolean;
  readonly specialRequests: string | null;
}

/** A booking a phone skill made, found or changed, and what speaking it needs. */
export interface PhoneReservation {
  readonly row: ReservationRow;
  readonly timezone: string;
  readonly areaName: string | null;
  /** A repeated booking (the same number, start and party) found rather than made. */
  readonly already: boolean;
}

/** The actor a phone booking is announced as: the platform, acting for the restaurant. */
const PHONE_ACTOR: RestaurantActor = { type: 'system', id: null };

@Injectable()
export class ReservationService {
  private readonly logger = new Logger(ReservationService.name);

  constructor(
    private readonly store: RestaurantStore,
    private readonly inventory: ReservationInventoryService,
    private readonly capabilities: RestaurantCapabilities,
    private readonly announcer: RestaurantAnnouncer,
    private readonly timers: RestaurantTimers,
    private readonly partners: ReservationPartnerRegistry,
    private readonly config: ConfigStore,
    @Inject(CONTACT_VAULT) private readonly vault: ContactVault,
    @Inject(CARD_HOLDS) private readonly cards: CardHoldsPort,
    private readonly floor: GuestManagerStore,
  ) {}

  /* =================================================================== guest */

  /** Hold a table while the guest fills in their details (`reservation.hold_minutes`). */
  async hold(
    caller: ReservationCaller,
    businessId: string,
    body: unknown,
    now = new Date(),
  ): Promise<Reservation> {
    await this.assertFlag(caller.flags);
    const request = parse(ReservationHoldRequestSchema, body);
    const facts = await this.bookable(businessId, caller.userId);
    const inventory = await this.inventory.load(facts);
    this.assertAccepting(inventory);

    let linkId: string | null = null;
    if (request.linkCode !== null) {
      const link = await this.store.linkByCode(request.linkCode);
      if (link === null || link.businessId !== businessId || !link.active) {
        throw new RestaurantRejectedError('link_inactive', 'That booking link no longer works.', {
          field: 'linkCode',
        });
      }
      linkId = link.id;
    }

    const startsAt = new Date(request.startsAt);
    const row = await this.store.transaction(async (manager) => {
      await this.store.lockUser(caller.userId, manager);
      const holds = await this.store.countLiveHolds(caller.userId, now, manager);
      if (holds >= inventory.rules.maxLiveHoldsPerUser) {
        throw new RestaurantRejectedError(
          'too_many_holds',
          'You are already holding as many tables as you can. Confirm or let one go first.',
          { limit: inventory.rules.maxLiveHoldsPerUser },
        );
      }
      const placed = await this.place(
        inventory,
        startsAt,
        request.partySize,
        {
          areaId: request.areaId,
          guaranteed: request.guaranteeArea,
        },
        now,
        null,
        {},
        manager,
      );
      return this.store.insertReservation(
        {
          businessId,
          userId: caller.userId,
          code: await this.freshCode(businessId, manager),
          status: 'held',
          source: linkId === null ? 'app' : 'link',
          linkId,
          partnerKey: null,
          partnerRef: null,
          startsAt,
          endsAt: placed.end,
          partySize: request.partySize,
          areaId: placed.areaId,
          requestedAreaId: request.areaId,
          areaGuaranteed: request.guaranteeArea,
          guestName: null,
          guestPhoneEncrypted: null,
          guestPhoneIndex: null,
          guestEmailEncrypted: null,
          specialRequests: null,
          hostNote: null,
          holdExpiresAt: new Date(now.getTime() + inventory.holdMinutes * MS_PER_MINUTE),
          cardMethodId: null,
          cardHeldAt: null,
          policy: { ...(inventory.settings?.policy ?? NO_FEE_POLICY) },
          feeDueMinor: 0,
          feeCurrency: null,
          lateCancel: false,
          cancelledBy: null,
        },
        manager,
      );
    });

    await this.announcer.reservationChanged(row, 'held', { type: 'user', id: caller.userId });
    return this.guestView(row, facts, inventory);
  }

  /** Confirm a hold with the guest's details — and, when the policy asks, a card. */
  async confirm(
    caller: ReservationCaller,
    reservationId: string,
    body: unknown,
    now = new Date(),
  ): Promise<Reservation> {
    await this.assertFlag(caller.flags);
    const details = parse(ReservationConfirmSchema, body);
    const found = await this.ownRow(caller.userId, reservationId);
    if (found.status !== 'held') {
      throw invalidTransition(found.status, 'confirmed');
    }
    const facts = await this.bookable(found.businessId, caller.userId);
    const inventory = await this.inventory.load(facts);
    this.assertAccepting(inventory);

    const policy = inventory.settings?.policy ?? NO_FEE_POLICY;
    let cardMethodId: string | null = null;
    if (cardRequiredFor(policy, found.partySize)) {
      if (details.paymentMethodId === null) {
        throw new RestaurantRejectedError(
          'card_required',
          'This restaurant holds a card for a party this size. Add a card to confirm.',
          { field: 'paymentMethodId' },
        );
      }
      const card = await this.cards.describe(caller.userId, details.paymentMethodId);
      if (card === null) {
        throw new RestaurantRejectedError('unknown_card', 'That is not one of your saved cards.', {
          field: 'paymentMethodId',
        });
      }
      cardMethodId = card.paymentMethodId;
    }
    const phone = this.vault.seal('reservations.guest_phone', details.phone);
    const email =
      details.email === null ? null : this.vault.seal('reservations.guest_email', details.email);

    const outcome = await this.store.transaction(async (manager) => {
      await this.store.lockUser(caller.userId, manager);
      // The venue before the row (P97a, ADR-130 §3): every path that takes both
      // takes them in this order — `modify`, the floor's seating — so two of
      // them cannot each hold what the other waits for. `place` takes it again
      // below, which a transaction-scoped advisory lock allows.
      await this.store.lockVenue(found.businessId, manager);
      const row = await this.store.lockReservation(reservationId, manager);
      if (row === null || row.userId !== caller.userId) return { kind: 'missing' as const };
      if (row.status !== 'held') return { kind: 'moved' as const, status: row.status };
      if (row.holdExpiresAt === null || row.holdExpiresAt.getTime() <= now.getTime()) {
        await this.store.updateReservation(row.id, { status: 'expired', closedAt: now }, manager);
        return { kind: 'lapsed' as const, row: Object.assign(row, { status: 'expired' as const }) };
      }
      const upcoming = await this.store.countUpcoming(caller.userId, now, manager);
      if (upcoming >= inventory.rules.maxUpcomingPerUser) {
        return { kind: 'too_many' as const };
      }
      const patch: ReservationPatch = {
        status: 'confirmed',
        guestName: details.guestName,
        guestPhoneEncrypted: phone.envelope,
        guestPhoneIndex: phone.index,
        guestEmailEncrypted: email?.envelope ?? null,
        specialRequests: details.specialRequests,
        cardMethodId,
        cardHeldAt: cardMethodId === null ? null : now,
        policy: { ...policy },
        confirmedAt: now,
      };
      await this.store.updateReservation(row.id, patch, manager);
      return { kind: 'confirmed' as const, row: Object.assign(row, patch) };
    });

    switch (outcome.kind) {
      case 'missing':
        throw notFound();
      case 'moved':
        throw invalidTransition(outcome.status, 'confirmed');
      case 'too_many':
        throw new RestaurantRejectedError(
          'too_many_reservations',
          'You already have as many upcoming reservations as you can hold.',
          { limit: inventory.rules.maxUpcomingPerUser },
        );
      case 'lapsed':
        await this.announcer.reservationChanged(outcome.row, 'expired', {
          type: 'system',
          id: null,
        });
        throw new RestaurantRejectedError(
          'hold_expired',
          'The table was only held for a few minutes and has been released. Choose a time again.',
        );
      default:
        break;
    }

    const row = outcome.row;
    await this.afterConfirmed(row, facts, { type: 'user', id: caller.userId });
    return this.guestView(row, facts, inventory);
  }

  /** Move a confirmed booking: another time, another party size, another area. */
  async modify(
    caller: ReservationCaller,
    reservationId: string,
    body: unknown,
    now = new Date(),
  ): Promise<Reservation> {
    await this.assertFlag(caller.flags);
    const change = parse(ReservationModifySchema, body);
    const found = await this.ownRow(caller.userId, reservationId);
    if (!isModifiableReservation(found.status)) {
      throw new RestaurantRejectedError(
        'not_modifiable',
        `A ${found.status} reservation cannot be changed.`,
        { status: found.status },
      );
    }
    const facts = await this.bookable(found.businessId, caller.userId);
    const inventory = await this.inventory.load(facts);
    this.assertAccepting(inventory);

    const plan = planMove(found, change);

    const previous = { id: found.id, startsAt: found.startsAt };
    const row = await this.store.transaction(async (manager) => {
      const locked = await this.lockedOwn(caller.userId, reservationId, manager, inventory);
      return this.moveIn(locked, plan, change, inventory, now, manager);
    });

    await this.afterMoved(row, previous, facts, { type: 'user', id: caller.userId }, now);
    return this.guestView(row, facts, inventory);
  }

  /** The guest cancels. Inside the policy's free window it is free; after it, the fee is recorded. */
  async cancelOwn(userId: string, reservationId: string, now = new Date()): Promise<Reservation> {
    await this.ownRow(userId, reservationId);
    const row = await this.store.transaction(async (manager) => {
      const locked = await this.store.lockReservation(reservationId, manager);
      if (locked === null || locked.userId !== userId) throw notFound();
      return this.cancelIn(locked, now, manager);
    });

    const facts = await this.capabilities.facts(row.row.businessId);
    await this.afterGuestCancelled(row, { type: 'user', id: userId });
    return toReservation(row.row, {
      businessName: facts?.name ?? null,
      areaName: await this.areaName(row.row),
    });
  }

  async getOwn(userId: string, reservationId: string): Promise<Reservation> {
    const row = await this.ownRow(userId, reservationId);
    const facts = await this.capabilities.facts(row.businessId);
    return toReservation(row, {
      businessName: facts?.name ?? null,
      areaName: await this.areaName(row),
    });
  }

  async listOwn(userId: string, page: Page): Promise<{ items: Reservation[]; total: number }> {
    const result = await this.store.reservationsOfUser(userId, page);
    const [facts, areaNames] = await Promise.all([
      this.capabilities.describe([...new Set(result.items.map((row) => row.businessId))]),
      this.areaNames(result.items),
    ]);
    return {
      items: result.items.map((row) =>
        toReservation(row, {
          businessName: facts.get(row.businessId)?.name ?? null,
          areaName: row.areaId === null ? null : (areaNames.get(row.areaId) ?? null),
        }),
      ),
      total: result.total,
    };
  }

  /* ========================================================= front of house */

  /** A booking taken by phone or at the door. No notice applies; the room's rules do. */
  async hostCreate(
    businessId: string,
    body: unknown,
    actorId: string,
    now = new Date(),
  ): Promise<BusinessReservation> {
    const request = parse(HostReservationCreateSchema, body);
    const facts = await this.capabilities.facts(businessId);
    if (facts === undefined) throw notFound();
    const inventory = await this.inventory.load(facts);
    if (inventory.timezone === null) throw noTimezone();

    const phone =
      request.phone === null ? null : this.vault.seal('reservations.guest_phone', request.phone);
    const email =
      request.email === null ? null : this.vault.seal('reservations.guest_email', request.email);
    const startsAt = new Date(request.startsAt);
    const policy = inventory.settings?.policy ?? NO_FEE_POLICY;

    const row = await this.store.transaction(async (manager) => {
      const placed = await this.place(
        inventory,
        startsAt,
        request.partySize,
        { areaId: request.areaId, guaranteed: request.guaranteeArea },
        now,
        null,
        { host: true },
        manager,
      );
      return this.store.insertReservation(
        {
          businessId,
          userId: null,
          code: await this.freshCode(businessId, manager),
          status: 'confirmed',
          source: 'host',
          linkId: null,
          partnerKey: null,
          partnerRef: null,
          startsAt,
          endsAt: placed.end,
          partySize: request.partySize,
          areaId: placed.areaId,
          requestedAreaId: request.areaId,
          areaGuaranteed: request.guaranteeArea,
          guestName: request.guestName,
          guestPhoneEncrypted: phone?.envelope ?? null,
          guestPhoneIndex: phone?.index ?? null,
          guestEmailEncrypted: email?.envelope ?? null,
          specialRequests: request.specialRequests,
          hostNote: null,
          holdExpiresAt: null,
          cardMethodId: null,
          cardHeldAt: null,
          policy: { ...policy },
          feeDueMinor: 0,
          feeCurrency: null,
          lateCancel: false,
          cancelledBy: null,
          confirmedAt: now,
        },
        manager,
      );
    });

    await this.afterConfirmed(row, facts, { type: 'business', id: actorId });
    return (await this.businessViews(businessId, [row], facts))[0] as BusinessReservation;
  }

  /**
   * A booking a reservation partner made (feature map §22 "partner APIs"). The
   * partner's key must be one `reservation.partner_providers` enables; no route
   * reaches this until a partner adapter ships (PRD §12 q538).
   */
  async bookFromPartner(
    partnerKey: string,
    partnerRef: string,
    businessId: string,
    body: unknown,
    now = new Date(),
  ): Promise<BusinessReservation> {
    if (!(await this.partners.isEnabled(partnerKey))) {
      throw new RestaurantRejectedError('disabled', `Partner ${partnerKey} is not enabled.`);
    }
    const request = parse(HostReservationCreateSchema, body);
    const facts = await this.capabilities.facts(businessId);
    if (facts === undefined) throw notFound();
    if (!(await this.capabilities.allows(facts, 'reservations'))) throw notEligible();
    const inventory = await this.inventory.load(facts);
    this.assertAccepting(inventory);
    const phone =
      request.phone === null ? null : this.vault.seal('reservations.guest_phone', request.phone);
    const startsAt = new Date(request.startsAt);
    const policy = inventory.settings?.policy ?? NO_FEE_POLICY;

    const row = await this.store.transaction(async (manager) => {
      const placed = await this.place(
        inventory,
        startsAt,
        request.partySize,
        { areaId: request.areaId, guaranteed: request.guaranteeArea },
        now,
        null,
        {},
        manager,
      );
      return this.store.insertReservation(
        {
          businessId,
          userId: null,
          code: await this.freshCode(businessId, manager),
          status: 'confirmed',
          source: 'partner',
          linkId: null,
          partnerKey,
          partnerRef,
          startsAt,
          endsAt: placed.end,
          partySize: request.partySize,
          areaId: placed.areaId,
          requestedAreaId: request.areaId,
          areaGuaranteed: request.guaranteeArea,
          guestName: request.guestName,
          guestPhoneEncrypted: phone?.envelope ?? null,
          guestPhoneIndex: phone?.index ?? null,
          guestEmailEncrypted: null,
          specialRequests: request.specialRequests,
          hostNote: null,
          holdExpiresAt: null,
          cardMethodId: null,
          cardHeldAt: null,
          policy: { ...policy },
          feeDueMinor: 0,
          feeCurrency: null,
          lateCancel: false,
          cancelledBy: null,
          confirmedAt: now,
        },
        manager,
      );
    });
    await this.afterConfirmed(row, facts, { type: 'system', id: null });
    return (await this.businessViews(businessId, [row], facts))[0] as BusinessReservation;
  }

  /**
   * Arrive, seat, complete, no-show or cancel — never gated by a plan: a
   * business whose plan lapsed still clears its book.
   */
  async hostAction(
    businessId: string,
    reservationId: string,
    action: ReservationHostActionName,
    note: string | null,
    actorId: string,
    now = new Date(),
  ): Promise<BusinessReservation> {
    const graceMinutes = await this.config.get('reservation.no_show_grace_minutes');
    const row = await this.store.transaction((manager) =>
      this.applyHostAction(manager, { businessId, reservationId, action, note, now, graceMinutes }),
    );
    return this.afterHostAction(businessId, row, action, actorId);
  }

  /**
   * One host action's transition, inside the caller's transaction (P97a): the
   * Guest Manager seats a booking at its tables, and completes it when the
   * tables are cleared, in the same transaction that writes the floor. Reads
   * nothing but the row it locks, so it is safe under the venue lock (P60).
   * `graceMinutes` is `reservation.no_show_grace_minutes`, read by the caller
   * before any lock; only `no_show` consults it.
   */
  async applyHostAction(
    manager: EntityManager,
    input: {
      readonly businessId: string;
      readonly reservationId: string;
      readonly action: ReservationHostActionName;
      readonly note: string | null;
      readonly now: Date;
      readonly graceMinutes: number;
    },
  ): Promise<ReservationRow> {
    const { businessId, reservationId, action, note, now, graceMinutes: grace } = input;
    const target = RESERVATION_HOST_ACTION_STATUS[action];
    const locked = await this.store.lockReservation(reservationId, manager);
    if (locked === null || locked.businessId !== businessId) throw notFound();
    if (!canTransitionReservation(locked.status, target)) {
      throw invalidTransition(locked.status, target);
    }
    const patch: ReservationPatch = note === null ? {} : { hostNote: note };
    switch (action) {
      case 'arrive':
        Object.assign(patch, { status: target, arrivedAt: now });
        break;
      case 'seat':
        Object.assign(patch, {
          status: target,
          seatedAt: now,
          arrivedAt: locked.arrivedAt ?? now,
        });
        break;
      case 'complete':
        Object.assign(patch, { status: target, closedAt: now });
        break;
      case 'no_show': {
        if (!noShowAllowed(locked.startsAt, now, grace)) {
          throw new RestaurantRejectedError(
            'too_early',
            `A booking can be marked a no-show ${grace} minutes after it starts.`,
            { graceMinutes: grace },
          );
        }
        const charge = noShowCharge(locked.policy, locked.partySize);
        Object.assign(patch, {
          status: target,
          feeDueMinor: charge.feeMinor,
          feeCurrency: charge.currency,
          closedAt: now,
        });
        break;
      }
      default:
        Object.assign(patch, { status: target, cancelledBy: 'business', closedAt: now });
    }
    await this.store.updateReservation(locked.id, patch, manager);
    return Object.assign(locked, patch);
  }

  /**
   * Everything a host action does after its transaction commits: notices,
   * timers, the event. `actorId` null is the platform acting for the business
   * (P97b's auto-remove of a no-show), announced as `system`.
   */
  async afterHostAction(
    businessId: string,
    row: ReservationRow,
    action: ReservationHostActionName,
    actorId: string | null,
  ): Promise<BusinessReservation> {
    const facts = await this.capabilities.facts(businessId);
    const actor: RestaurantActor =
      actorId === null ? { type: 'system', id: null } : { type: 'business', id: actorId };
    if (action === 'cancel' || action === 'no_show') {
      await this.timers.cancelReminders(row);
      await this.partners.changed(row, action === 'cancel' ? 'cancelled' : 'no_show');
      await this.announcer.reservationUpdate(
        row,
        facts?.name ?? 'The restaurant',
        this.contactOf(row),
        action === 'cancel'
          ? 'The restaurant cancelled your reservation.'
          : 'The restaurant recorded that your party did not arrive.',
        row.status,
      );
    }
    /*
     * P85d · `REV-3`: a completed visit asks its guest how it went.
     *
     * Scheduled here rather than by a listener on `reservation.updated`,
     * because this is the module that owns both halves — a consumer would be
     * one more blocking read parked on the shared `streams` connection (q432)
     * for a decision that never leaves this file. Everything the survey
     * depends on is re-checked when the job runs; this only starts the clock,
     * after the transaction, and never fails the host action.
     */
    if (action === 'complete' && row.closedAt !== null && row.closedAt !== undefined) {
      await this.timers.scheduleSurvey({ id: row.id, closedAt: row.closedAt });
    }
    await this.announcer.reservationChanged(row, CHANGE_OF[action], actor);
    return (await this.businessViews(businessId, [row], facts))[0] as BusinessReservation;
  }

  /**
   * A guest checks in at a kiosk with their confirmation code (feature map §22
   * row 4). Idempotent: an arrived party checking in again sees the same
   * answer. Only within two hours before the start and until the table's end.
   * P97b: `requests` (already checked against `kiosk.request_options`) are
   * added to the booking's, on a repeated check-in too.
   */
  async checkInByCode(
    businessId: string,
    rawCode: string,
    now = new Date(),
    requests: readonly string[] = [],
  ): Promise<KioskCheckInResult> {
    const code = normaliseReservationCode(rawCode);
    if (code === null) throw notFound();
    const found = await this.store.findByCode(businessId, code);
    if (found === null) throw notFound();
    if (
      now.getTime() < found.startsAt.getTime() - CHECK_IN_LEAD_MS ||
      now.getTime() >= found.endsAt.getTime()
    ) {
      throw new RestaurantRejectedError(
        'too_early',
        'This reservation cannot be checked in right now. Please see the host.',
      );
    }
    const row = await this.store.transaction(async (manager) => {
      const locked = await this.store.lockReservation(found.id, manager);
      if (locked === null) throw notFound();
      const already = locked.status === 'arrived' || locked.status === 'seated';
      if (!already && locked.status !== 'confirmed') {
        throw invalidTransition(locked.status, 'arrived');
      }
      const guestRequests = [...new Set([...(locked.guestRequests ?? []), ...requests])];
      const patch: ReservationPatch = already
        ? { guestRequests }
        : { status: 'arrived', arrivedAt: now, guestRequests };
      if (!already || guestRequests.length !== (locked.guestRequests ?? []).length) {
        await this.store.updateReservation(locked.id, patch, manager);
      }
      return { row: Object.assign(locked, patch), moved: !already };
    });
    if (row.moved) {
      await this.announcer.reservationChanged(row.row, 'arrived', {
        type: 'business',
        id: businessId,
      });
    }
    return {
      reservationId: row.row.id,
      status: row.row.status,
      partySize: row.row.partySize,
      startsAt: row.row.startsAt.toISOString(),
      areaName: await this.areaName(row.row),
    };
  }

  async listForBusiness(
    businessId: string,
    filter: Omit<ReservationFilter, 'businessId'>,
    page: Page,
  ): Promise<{ items: BusinessReservation[]; total: number }> {
    const result = await this.store.listReservations({ ...filter, businessId }, page);
    const facts = await this.capabilities.facts(businessId);
    return {
      items: await this.businessViews(businessId, result.items, facts),
      total: result.total,
    };
  }

  /**
   * §40's platform-wide list (P81). The guest's own shape: no number, no
   * address — support reads what happened, not how to reach the guest.
   */
  async listAll(
    filter: ReservationFilter,
    page: Page,
  ): Promise<{ items: Reservation[]; total: number }> {
    const result = await this.store.listReservations(filter, page);
    const [facts, areaNames] = await Promise.all([
      this.capabilities.describe([...new Set(result.items.map((row) => row.businessId))]),
      this.areaNames(result.items),
    ]);
    return {
      items: result.items.map((row) =>
        toReservation(row, {
          businessName: facts.get(row.businessId)?.name ?? null,
          areaName: row.areaId === null ? null : (areaNames.get(row.areaId) ?? null),
        }),
      ),
      total: result.total,
    };
  }

  async getForBusiness(businessId: string, reservationId: string): Promise<BusinessReservation> {
    const row = await this.store.findReservation(reservationId);
    if (row === null || row.businessId !== businessId) throw notFound();
    const facts = await this.capabilities.facts(businessId);
    return (await this.businessViews(businessId, [row], facts))[0] as BusinessReservation;
  }

  /* ================================================================= timers */

  /**
   * A reminder fell due. Re-checks the row — still confirmed, still at the
   * start the reminder was scheduled for — and sends once (the notification's
   * idempotency key is the job's). No lock: nothing is written, and the
   * composition reads through the pool (P60).
   */
  async deliverReminder(job: ReservationReminderJob): Promise<ReminderOutcome> {
    const row = await this.store.findReservation(job.reservationId);
    if (row === null) return 'missing';
    if (row.status !== 'confirmed' || row.startsAt.toISOString() !== job.startsAt) return 'stale';
    const facts = await this.capabilities.facts(row.businessId);
    await this.announcer.reservationReminder(
      row,
      facts?.name ?? 'The restaurant',
      this.contactOf(row),
      job.offsetMinutes,
    );
    return 'sent';
  }

  /** Marks lapsed holds expired. Bookkeeping: a lapsed hold already holds nothing. */
  async expireLapsedHolds(now: Date, batchSize: number): Promise<number> {
    const ids = await this.store.lapsedHolds(now, batchSize);
    let expired = 0;
    for (const id of ids) {
      // oxlint-disable-next-line no-await-in-loop -- one short transaction per hold, a batch at a time.
      const row = await this.store.transaction(async (manager) => {
        const locked = await this.store.lockReservation(id, manager);
        if (locked?.status !== 'held' || locked.holdExpiresAt === null) return null;
        if (locked.holdExpiresAt.getTime() > now.getTime()) return null;
        await this.store.updateReservation(
          locked.id,
          { status: 'expired', closedAt: now },
          manager,
        );
        return Object.assign(locked, { status: 'expired' as const });
      });
      if (row === null) continue;
      expired += 1;
      // oxlint-disable-next-line no-await-in-loop -- as above.
      await this.announcer.reservationChanged(row, 'expired', { type: 'system', id: null });
    }
    return expired;
  }

  /* ================================================================== phone */

  /**
   * A table booked on a call to the AI receptionist (P99b · `AIP-1`, `RST-1`;
   * feature map §23 row 2).
   *
   * **The hold and the confirmation are one act here.** By the time the model
   * proposes the booking the caller has said everything `confirm` asks — a
   * name, and the number is the line itself — so there is nothing to wait for
   * between them. Everything else is the guest's path: the owner's
   * `can('reservations')`, `assertAccepting`, `reservationFit` under the venue
   * lock, the policy copied onto the row, the confirmation texted to the
   * caller's number, the reminders, the event.
   *
   * **A phone cannot hold a card**, so a party the policy wants one for is
   * refused `card_required` before any lock — JEIGER never takes card details
   * by voice. The caps an account carries are carried by the caller's number at
   * this restaurant (`maxUpcomingPerUser`), under a lock on that number.
   *
   * **A repeated booking is the one already made.** A telephony provider may
   * deliver one turn twice, and a model may propose the same booking twice; the
   * same number asking for the same start and party is answered with the
   * booking it has (`already: true`), found under the same lock.
   */
  async bookByPhone(
    caller: PhoneCaller,
    request: PhoneBookingRequest,
    now = new Date(),
  ): Promise<PhoneReservation> {
    await this.assertFlag(caller.flags);
    const valid = parse(HostReservationCreateSchema, {
      startsAt: request.startsAt.toISOString(),
      partySize: request.partySize,
      areaId: request.areaId,
      guaranteeArea: request.guaranteeArea,
      guestName: request.guestName,
      phone: caller.phone,
      email: null,
      specialRequests: request.specialRequests,
    });
    const facts = await this.phoneBookable(caller.businessId);
    const inventory = await this.inventory.load(facts);
    this.assertAccepting(inventory);
    const policy = inventory.settings?.policy ?? NO_FEE_POLICY;
    if (cardRequiredFor(policy, valid.partySize)) {
      throw new RestaurantRejectedError(
        'card_required',
        'This restaurant holds a card for a party this size, which cannot be taken by phone.',
        { field: 'partySize' },
      );
    }
    const phone = this.vault.seal('reservations.guest_phone', caller.phone);
    const startsAt = new Date(valid.startsAt);

    const outcome = await this.store.transaction(async (manager) => {
      await this.store.lockGuestPhone(caller.businessId, phone.index, manager);
      const upcoming = await this.store.upcomingByPhone(
        caller.businessId,
        phone.index,
        now,
        manager,
      );
      const same = upcoming.find(
        (row) => row.startsAt.getTime() === startsAt.getTime() && row.partySize === valid.partySize,
      );
      if (same !== undefined) return { row: same, already: true };
      if (upcoming.length >= inventory.rules.maxUpcomingPerUser) {
        throw new RestaurantRejectedError(
          'too_many_reservations',
          'This number already has as many upcoming reservations here as it can hold.',
          { limit: inventory.rules.maxUpcomingPerUser },
        );
      }
      const placed = await this.place(
        inventory,
        startsAt,
        valid.partySize,
        { areaId: valid.areaId, guaranteed: valid.guaranteeArea },
        now,
        null,
        {},
        manager,
      );
      const row = await this.store.insertReservation(
        {
          businessId: caller.businessId,
          userId: null,
          code: await this.freshCode(caller.businessId, manager),
          status: 'confirmed',
          source: 'phone',
          linkId: null,
          partnerKey: null,
          partnerRef: null,
          startsAt,
          endsAt: placed.end,
          partySize: valid.partySize,
          areaId: placed.areaId,
          requestedAreaId: valid.areaId,
          areaGuaranteed: valid.guaranteeArea,
          guestName: valid.guestName,
          guestPhoneEncrypted: phone.envelope,
          guestPhoneIndex: phone.index,
          guestEmailEncrypted: null,
          specialRequests: valid.specialRequests,
          hostNote: null,
          holdExpiresAt: null,
          cardMethodId: null,
          cardHeldAt: null,
          policy: { ...policy },
          feeDueMinor: 0,
          feeCurrency: null,
          lateCancel: false,
          cancelledBy: null,
          confirmedAt: now,
        },
        manager,
      );
      return { row, already: false };
    });

    if (!outcome.already) await this.afterConfirmed(outcome.row, facts, PHONE_ACTOR);
    return this.phoneView(outcome.row, facts, inventory, outcome.already);
  }

  /**
   * The booking a caller names by its code, if it was made on the number they
   * call from — what the modify skill reads to keep the date when only the time
   * changes. 404 otherwise, the same answer as a code that does not exist.
   */
  async findByPhone(caller: PhoneCaller, code: string): Promise<PhoneReservation> {
    const phone = this.vault.seal('reservations.guest_phone', caller.phone);
    const row = await this.phoneRow(caller.businessId, code, phone.index);
    const facts = await this.capabilities.facts(caller.businessId);
    if (facts === undefined) throw notFound();
    return this.phoneView(row, facts, await this.inventory.load(facts), false);
  }

  /**
   * Move a booking on a call: the confirmation code the caller reads out
   * **and** the number they call from must both be the booking's. Caller ID can
   * be forged, and a code can be overheard; neither alone moves somebody's
   * table. Asks what `modify` asks — the owner's plan again (P61), the book's
   * rules, the card a larger party needs — through the same in-transaction half.
   */
  async modifyByPhone(
    caller: PhoneCaller,
    code: string,
    body: unknown,
    now = new Date(),
  ): Promise<PhoneReservation> {
    await this.assertFlag(caller.flags);
    const change = parse(ReservationModifySchema, body);
    const phone = this.vault.seal('reservations.guest_phone', caller.phone);
    const found = await this.phoneRow(caller.businessId, code, phone.index);
    if (!isModifiableReservation(found.status)) {
      throw new RestaurantRejectedError(
        'not_modifiable',
        `A ${found.status} reservation cannot be changed.`,
        { status: found.status },
      );
    }
    const facts = await this.phoneBookable(caller.businessId);
    const inventory = await this.inventory.load(facts);
    this.assertAccepting(inventory);
    const plan = planMove(found, change);

    const previous = { id: found.id, startsAt: found.startsAt };
    const row = await this.store.transaction(async (manager) => {
      await this.store.lockVenue(caller.businessId, manager);
      const locked = await this.store.lockReservation(found.id, manager);
      if (
        locked === null ||
        locked.businessId !== caller.businessId ||
        locked.guestPhoneIndex !== phone.index
      ) {
        throw notFound();
      }
      return this.moveIn(locked, plan, change, inventory, now, manager);
    });

    await this.afterMoved(row, previous, facts, PHONE_ACTOR, now);
    return this.phoneView(row, facts, inventory, false);
  }

  /**
   * Cancel a booking on a call — the code and the number, as `modifyByPhone`.
   * Never gated, like the guest's own cancel: the policy's window decides a
   * late fee, recorded and never charged (q537). A booking already cancelled
   * answers `already: true` rather than a refusal, so a repeated turn is heard
   * as done.
   */
  async cancelByPhone(
    caller: PhoneCaller,
    code: string,
    now = new Date(),
  ): Promise<PhoneReservation> {
    const phone = this.vault.seal('reservations.guest_phone', caller.phone);
    const found = await this.phoneRow(caller.businessId, code, phone.index);
    const facts = await this.capabilities.facts(caller.businessId);
    if (facts === undefined) throw notFound();
    const inventory = await this.inventory.load(facts);
    if (found.status === 'cancelled') return this.phoneView(found, facts, inventory, true);

    const cancelled = await this.store.transaction(async (manager) => {
      const locked = await this.store.lockReservation(found.id, manager);
      if (
        locked === null ||
        locked.businessId !== caller.businessId ||
        locked.guestPhoneIndex !== phone.index
      ) {
        throw notFound();
      }
      return this.cancelIn(locked, now, manager);
    });
    await this.afterGuestCancelled(cancelled, PHONE_ACTOR);
    return this.phoneView(cancelled.row, facts, inventory, false);
  }

  /* ================================================================ private */

  /** A published listing whose owner's plan allows reservations, with a zone. No account to ask about. */
  private async phoneBookable(businessId: string): Promise<ServiceProviderFacts> {
    const facts = await this.capabilities.facts(businessId);
    if (facts === undefined || !facts.published) throw notFound();
    if (!(await this.capabilities.allows(facts, 'reservations'))) throw notEligible();
    if (facts.timezone === null) throw noTimezone();
    return facts;
  }

  /** The booking a code names at this restaurant, if it was made on this number; else 404. */
  private async phoneRow(
    businessId: string,
    rawCode: string,
    phoneIndex: string,
  ): Promise<ReservationRow> {
    const code = normaliseReservationCode(rawCode);
    if (code === null) throw notFound();
    const row = await this.store.findByCode(businessId, code);
    if (row === null || row.guestPhoneIndex !== phoneIndex) throw notFound();
    return row;
  }

  private phoneView(
    row: ReservationRow,
    facts: ServiceProviderFacts,
    inventory: ReservationInventory,
    already: boolean,
  ): PhoneReservation {
    return {
      row,
      timezone: inventory.timezone ?? facts.timezone ?? 'UTC',
      areaName: inventory.areas.find((area) => area.id === row.areaId)?.name ?? null,
      already,
    };
  }

  /**
   * A booking's move, inside the caller's transaction and under the venue and
   * row locks: the room asked again for the new slot, the row written, and the
   * floor's tables let go when the slot or the party changed (P97a).
   */
  private async moveIn(
    locked: ReservationRow,
    plan: MovePlan,
    change: ReservationModify,
    inventory: ReservationInventory,
    now: Date,
    manager: EntityManager,
  ): Promise<ReservationRow> {
    if (!isModifiableReservation(locked.status)) {
      throw new RestaurantRejectedError(
        'not_modifiable',
        `A ${locked.status} reservation cannot be changed.`,
        { status: locked.status },
      );
    }
    const placed = await this.place(
      inventory,
      plan.startsAt,
      plan.partySize,
      { areaId: plan.areaId, guaranteed: plan.guaranteed },
      now,
      locked.id,
      {},
      manager,
    );
    const patch: ReservationPatch = {
      startsAt: plan.startsAt,
      endsAt: placed.end,
      partySize: plan.partySize,
      areaId: placed.areaId,
      requestedAreaId: plan.areaId,
      areaGuaranteed: plan.guaranteed,
      ...(change.specialRequests === undefined ? {} : { specialRequests: change.specialRequests }),
    };
    const moved =
      locked.startsAt.getTime() !== plan.startsAt.getTime() ||
      locked.endsAt.getTime() !== placed.end.getTime() ||
      locked.partySize !== plan.partySize;
    await this.store.updateReservation(locked.id, patch, manager);
    // P97a · `RST-2`: tables set aside for the old slot or party may not fit
    // the new one (or may now overlap another booking's), so the booking
    // loses them and the host sets it again.
    if (moved) await this.floor.deleteAssignmentsOf('reservation', locked.id, manager);
    return Object.assign(locked, patch);
  }

  /** Everything a move does after its transaction commits: timers, the notice, the event. */
  private async afterMoved(
    row: ReservationRow,
    previous: { readonly id: string; readonly startsAt: Date },
    facts: ServiceProviderFacts,
    actor: RestaurantActor,
    now: Date,
  ): Promise<void> {
    if (row.startsAt.getTime() !== previous.startsAt.getTime()) {
      await this.timers.cancelReminders(previous);
      await this.timers.scheduleReminders(row, now);
    }
    const key = `modified:${row.updatedAt.getTime()}:${row.startsAt.getTime()}:${row.partySize}`;
    await this.announcer.reservationUpdate(
      row,
      facts.name,
      this.contactOf(row),
      `Your reservation is now for ${row.partySize} at ${row.startsAt.toISOString()}.`,
      key,
    );
    if (actor.type !== 'business') {
      await this.announcer.staffReservation(row, facts.name, 'modified', key);
    }
    await this.announcer.reservationChanged(row, 'modified', actor);
    await this.partners.changed(row, 'modified');
  }

  /** The guest's cancel, inside the caller's transaction under the row lock. */
  private async cancelIn(
    locked: ReservationRow,
    now: Date,
    manager: EntityManager,
  ): Promise<{ row: ReservationRow; wasConfirmed: boolean }> {
    if (!canTransitionReservation(locked.status, 'cancelled')) {
      throw invalidTransition(locked.status, 'cancelled');
    }
    const charge =
      locked.status === 'held'
        ? { late: false, feeMinor: 0, currency: null }
        : cancellationCharge(locked.policy, locked.partySize, locked.startsAt, now);
    const patch: ReservationPatch = {
      status: 'cancelled',
      cancelledBy: 'guest',
      lateCancel: charge.late,
      feeDueMinor: charge.feeMinor,
      feeCurrency: charge.currency,
      closedAt: now,
    };
    await this.store.updateReservation(locked.id, patch, manager);
    return { row: Object.assign(locked, patch), wasConfirmed: locked.confirmedAt !== null };
  }

  private async afterGuestCancelled(
    cancelled: { readonly row: ReservationRow; readonly wasConfirmed: boolean },
    actor: RestaurantActor,
  ): Promise<void> {
    if (cancelled.wasConfirmed) {
      await this.timers.cancelReminders(cancelled.row);
      await this.partners.changed(cancelled.row, 'cancelled');
      const facts = await this.capabilities.facts(cancelled.row.businessId);
      await this.announcer.staffReservation(
        cancelled.row,
        facts?.name ?? 'your restaurant',
        'cancelled',
        'cancelled',
      );
    }
    await this.announcer.reservationChanged(cancelled.row, 'cancelled', actor);
  }

  private async assertFlag(flags: FlagContext): Promise<void> {
    if (!(await this.capabilities.flagOn(flags))) {
      throw new RestaurantRejectedError('disabled', 'Reservations are not available here yet.');
    }
  }

  /** A published listing whose owner's plan allows reservations, not run by this guest. */
  private async bookable(businessId: string, guestId: string): Promise<ServiceProviderFacts> {
    const facts = await this.capabilities.facts(businessId);
    if (facts === undefined || !facts.published) throw notFound();
    if (await this.capabilities.worksBook(guestId, businessId, true)) {
      throw new RestaurantRejectedError(
        'own_business',
        'You cannot book a table at your own restaurant.',
      );
    }
    if (!(await this.capabilities.allows(facts, 'reservations'))) throw notEligible();
    if (facts.timezone === null) throw noTimezone();
    return facts;
  }

  private assertAccepting(inventory: ReservationInventory): void {
    if (inventory.settings?.accepting !== true) {
      throw new RestaurantRejectedError(
        'not_accepting',
        'This restaurant is not taking reservations here right now.',
      );
    }
    // A restaurant with no active seating area has no inventory at all, and
    // every start would be refused `full` — "that time has just been taken",
    // which is untrue and unactionable (found by the P81a review). Its own
    // reason, so the guest is told to try another way and the dashboard can say
    // what is missing.
    if (!inventory.areas.some((area) => area.active)) {
      throw new RestaurantRejectedError(
        'unconfigured',
        'This restaurant has not finished setting up its seating, so nothing can be booked yet.',
      );
    }
  }

  /**
   * The table itself: holdings under the lock the caller's transaction takes
   * here, the pure rule, the refusal as a structured `slot_refused`.
   */
  private async place(
    inventory: ReservationInventory,
    startsAt: Date,
    partySize: number,
    preference: { areaId: string | null; guaranteed: boolean },
    now: Date,
    excludeId: string | null,
    options: { host?: boolean },
    manager: EntityManager,
  ): Promise<{ areaId: string; end: Date }> {
    await this.store.lockVenue(inventory.businessId, manager);
    // The longest a table is kept bounds every booking that could overlap.
    const window = new Date(startsAt.getTime() + 24 * MS_PER_HOUR);
    const holdings = await this.inventory.holdings(
      inventory.businessId,
      startsAt,
      window,
      now,
      excludeId,
      manager,
    );
    const context = this.inventory.contextFor(inventory, holdings, now, options);
    const fit = reservationFit(context, startsAt, partySize, preference);
    if (!fit.ok) {
      throw new RestaurantRejectedError('slot_refused', REFUSAL_MESSAGE[fit.refusal], {
        slot: fit.refusal,
        field: FIELD_OF[fit.refusal],
      });
    }
    return { areaId: fit.areaId, end: fit.end };
  }

  /**
   * A code no other booking at this business holds. Asked under the venue
   * lock, which every insert for this business takes, so the check and the
   * insert cannot be separated by another's insert.
   */
  private async freshCode(businessId: string, manager: EntityManager): Promise<string> {
    for (let attempt = 0; attempt < 10; attempt += 1) {
      const code = Array.from(
        { length: RESERVATION_CODE_LENGTH },
        () => RESERVATION_CODE_ALPHABET[randomInt(RESERVATION_CODE_ALPHABET.length)],
      ).join('');
      // oxlint-disable-next-line no-await-in-loop -- almost always one iteration.
      if (!(await this.store.isCodeTaken(businessId, code, manager))) return code;
    }
    /* c8 ignore next -- 31^6 codes per business; ten collisions in a row is a broken RNG. */
    throw new Error('could not find a free confirmation code');
  }

  private async afterConfirmed(
    row: ReservationRow,
    facts: ServiceProviderFacts,
    actor: RestaurantActor,
  ): Promise<void> {
    await this.timers.scheduleReminders(row);
    await this.announcer.reservationConfirmed(row, facts.name, this.contactOf(row));
    if (actor.type !== 'business') {
      await this.announcer.staffReservation(row, facts.name, 'confirmed', 'confirmed');
    }
    await this.announcer.reservationChanged(row, 'confirmed', actor);
    await this.partners.changed(row, 'confirmed');
  }

  private async ownRow(userId: string, reservationId: string): Promise<ReservationRow> {
    const row = await this.store.findReservation(reservationId);
    if (row === null || row.userId !== userId) throw notFound();
    return row;
  }

  private async lockedOwn(
    userId: string,
    reservationId: string,
    manager: EntityManager,
    inventory: ReservationInventory,
  ): Promise<ReservationRow> {
    // The venue lock first, then the row — the order every writer takes.
    await this.store.lockVenue(inventory.businessId, manager);
    const row = await this.store.lockReservation(reservationId, manager);
    if (row === null || row.userId !== userId) throw notFound();
    return row;
  }

  /**
   * The guest's own contact, opened for their notices. A damaged envelope sends
   * nothing to that channel.
   *
   * The opening itself lives in `guest-contact.ts` since P85d, because the
   * guest experience survey reaches the same guest through the same two
   * columns and a second copy of "which AAD, and what on failure" could decide
   * differently.
   */
  private contactOf(row: ReservationRow): GuestContact {
    return openGuestContact(this.vault, row, this.logger);
  }

  private async guestView(
    row: ReservationRow,
    facts: ServiceProviderFacts,
    inventory: ReservationInventory,
  ): Promise<Reservation> {
    return toReservation(row, {
      businessName: facts.name,
      areaName: inventory.areas.find((area) => area.id === row.areaId)?.name ?? null,
    });
  }

  private async areaName(row: ReservationRow): Promise<string | null> {
    if (row.areaId === null) return null;
    return (await this.areaNames([row])).get(row.areaId) ?? null;
  }

  private async areaNames(rows: readonly ReservationRow[]): Promise<Map<string, string>> {
    const names = new Map<string, string>();
    const businesses = [...new Set(rows.map((row) => row.businessId))];
    const areas = await Promise.all(businesses.map((id) => this.store.areasOf(id)));
    for (const area of areas.flat()) names.set(area.id, area.name);
    return names;
  }

  private async businessViews(
    businessId: string,
    rows: readonly ReservationRow[],
    facts: ServiceProviderFacts | undefined,
  ): Promise<BusinessReservation[]> {
    const [areas, histories] = await Promise.all([
      this.store.areasOf(businessId),
      this.store.guestHistories(
        businessId,
        rows.map((row) => ({ userId: row.userId, phoneIndex: row.guestPhoneIndex })),
      ),
    ]);
    const areaNames = new Map(areas.map((area) => [area.id, area.name]));
    return rows.map((row) => {
      const contact = this.contactOf(row);
      const key = guestKeyOf({ userId: row.userId, phoneIndex: row.guestPhoneIndex });
      return toBusinessReservation(row, {
        businessName: facts?.name ?? null,
        areaName: row.areaId === null ? null : (areaNames.get(row.areaId) ?? null),
        guestPhone: contact.phone,
        guestEmail: contact.email,
        guestHistory: (key === null ? undefined : histories.get(key)) ?? EMPTY_GUEST_HISTORY,
      });
    });
  }
}

/* -------------------------------------------------------------------------- */

const CHANGE_OF = {
  arrive: 'arrived',
  seat: 'seated',
  complete: 'completed',
  no_show: 'no_show',
  cancel: 'cancelled',
} as const satisfies Record<ReservationHostActionName, string>;

/** Where a modification moves a booking to, decided from the row before any lock. */
interface MovePlan {
  readonly startsAt: Date;
  readonly partySize: number;
  readonly areaId: string | null;
  readonly guaranteed: boolean;
}

/**
 * The booking's new slot, party and area: what the change names, else what it
 * has. A larger party the policy wants a card for, on a booking that holds
 * none, is refused — a card cannot be added by modifying.
 */
function planMove(found: ReservationRow, change: ReservationModify): MovePlan {
  const startsAt = change.startsAt === undefined ? found.startsAt : new Date(change.startsAt);
  const partySize = change.partySize ?? found.partySize;
  const areaId = change.areaId === undefined ? found.requestedAreaId : change.areaId;
  const guaranteed = areaId !== null && (change.guaranteeArea ?? found.areaGuaranteed);
  if (cardRequiredFor(found.policy, partySize) && found.cardMethodId === null) {
    throw new RestaurantRejectedError(
      'card_required',
      'A party this size needs a card held. Book again with a card to add guests.',
      { field: 'partySize' },
    );
  }
  return { startsAt, partySize, areaId, guaranteed };
}

const REFUSAL_MESSAGE: Readonly<Record<ReservationRefusal, string>> = {
  party_too_small: 'That party is smaller than this restaurant books.',
  party_too_large: 'That party is larger than this restaurant books online. Call them instead.',
  too_soon: 'That time is too soon to book.',
  too_far: 'That time is too far ahead to book.',
  not_in_shift: 'The restaurant does not seat at that time.',
  misaligned: 'That is not one of the times this restaurant offers.',
  area_unavailable: 'That area is full at that time.',
  full: 'That time has just been taken.',
};

const FIELD_OF: Readonly<Record<ReservationRefusal, string>> = {
  party_too_small: 'partySize',
  party_too_large: 'partySize',
  too_soon: 'startsAt',
  too_far: 'startsAt',
  not_in_shift: 'startsAt',
  misaligned: 'startsAt',
  area_unavailable: 'areaId',
  full: 'startsAt',
};

function notFound(): RestaurantRejectedError {
  return new RestaurantRejectedError('not_found', 'No such reservation.');
}

function notEligible(): RestaurantRejectedError {
  return new RestaurantRejectedError(
    'not_eligible',
    'This restaurant cannot take reservations right now.',
  );
}

function noTimezone(): RestaurantRejectedError {
  return new RestaurantRejectedError(
    'no_timezone',
    'This restaurant’s calendar has no time zone yet.',
  );
}

function invalidTransition(
  from: ReservationStatus,
  to: ReservationStatus,
): RestaurantRejectedError {
  return new RestaurantRejectedError(
    'invalid_transition',
    `A ${from} reservation cannot become ${to}.`,
    { from, to },
  );
}
