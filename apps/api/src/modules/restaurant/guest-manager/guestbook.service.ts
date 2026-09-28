/**
 * The guestbook: guest profiles, visit notes and email capture (P97b ·
 * `RST-2`; feature map §22 row 3 "visit notes, guest profiles/guestbook, email
 * capture"; ADR-131 §1–§2).
 *
 * ## The book is the guestbook
 *
 * A guest is somebody the book has seen — a reservation that was more than a
 * hold, or a party in the line — keyed exactly as P81's record keys them (the
 * account, else the number's blind index). Their record ("visits, no-shows,
 * late cancels") is P81's own `guestHistories`, so the book and the guestbook
 * can never disagree about a guest. What the Guest Manager adds — tags, a
 * standing note, an address left with consent — is a `restaurant_guests` row
 * created on first write; a guest nobody has written about has no row and is in
 * the guestbook all the same.
 *
 * ## What is gated
 *
 * Writing a profile, capturing an address and writing a visit note are what
 * the add-on sells, so each asks `can('guest_manager')` of the **owner** here
 * (ADR-130 §2, q868) as well as of the caller at the route. Reading is not
 * gated, and nor is forgetting an address: a lapsed add-on must not keep a
 * guest's address in a book nobody may edit.
 */

import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  GUEST_VISITS_SHOWN,
  GuestEmailCaptureSchema,
  GuestIdSchema,
  GuestProfileWriteSchema,
  GuestbookQuerySchema,
  SeatingNoteSchema,
  type GuestbookEntry,
  type GuestProfile,
  type TableSeating,
} from '@jeiger/contracts';

import { CONTACT_VAULT, type ContactVault } from '../../identity/crypto/contact-vault.port.js';
import { RestaurantCapabilities } from '../restaurant-capabilities.service.js';
import { RestaurantRejectedError, parse } from '../restaurant.errors.js';
import { RestaurantStore, guestKeyOf } from '../restaurant.store.js';
import { EMPTY_GUEST_HISTORY } from '../restaurant.views.js';
import { GuestManagerStore } from './guest-manager.store.js';
import { toTableSeating } from './guest-manager.views.js';
import {
  GuestOperationsStore,
  type GuestbookRow,
  type GuestProfileRow,
  type KnownGuest,
} from './guest-operations.store.js';

@Injectable()
export class GuestbookService {
  private readonly logger = new Logger(GuestbookService.name);

  constructor(
    private readonly store: GuestOperationsStore,
    private readonly floor: GuestManagerStore,
    private readonly restaurant: RestaurantStore,
    private readonly capabilities: RestaurantCapabilities,
    @Inject(CONTACT_VAULT) private readonly vault: ContactVault,
  ) {}

  /* ------------------------------------------------------------------ reads */

  async list(
    businessId: string,
    rawQuery: unknown,
  ): Promise<{ items: GuestbookEntry[]; total: number }> {
    const query = parse(GuestbookQuerySchema, rawQuery);
    const page = await this.store.guestbook(businessId, query.search ?? null, {
      limit: query.limit,
      offset: query.offset,
    });
    const histories = await this.restaurant.guestHistories(businessId, page.items);
    return {
      items: page.items.map((row) => this.entryOf(row, row.profile, histories)),
      total: page.total,
    };
  }

  async get(businessId: string, rawGuestId: string): Promise<GuestProfile> {
    const guest = await this.known(businessId, rawGuestId);
    const [profile, histories, visits] = await Promise.all([
      this.store.profile(businessId, guest.guestId),
      this.restaurant.guestHistories(businessId, [guest]),
      this.store.visitsOf(businessId, guest, GUEST_VISITS_SHOWN),
    ]);
    return {
      ...this.entryOf(guest, profile, histories),
      note: profile?.note ?? null,
      email: this.openEmail(guest.guestId, profile),
      emailConsentAt: profile?.emailConsentAt?.toISOString() ?? null,
      visits: visits.map((visit) => ({
        kind: visit.kind,
        id: visit.id,
        at: visit.at.toISOString(),
        partySize: visit.partySize,
        status: visit.status,
        visitNote: visit.visitNote,
      })),
    };
  }

  /* ----------------------------------------------------------------- writes */

  /** Tags and a standing note — the whole profile, replaced. */
  async saveProfile(
    businessId: string,
    rawGuestId: string,
    body: unknown,
    actorId: string,
  ): Promise<GuestProfile> {
    const write = parse(GuestProfileWriteSchema, body);
    await this.capabilities.assertGuestManager(businessId);
    const guest = await this.known(businessId, rawGuestId);
    await this.store.saveProfile(businessId, guest, write, actorId);
    return this.get(businessId, guest.guestId);
  }

  /** Email capture: an address the guest gave, with their consent. */
  async captureEmail(
    businessId: string,
    rawGuestId: string,
    body: unknown,
    actorId: string,
    now = new Date(),
  ): Promise<GuestProfile> {
    const capture = parse(GuestEmailCaptureSchema, body);
    await this.capabilities.assertGuestManager(businessId);
    const guest = await this.known(businessId, rawGuestId);
    const sealed = this.vault.seal('restaurant_guests.email', capture.email);
    await this.store.saveEmail(
      businessId,
      guest,
      { envelope: sealed.envelope, consentAt: now },
      actorId,
    );
    return this.get(businessId, guest.guestId);
  }

  /** Forget the address (consent withdrawn). Never gated. */
  async forgetEmail(
    businessId: string,
    rawGuestId: string,
    actorId: string,
  ): Promise<GuestProfile> {
    const guest = await this.known(businessId, rawGuestId);
    if ((await this.store.profile(businessId, guest.guestId))?.emailEncrypted != null) {
      await this.store.saveEmail(businessId, guest, null, actorId);
    }
    return this.get(businessId, guest.guestId);
  }

  /**
   * An address left at a kiosk while joining the line, with consent (P97b):
   * the guest is known by the number they gave. Called after the party is
   * committed; a failure is logged and the party stands.
   */
  async captureAtKiosk(
    businessId: string,
    phoneIndex: string,
    email: string,
    now: Date,
  ): Promise<void> {
    const key = { userId: null, phoneIndex };
    const guestKey = guestKeyOf(key);
    if (guestKey === null) return;
    try {
      const guest = this.store.knownGuestOfKey(businessId, key);
      if (guest === null) return;
      const sealed = this.vault.seal('restaurant_guests.email', email);
      await this.store.saveEmail(
        businessId,
        { guestId: guest.guestId, ...key },
        { envelope: sealed.envelope, consentAt: now },
        null,
      );
    } catch (error) {
      this.logger.error(
        `could not keep the address a kiosk guest left at ${businessId}: ` +
          (error instanceof Error ? error.message : 'unknown error'),
      );
    }
  }

  /** A note on one visit, on its seating; `null` removes it. */
  async setVisitNote(businessId: string, seatingId: string, body: unknown): Promise<TableSeating> {
    const { note } = parse(SeatingNoteSchema, body);
    await this.capabilities.assertGuestManager(businessId);
    const seating = await this.restaurant.transaction(async (manager) => {
      const locked = await this.floor.lockSeating(businessId, seatingId, manager);
      if (locked === null) throw new RestaurantRejectedError('not_found', 'Not found.');
      await this.floor.setVisitNote(seatingId, note, manager);
      return { ...locked, visitNote: note };
    });
    return toTableSeating(seating);
  }

  /* ---------------------------------------------------------------- private */

  private async known(businessId: string, rawGuestId: string): Promise<KnownGuest> {
    const parsed = GuestIdSchema.safeParse(rawGuestId);
    const guest = parsed.success ? await this.store.knownGuest(businessId, parsed.data) : null;
    if (guest === null) throw new RestaurantRejectedError('not_found', 'No such guest.');
    return guest;
  }

  private entryOf(
    guest: KnownGuest | GuestbookRow,
    profile: GuestProfileRow | null,
    histories: ReadonlyMap<string, GuestbookEntry['history']>,
  ): GuestbookEntry {
    return {
      guestId: guest.guestId,
      name: guest.name,
      hasAccount: guest.userId !== null,
      history: { ...(histories.get(guest.guestKey) ?? EMPTY_GUEST_HISTORY) },
      lastSeenAt: guest.lastSeenAt.toISOString(),
      tags: [...(profile?.tags ?? [])],
      hasNote: profile?.note != null,
      emailCaptured: profile?.emailEncrypted != null,
    };
  }

  /** A damaged envelope is logged and shown as no address (the `guest-contact` rule). */
  private openEmail(guestId: string, profile: GuestProfileRow | null): string | null {
    if (profile?.emailEncrypted == null) return null;
    try {
      return this.vault.open('restaurant_guests.email', profile.emailEncrypted);
    } catch (error) {
      this.logger.error(
        `could not open the address kept for guest ${guestId}: ` +
          (error instanceof Error ? error.message : 'unknown error'),
      );
      return null;
    }
  }
}
