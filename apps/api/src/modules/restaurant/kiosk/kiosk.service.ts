/**
 * Kiosk self check-in basics — feature map §22 row 4 (P81 · `RST-1`; ADR-089
 * §8): "self check-in, language, party size, requests, AI wait, queue
 * position, SMS alert, sync with host". The full kiosk (device entitlement,
 * languages, host sync) is P97's.
 *
 * - **A device, not a person.** The business creates one from its dashboard
 *   behind `@Requires('kiosk')` and is shown its token once; revoking is never
 *   gated. See `KioskGuard`.
 * - **Every request re-asks `can('kiosk')`** on the owner's plan (and, to join
 *   the waitlist, `can('reservations')` through the waitlist itself): the P61
 *   rule, because a tablet outlives a plan.
 * - **What it does is the same code the app runs**: joining is
 *   `WaitlistService.join` with `source: 'kiosk'` (a walk-in has no account, so
 *   the status link goes by SMS), checking in is
 *   `ReservationService.checkInByCode`. "Sync with host" is the dashboard
 *   reading the same rows.
 * - **The screen is public**: a check-in answers no name and no contact.
 */

import { Injectable } from '@nestjs/common';
import {
  KioskCheckInSchema,
  KioskWriteSchema,
  type FlagContext,
  type Kiosk,
  type KioskCheckInResult,
  type KioskCreated,
  type KioskSession,
  type KioskWaitlistResult,
} from '@jeiger/contracts';

import {
  hashBearerToken,
  looksLikeBearerToken,
  mintBearerToken,
} from '../../../common/bearer-token.js';
import type { RestaurantKioskRow } from '../entities/restaurant.entities.js';
import { RestaurantCapabilities } from '../restaurant-capabilities.service.js';
import { RestaurantRejectedError, parse } from '../restaurant.errors.js';
import { RestaurantStore } from '../restaurant.store.js';
import { toKiosk } from '../restaurant.views.js';
import { ReservationService } from '../reservations/reservation.service.js';
import { WaitlistService } from '../waitlist/waitlist.service.js';

/** A kiosk's `last_seen_at` is written at most this often. */
const TOUCH_INTERVAL_MS = 60_000;

@Injectable()
export class KioskService {
  constructor(
    private readonly store: RestaurantStore,
    private readonly capabilities: RestaurantCapabilities,
    private readonly waitlist: WaitlistService,
    private readonly reservations: ReservationService,
  ) {}

  /* ------------------------------------------------------------ dashboard */

  async create(businessId: string, body: unknown, actorId: string): Promise<KioskCreated> {
    const write = parse(KioskWriteSchema, body);
    const token = mintBearerToken();
    const row = await this.store.insertKiosk({
      businessId,
      name: write.name,
      locale: write.locale,
      tokenHash: token.hash,
      createdBy: actorId,
    });
    return { kiosk: toKiosk(row), token: token.token };
  }

  async list(businessId: string): Promise<Kiosk[]> {
    return (await this.store.kiosksOf(businessId)).map(toKiosk);
  }

  async revoke(businessId: string, kioskId: string, now = new Date()): Promise<Kiosk[]> {
    if (!(await this.store.revokeKiosk(businessId, kioskId, now))) {
      throw new RestaurantRejectedError('not_found', 'No such active kiosk.');
    }
    return this.list(businessId);
  }

  /* --------------------------------------------------------------- device */

  /** The active kiosk this token names, or null. Touches `last_seen_at`. */
  async authenticate(token: unknown, now = new Date()): Promise<RestaurantKioskRow | null> {
    if (!looksLikeBearerToken(token)) return null;
    const kiosk = await this.store.kioskByTokenHash(hashBearerToken(token));
    if (kiosk === null || !kiosk.active) return null;
    if (
      kiosk.lastSeenAt === null ||
      now.getTime() - kiosk.lastSeenAt.getTime() > TOUCH_INTERVAL_MS
    ) {
      await this.store.touchKiosk(kiosk.id, now);
    }
    return kiosk;
  }

  async session(kiosk: RestaurantKioskRow, flags: FlagContext): Promise<KioskSession> {
    const facts = await this.assertAllowed(kiosk, flags);
    return {
      kioskId: kiosk.id,
      businessId: kiosk.businessId,
      businessName: facts.name,
      locale: kiosk.locale,
      waitlist: await this.waitlist.summary(kiosk.businessId, flags),
    };
  }

  async joinWaitlist(
    kiosk: RestaurantKioskRow,
    body: unknown,
    flags: FlagContext,
    now = new Date(),
  ): Promise<KioskWaitlistResult> {
    await this.assertAllowed(kiosk, flags);
    const result = await this.waitlist.join(
      {
        userId: null,
        flags,
        source: 'kiosk',
        actor: { type: 'business', id: kiosk.businessId },
      },
      kiosk.businessId,
      body,
      now,
    );
    return {
      partyId: result.party.id,
      position: result.party.position,
      quotedWaitMinutes: result.party.quotedWaitMinutes,
      quotedSource: result.party.quotedSource,
      smsUpdates: typeof (body as { phone?: unknown }).phone === 'string',
    };
  }

  async checkIn(
    kiosk: RestaurantKioskRow,
    body: unknown,
    flags: FlagContext,
    now = new Date(),
  ): Promise<KioskCheckInResult> {
    await this.assertAllowed(kiosk, flags);
    const request = parse(KioskCheckInSchema, body);
    return this.reservations.checkInByCode(kiosk.businessId, request.code, now);
  }

  private async assertAllowed(kiosk: RestaurantKioskRow, flags: FlagContext) {
    const facts = await this.capabilities.facts(kiosk.businessId);
    if (!(await this.capabilities.flagOn(flags)) || facts === undefined) {
      throw new RestaurantRejectedError('disabled', 'This kiosk is not available right now.');
    }
    if (!(await this.capabilities.allows(facts, 'kiosk'))) {
      throw new RestaurantRejectedError(
        'not_eligible',
        'This restaurant’s plan does not include the kiosk. Please see the host.',
      );
    }
    return facts;
  }
}
