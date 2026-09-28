/**
 * The kiosk — feature map §22 row 4 (P81 · `RST-1`, ADR-089 §8; the full kiosk
 * P97b · `RST-2`, ADR-131 §8): "self check-in, language, party size, requests,
 * AI wait, queue position, SMS alert, sync with host".
 *
 * - **Languages.** A kiosk has its `locale` and up to five more `languages`;
 *   the screen is drawn in whichever the guest picks, and a party that joins
 *   in one gets its texts in it (`waitlist_parties.locale`). A language the
 *   kiosk does not offer is refused.
 * - **Requests** are keys from `kiosk.request_options`, so the host reads them
 *   in their own language — at joining and at check-in.
 * - **AI wait and place in line.** Joining quotes the wait through the model
 *   once (P81); `GET /kiosk/waitlist/:partyId` shows the place and that quote
 *   afterwards and never asks the model again — a public read.
 * - **Host sync.** The session carries the floor as counts (free tables, the
 *   largest), and a party's read says when the host has called it.
 * - **Email capture.** A guest who leaves a number may leave an address with
 *   their consent; it goes to the guestbook under that number.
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
  KioskWaitlistJoinSchema,
  KioskWriteSchema,
  kioskFloorOf,
  type FlagContext,
  type Kiosk,
  type KioskCheckInResult,
  type KioskCreated,
  type KioskFloor,
  type KioskPartyStatus,
  type KioskSession,
  type KioskWaitlistResult,
} from '@jeiger/contracts';

import {
  hashBearerToken,
  looksLikeBearerToken,
  mintBearerToken,
} from '../../../common/bearer-token.js';
import { ConfigStore } from '../../config/config-store.service.js';
import type { RestaurantKioskRow } from '../entities/restaurant.entities.js';
import { GuestManagerStore } from '../guest-manager/guest-manager.store.js';
import { GuestbookService } from '../guest-manager/guestbook.service.js';
import { TableCommitments } from '../guest-manager/table-commitments.service.js';
import { assertGuestRequests } from '../guest-requests.js';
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
    private readonly config: ConfigStore,
    private readonly floor: GuestManagerStore,
    private readonly commitments: TableCommitments,
    private readonly guestbook: GuestbookService,
  ) {}

  /* ------------------------------------------------------------ dashboard */

  async create(businessId: string, body: unknown, actorId: string): Promise<KioskCreated> {
    const write = parse(KioskWriteSchema, body);
    const token = mintBearerToken();
    const row = await this.store.insertKiosk({
      businessId,
      name: write.name,
      locale: write.locale,
      languages: write.languages,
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

  async session(
    kiosk: RestaurantKioskRow,
    flags: FlagContext,
    now = new Date(),
  ): Promise<KioskSession> {
    const facts = await this.assertAllowed(kiosk, flags);
    const [waitlist, requestOptions, floor] = await Promise.all([
      this.waitlist.summary(kiosk.businessId, flags),
      this.config.get('kiosk.request_options'),
      this.floorNow(kiosk.businessId, now),
    ]);
    return {
      kioskId: kiosk.id,
      businessId: kiosk.businessId,
      businessName: facts.name,
      locale: kiosk.locale,
      languages: languagesOf(kiosk),
      requestOptions: [...requestOptions],
      waitlist,
      floor,
    };
  }

  async joinWaitlist(
    kiosk: RestaurantKioskRow,
    body: unknown,
    flags: FlagContext,
    now = new Date(),
  ): Promise<KioskWaitlistResult> {
    await this.assertAllowed(kiosk, flags);
    const { locale, email, emailConsent: _consent, ...join } = parse(KioskWaitlistJoinSchema, body);
    if (locale !== null && !languagesOf(kiosk).includes(locale)) {
      throw new RestaurantRejectedError('invalid', 'This kiosk does not offer that language.', {
        field: 'locale',
      });
    }
    const result = await this.waitlist.join(
      {
        userId: null,
        flags,
        source: 'kiosk',
        actor: { type: 'business', id: kiosk.businessId },
        locale,
      },
      kiosk.businessId,
      join,
      now,
    );
    if (email !== null) {
      const party = await this.store.findParty(result.party.id);
      if (party?.guestPhoneIndex != null) {
        await this.guestbook.captureAtKiosk(kiosk.businessId, party.guestPhoneIndex, email, now);
      }
    }
    return {
      partyId: result.party.id,
      position: result.party.position,
      quotedWaitMinutes: result.party.quotedWaitMinutes,
      quotedSource: result.party.quotedSource,
      smsUpdates: join.phone !== null,
    };
  }

  /** A party this kiosk's business took at a kiosk: its place, and whether the host called it. */
  async partyStatus(
    kiosk: RestaurantKioskRow,
    partyId: string,
    flags: FlagContext,
    now = new Date(),
  ): Promise<KioskPartyStatus> {
    await this.assertAllowed(kiosk, flags);
    return this.waitlist.kioskStatus(kiosk.businessId, partyId, now);
  }

  async checkIn(
    kiosk: RestaurantKioskRow,
    body: unknown,
    flags: FlagContext,
    now = new Date(),
  ): Promise<KioskCheckInResult> {
    await this.assertAllowed(kiosk, flags);
    const request = parse(KioskCheckInSchema, body);
    await assertGuestRequests(this.config, request.requests);
    return this.reservations.checkInByCode(kiosk.businessId, request.code, now, request.requests);
  }

  /**
   * The floor as a walk-in may be told it — counts only. A venue with no
   * tables, or a floor that cannot be read, is `null`: the kiosk then shows
   * the line and nothing about tables, which is P81's kiosk exactly.
   */
  private async floorNow(businessId: string, now: Date): Promise<KioskFloor | null> {
    try {
      const tables = (await this.floor.listTables(businessId)).filter(
        (table) => table.archivedAt === null,
      );
      if (tables.length === 0) return null;
      const [commitments, horizon] = await Promise.all([
        this.commitments.ofBusiness(businessId, now),
        this.config.get('kiosk.free_table_horizon_minutes'),
      ]);
      return kioskFloorOf(tables, commitments, now, horizon);
    } catch {
      return null;
    }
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

/** Every language a kiosk's screen may be drawn in, its own first. */
function languagesOf(kiosk: RestaurantKioskRow): string[] {
  return [kiosk.locale, ...(kiosk.languages ?? []).filter((language) => language !== kiosk.locale)];
}
