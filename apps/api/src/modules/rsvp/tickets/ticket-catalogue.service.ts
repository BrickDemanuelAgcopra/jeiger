/**
 * What an organizer sells: tiers and promo codes — `RSVP-4` (P86b; feature map
 * §14 row 5; ADR-104).
 *
 * ## Nothing goes on sale that nobody can be paid for
 *
 * The one rule P76 states for gifts and P77 for settlements, applied here:
 * **refuse the sale unless the payee can be paid.** A tier moves to `on_sale`
 * only while the organizer holds a payouts-enabled Connect account
 * (`PAYOUT_ACCOUNTS`), because money held for a payee that may never exist is a
 * liability with no owner. It is asked at the moment the organizer decides —
 * not when JEIGER later pays — which is the P44 rule about when to ask a
 * capability the platform exercises on somebody's behalf.
 *
 * ## The event says whether it is paid; the tiers say what it costs
 *
 * `events.is_paid` has existed since P43 and is already gated on
 * `event.ticketing` at creation. This module reads it rather than inferring one
 * from whether a tier exists: an event with a draft tier is not a paid event,
 * and an event that says it is paid and has no tier yet is a page that should
 * say so.
 *
 * ## A price bound that ships as no bound
 *
 * `ticket.price_limits` has **no default** (feature map §14 names the control
 * and no number), and an unset key is read through a `try`/`catch` as "no
 * rule" — the `review.recommendation_thresholds` posture, because a number here
 * refuses an organizer a price somebody invented for them.
 */

import { Inject, Injectable } from '@nestjs/common';
import {
  type TicketPromo,
  type TicketPromoInput,
  type TicketTier,
  type TicketTierInput,
} from '@jeiger/contracts';

import { AuditService } from '../../config/audit.service.js';
import { ConfigStore } from '../../config/config-store.service.js';
import {
  PAYOUT_ACCOUNTS,
  type PayoutAccountsPort,
} from '../../commerce/connect/payout-accounts.port.js';
import {
  EVENT_RSVPS,
  type EventRsvpFacts,
  type EventRsvpsPort,
} from '../../event/rsvps/event-rsvps.port.js';
import { RsvpRejectedError, rsvpNotFound } from '../rsvp-errors.js';
import { configContextOf, type RsvpActor } from '../rsvp.types.js';
import { TicketStore, minorUnits } from './ticket.store.js';
import type { TicketPromoRow, TicketTierRow } from './ticket.entity.js';
import { toPromoView, toTierView } from './ticket-views.mapper.js';

/** The audit actions an organizer's catalogue decisions write. */
export const TICKET_AUDIT_ACTIONS = {
  tierCreate: 'rsvp.ticket_tier.create',
  tierUpdate: 'rsvp.ticket_tier.update',
  tierDelete: 'rsvp.ticket_tier.delete',
  promoCreate: 'rsvp.promo_code.create',
  promoUpdate: 'rsvp.promo_code.update',
  promoDelete: 'rsvp.promo_code.delete',
} as const;

@Injectable()
export class TicketCatalogueService {
  constructor(
    private readonly store: TicketStore,
    @Inject(EVENT_RSVPS) private readonly events: EventRsvpsPort,
    @Inject(PAYOUT_ACCOUNTS) private readonly payouts: PayoutAccountsPort,
    private readonly config: ConfigStore,
    private readonly audit: AuditService,
  ) {}

  /*
   * ------------------------------------------------------------------- tiers
   */

  /**
   * The tiers a **buyer** may see: everything on sale, with what is left.
   *
   * A draft tier is the organizer's working copy and is not on this list; an
   * `off_sale` one is, so a page can say "sold out" rather than silently losing
   * a row somebody linked to.
   */
  async publicTiers(
    viewerId: string | null,
    eventId: string,
    now: Date = new Date(),
  ): Promise<TicketTier[]> {
    const facts = await this.events.visibleTo(viewerId, eventId);
    if (facts === undefined) throw rsvpNotFound();
    const [rows, sold] = await Promise.all([
      this.store.listTiers(eventId),
      this.store.tierSold(eventId, now),
    ]);
    return rows
      .filter((row) => row.status !== 'draft')
      .map((row) => toTierView(row, sold.get(row.id) ?? 0));
  }

  /** Every tier, drafts included — the organizer's. */
  async tiers(actor: RsvpActor, eventId: string, now: Date = new Date()): Promise<TicketTier[]> {
    await this.loadManaged(actor.userId, eventId);
    const [rows, sold] = await Promise.all([
      this.store.listTiers(eventId),
      this.store.tierSold(eventId, now),
    ]);
    return rows.map((row) => toTierView(row, sold.get(row.id) ?? 0));
  }

  async createTier(actor: RsvpActor, eventId: string, input: TicketTierInput): Promise<TicketTier> {
    const facts = await this.loadPaidEvent(actor.userId, eventId);
    const limit = await this.config.get('ticket.max_tiers_per_event', configContextOf(actor));
    if ((await this.store.countTiers(eventId)) >= limit) {
      throw new RsvpRejectedError('too_many_tiers', 'This event already has its tiers.', { limit });
    }
    await this.assertPrice(actor, input.priceMinor, input.earlyBirdPriceMinor ?? null);
    if (input.status === 'on_sale') await this.assertPayable(facts);

    const row = await this.store.insertTier({
      eventId,
      name: input.name,
      description: input.description ?? null,
      currency: facts.currency,
      priceMinor: String(input.priceMinor),
      earlyBirdPriceMinor:
        input.earlyBirdPriceMinor == null ? null : String(input.earlyBirdPriceMinor),
      earlyBirdUntil: input.earlyBirdUntil == null ? null : new Date(input.earlyBirdUntil),
      quantity: input.quantity ?? null,
      maxPerOrder: input.maxPerOrder,
      salesStartAt: input.salesStartAt == null ? null : new Date(input.salesStartAt),
      salesEndAt: input.salesEndAt == null ? null : new Date(input.salesEndAt),
      position: input.position,
      status: input.status,
      createdBy: actor.userId,
    });
    await this.audit.record({
      actorId: actor.userId,
      action: TICKET_AUDIT_ACTIONS.tierCreate,
      entityType: 'event',
      entityId: eventId,
      before: {},
      after: tierAuditShape(row),
    });
    return toTierView(row, 0);
  }

  async updateTier(
    actor: RsvpActor,
    eventId: string,
    tierId: string,
    input: TicketTierInput,
    now: Date = new Date(),
  ): Promise<TicketTier> {
    const facts = await this.loadPaidEvent(actor.userId, eventId);
    const before = await this.loadTier(eventId, tierId);
    await this.assertPrice(actor, input.priceMinor, input.earlyBirdPriceMinor ?? null);
    if (input.status === 'on_sale') await this.assertPayable(facts);

    /*
     * **A tier with sales may not be repriced.** A receipt does not change
     * under somebody, and a line carries the price it was bought at, so the
     * arithmetic would survive — but a page that showed a different price to
     * two buyers of the same ticket is a promise the platform did not keep.
     * Everything that is not the price stays editable, including the status, so
     * an organizer can always stop selling.
     */
    const sold = (await this.store.tierSold(eventId, now)).get(tierId) ?? 0;
    if (sold > 0 && priceChanged(before, input)) {
      throw new RsvpRejectedError(
        'tier_has_sales',
        'This tier has already sold tickets, so its price cannot change.',
        { sold },
      );
    }

    await this.store.patchTier(tierId, {
      name: input.name,
      description: input.description ?? null,
      priceMinor: String(input.priceMinor),
      earlyBirdPriceMinor:
        input.earlyBirdPriceMinor == null ? null : String(input.earlyBirdPriceMinor),
      earlyBirdUntil: input.earlyBirdUntil == null ? null : new Date(input.earlyBirdUntil),
      quantity: input.quantity ?? null,
      maxPerOrder: input.maxPerOrder,
      salesStartAt: input.salesStartAt == null ? null : new Date(input.salesStartAt),
      salesEndAt: input.salesEndAt == null ? null : new Date(input.salesEndAt),
      position: input.position,
      status: input.status,
    });
    const after = await this.loadTier(eventId, tierId);
    await this.audit.record({
      actorId: actor.userId,
      action: TICKET_AUDIT_ACTIONS.tierUpdate,
      entityType: 'event',
      entityId: eventId,
      before: tierAuditShape(before),
      after: tierAuditShape(after),
    });
    return toTierView(after, sold);
  }

  /** Delete a tier nobody has bought. One that has sales is taken `off_sale` instead. */
  async deleteTier(
    actor: RsvpActor,
    eventId: string,
    tierId: string,
    now: Date = new Date(),
  ): Promise<void> {
    await this.loadManaged(actor.userId, eventId);
    const tier = await this.loadTier(eventId, tierId);
    const sold = (await this.store.tierSold(eventId, now)).get(tierId) ?? 0;
    if (sold > 0) {
      throw new RsvpRejectedError(
        'tier_has_sales',
        'This tier has sold tickets. Take it off sale instead of deleting it.',
        { sold },
      );
    }
    await this.store.deleteTier(tierId);
    await this.audit.record({
      actorId: actor.userId,
      action: TICKET_AUDIT_ACTIONS.tierDelete,
      entityType: 'event',
      entityId: eventId,
      before: tierAuditShape(tier),
      after: {},
    });
  }

  /*
   * ------------------------------------------------------------ promo codes
   */

  async promos(actor: RsvpActor, eventId: string): Promise<TicketPromo[]> {
    await this.loadManaged(actor.userId, eventId);
    return (await this.store.listPromos(eventId)).map(toPromoView);
  }

  async createPromo(
    actor: RsvpActor,
    eventId: string,
    input: TicketPromoInput,
  ): Promise<TicketPromo> {
    await this.loadPaidEvent(actor.userId, eventId);
    const limit = await this.config.get('ticket.max_promo_codes_per_event', configContextOf(actor));
    if ((await this.store.countPromos(eventId)) >= limit) {
      throw new RsvpRejectedError('too_many_promo_codes', 'This event already has its codes.', {
        limit,
      });
    }
    if ((await this.store.findPromoByCode(eventId, input.code)) !== null) {
      throw new RsvpRejectedError('promo_code_taken', 'That code is already in use here.');
    }
    await this.assertTiersExist(eventId, input.tierIds);

    const row = await this.store.insertPromo({
      eventId,
      code: input.code,
      kind: input.kind,
      value: input.value,
      maxRedemptions: input.maxRedemptions ?? null,
      maxPerUser: input.maxPerUser,
      startsAt: input.startsAt == null ? null : new Date(input.startsAt),
      expiresAt: input.expiresAt == null ? null : new Date(input.expiresAt),
      tierIds: input.tierIds,
      active: input.active,
      createdBy: actor.userId,
    });
    await this.audit.record({
      actorId: actor.userId,
      action: TICKET_AUDIT_ACTIONS.promoCreate,
      entityType: 'event',
      entityId: eventId,
      before: {},
      after: promoAuditShape(row),
    });
    return toPromoView(row);
  }

  /**
   * Edit a code. **The code itself is not editable**: it is the thing people
   * have been given, and changing it would silently break every link and poster
   * carrying it. Deactivating and issuing another is the honest move.
   */
  async updatePromo(
    actor: RsvpActor,
    eventId: string,
    promoId: string,
    input: TicketPromoInput,
  ): Promise<TicketPromo> {
    await this.loadPaidEvent(actor.userId, eventId);
    const before = await this.loadPromo(eventId, promoId);
    await this.assertTiersExist(eventId, input.tierIds);

    await this.store.patchPromo(promoId, {
      kind: input.kind,
      value: input.value,
      maxRedemptions: input.maxRedemptions ?? null,
      maxPerUser: input.maxPerUser,
      startsAt: input.startsAt == null ? null : new Date(input.startsAt),
      expiresAt: input.expiresAt == null ? null : new Date(input.expiresAt),
      tierIds: input.tierIds,
      active: input.active,
    });
    const after = await this.loadPromo(eventId, promoId);
    await this.audit.record({
      actorId: actor.userId,
      action: TICKET_AUDIT_ACTIONS.promoUpdate,
      entityType: 'event',
      entityId: eventId,
      before: promoAuditShape(before),
      after: promoAuditShape(after),
    });
    return toPromoView(after);
  }

  async deletePromo(actor: RsvpActor, eventId: string, promoId: string): Promise<void> {
    await this.loadManaged(actor.userId, eventId);
    const promo = await this.loadPromo(eventId, promoId);
    await this.store.deletePromo(promoId);
    await this.audit.record({
      actorId: actor.userId,
      action: TICKET_AUDIT_ACTIONS.promoDelete,
      entityType: 'event',
      entityId: eventId,
      before: promoAuditShape(promo),
      after: {},
    });
  }

  /*
   * ----------------------------------------------------------------- shared
   */

  /** A tier by id, **scoped to its event**: an id from another event is a 404. */
  async loadTier(eventId: string, tierId: string): Promise<TicketTierRow> {
    const tier = await this.store.findTier(tierId);
    if (tier === null || tier.eventId !== eventId) {
      throw new RsvpRejectedError('tier_not_found', 'No such ticket tier.');
    }
    return tier;
  }

  private async loadPromo(eventId: string, promoId: string): Promise<TicketPromoRow> {
    const promo = await this.store.findPromo(promoId);
    if (promo === null || promo.eventId !== eventId) {
      throw new RsvpRejectedError('not_found', 'No such promo code.');
    }
    return promo;
  }

  private async loadManaged(userId: string, eventId: string): Promise<EventRsvpFacts> {
    if ((await this.events.roleOf(userId, eventId)) !== 'editor') throw rsvpNotFound();
    const facts = await this.events.factsFor(eventId);
    if (facts === undefined) throw rsvpNotFound();
    return facts;
  }

  private async loadPaidEvent(userId: string, eventId: string): Promise<EventRsvpFacts> {
    const facts = await this.loadManaged(userId, eventId);
    if (!facts.isPaid) {
      throw new RsvpRejectedError(
        'event_not_paid',
        'Turn this event on as a paid event before selling tickets.',
      );
    }
    return facts;
  }

  /** P76's rule: nobody is sold anything until the person who would be paid can be. */
  private async assertPayable(facts: EventRsvpFacts): Promise<void> {
    const organizerId = facts.organizerUserId;
    const account =
      organizerId === null ? null : await this.payouts.payableAccount('user', organizerId);
    if (account === null) {
      throw new RsvpRejectedError(
        'payouts_unavailable',
        'Set up payouts before putting tickets on sale.',
      );
    }
  }

  /**
   * `ticket.price_limits` is unset on a shipped platform, and an unset key is
   * "no rule" here rather than a refusal (the P85c posture).
   */
  private async assertPrice(
    actor: RsvpActor,
    priceMinor: number,
    earlyBirdMinor: number | null,
  ): Promise<void> {
    let limits: { minMinor: number; maxMinor: number } | undefined;
    try {
      limits = await this.config.get('ticket.price_limits', configContextOf(actor));
    } catch {
      return;
    }
    if (limits === undefined) return;
    // The early-bird price is a price somebody pays, so the floor applies to it
    // too — a "£0.01 early bird" is exactly what a floor exists to refuse.
    for (const value of [priceMinor, ...(earlyBirdMinor === null ? [] : [earlyBirdMinor])]) {
      if (value < limits.minMinor || value > limits.maxMinor) {
        throw new RsvpRejectedError(
          'price_out_of_range',
          'That price is outside what is allowed.',
          {
            minMinor: limits.minMinor,
            maxMinor: limits.maxMinor,
          },
        );
      }
    }
  }

  /** A code scoped to a tier that is not on this event would discount nothing, for ever. */
  private async assertTiersExist(eventId: string, tierIds: readonly string[]): Promise<void> {
    if (tierIds.length === 0) return;
    const known = new Set((await this.store.listTiers(eventId)).map((tier) => tier.id));
    for (const tierId of tierIds) {
      if (!known.has(tierId)) {
        throw new RsvpRejectedError('tier_not_found', 'That code names a tier on another event.');
      }
    }
  }
}

function priceChanged(before: TicketTierRow, input: TicketTierInput): boolean {
  const earlyBird = input.earlyBirdPriceMinor ?? null;
  return (
    minorUnits(before.priceMinor) !== input.priceMinor ||
    (before.earlyBirdPriceMinor === null ? null : minorUnits(before.earlyBirdPriceMinor)) !==
      earlyBird ||
    (before.earlyBirdUntil?.toISOString() ?? null) !== (input.earlyBirdUntil ?? null)
  );
}

function tierAuditShape(row: TicketTierRow): Record<string, unknown> {
  return {
    id: row.id,
    name: row.name,
    status: row.status,
    priceMinor: minorUnits(row.priceMinor),
    earlyBirdPriceMinor:
      row.earlyBirdPriceMinor === null ? null : minorUnits(row.earlyBirdPriceMinor),
    earlyBirdUntil: row.earlyBirdUntil?.toISOString() ?? null,
    quantity: row.quantity,
    maxPerOrder: row.maxPerOrder,
    salesStartAt: row.salesStartAt?.toISOString() ?? null,
    salesEndAt: row.salesEndAt?.toISOString() ?? null,
  };
}

function promoAuditShape(row: TicketPromoRow): Record<string, unknown> {
  return {
    id: row.id,
    code: row.code,
    kind: row.kind,
    value: row.value,
    maxRedemptions: row.maxRedemptions,
    maxPerUser: row.maxPerUser,
    startsAt: row.startsAt?.toISOString() ?? null,
    expiresAt: row.expiresAt?.toISOString() ?? null,
    tierIds: row.tierIds,
    active: row.active,
  };
}
