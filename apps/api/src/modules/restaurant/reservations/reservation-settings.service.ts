/**
 * A business's reservation settings, shifts, seating areas and booking links —
 * feature map §22's "Shifts, inventory, capacity, seating areas, policies" and
 * "booking links" (P81 · `RST-1`).
 *
 * The dashboard's routes that write these carry `@Requires('reservations')`;
 * `pause` never does, so a business can always stop. The platform's bounds are
 * checked here with the field that broke them, so the form can say which.
 */

import { randomBytes } from 'node:crypto';

import { Injectable } from '@nestjs/common';
import {
  BookingLinkWriteSchema,
  ReservationAreaListWriteSchema,
  ReservationSettingsWriteSchema,
  ReservationShiftListWriteSchema,
  ShiftCopySchema,
  type BookingLink,
  type BookingLinkTarget,
  type BusinessReservationRules,
  type ReservationArea,
  type ReservationSettings,
  type ReservationShift,
} from '@jeiger/contracts';

import { ConfigStore } from '../../config/config-store.service.js';
import { RestaurantCapabilities } from '../restaurant-capabilities.service.js';
import { RestaurantRejectedError, parse } from '../restaurant.errors.js';
import { RestaurantStore } from '../restaurant.store.js';
import { toArea, toLink, toSettings, toShift } from '../restaurant.views.js';

const LINK_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
const LINK_LENGTH = 10;

@Injectable()
export class ReservationSettingsService {
  constructor(
    private readonly store: RestaurantStore,
    private readonly capabilities: RestaurantCapabilities,
    private readonly config: ConfigStore,
  ) {}

  async get(businessId: string): Promise<ReservationSettings> {
    return toSettings(businessId, await this.store.settingsOf(businessId));
  }

  async put(businessId: string, body: unknown, actorId: string): Promise<ReservationSettings> {
    const write = parse(ReservationSettingsWriteSchema, body);
    const facts = await this.capabilities.facts(businessId);
    if (facts === undefined) throw new RestaurantRejectedError('not_found', 'No such business.');
    const context = facts.country === null ? {} : { region: facts.country };
    const [maxParty, rules] = await Promise.all([
      this.config.get('reservation.max_party_size', context),
      this.config.get('reservation.booking_rules', context),
    ]);
    if (write.maxParty > maxParty) {
      throw invalid('maxParty', `Parties larger than ${maxParty} cannot be booked online.`, {
        limit: maxParty,
      });
    }
    if (write.maxDaysAhead !== null && write.maxDaysAhead > rules.maxDaysAhead) {
      throw invalid('maxDaysAhead', `Bookings open at most ${rules.maxDaysAhead} days ahead.`, {
        limit: rules.maxDaysAhead,
      });
    }
    if (write.accepting && (await this.store.areasOf(businessId)).every((area) => !area.active)) {
      throw invalid(
        'areas',
        'Add a seating area before taking reservations: without one there is nothing to book.',
        {},
      );
    }
    if ((write.accepting || write.waitlistOpen) && facts.timezone === null) {
      throw new RestaurantRejectedError(
        'no_timezone',
        'Set the listing’s location or time zone before taking reservations.',
      );
    }
    return toSettings(businessId, await this.store.putSettings(businessId, write, actorId));
  }

  /** Stop taking reservations and waitlist parties. Never gated: a business may always stop. */
  async pause(businessId: string, actorId: string): Promise<ReservationSettings> {
    await this.store.closeIntake(businessId, { accepting: false, waitlistOpen: false }, actorId);
    return this.get(businessId);
  }

  async shifts(businessId: string): Promise<ReservationShift[]> {
    return (await this.store.shiftsOf(businessId)).map(toShift);
  }

  async putShifts(businessId: string, body: unknown): Promise<ReservationShift[]> {
    const write = parse(ReservationShiftListWriteSchema, body);
    await this.store.transaction(async (manager) => {
      await this.store.lockVenue(businessId, manager);
      await this.store.replaceShifts(businessId, write.shifts, manager);
    });
    return this.shifts(businessId);
  }

  /**
   * P97b · `RST-2` "shifts (copy)": the shift again under a new name, inactive,
   * appended — through the same replace-the-list write as `putShifts`, under
   * the venue lock, so the twelve-shift ceiling is the list schema's.
   */
  async copyShift(businessId: string, shiftId: string, body: unknown): Promise<ReservationShift[]> {
    const { name } = parse(ShiftCopySchema, body);
    await this.store.transaction(async (manager) => {
      await this.store.lockVenue(businessId, manager);
      const shifts = (await this.store.shiftsOf(businessId, manager)).map(toShift);
      const source = shifts.find((shift) => shift.id === shiftId);
      if (source === undefined) throw new RestaurantRejectedError('not_found', 'No such shift.');
      const copy = {
        name,
        windows: source.windows,
        intervalMinutes: source.intervalMinutes,
        maxParty: source.maxParty,
        active: false,
      };
      const list = parse(ReservationShiftListWriteSchema, { shifts: [...shifts, copy] });
      await this.store.replaceShifts(businessId, list.shifts, manager);
    });
    return this.shifts(businessId);
  }

  async areas(businessId: string): Promise<ReservationArea[]> {
    return (await this.store.areasOf(businessId)).map(toArea);
  }

  /** Areas left out are retired, never deleted: a booking still names where it was seated. */
  async putAreas(businessId: string, body: unknown): Promise<ReservationArea[]> {
    const write = parse(ReservationAreaListWriteSchema, body);
    await this.store.transaction(async (manager) => {
      await this.store.lockVenue(businessId, manager);
      await this.store.replaceAreas(businessId, write.areas, manager);
    });
    return this.areas(businessId);
  }

  /**
   * The platform figures this restaurant's console explains (P81b).
   *
   * Resolved through `ConfigStore` for **this listing's country**, because
   * `reservation.booking_rules` is region-scoped — a console that held a copy
   * would be right in one region and wrong in the rest. Explained, never
   * edited here: each is a Central Settings row.
   */
  async rules(businessId: string): Promise<BusinessReservationRules> {
    const facts = await this.capabilities.facts(businessId);
    if (facts === undefined) throw new RestaurantRejectedError('not_found', 'No such business.');
    const context = facts.country === null ? {} : { region: facts.country };

    const [
      bookingRules,
      holdMinutes,
      intervalMinutes,
      maxPartySize,
      reminderOffsetsMinutes,
      noShowGraceMinutes,
      maxParties,
      claimWindowMinutes,
      statusLinkHours,
    ] = await Promise.all([
      this.config.get('reservation.booking_rules', context),
      this.config.get('reservation.hold_minutes', context),
      this.config.get('reservation.interval_minutes', context),
      this.config.get('reservation.max_party_size', context),
      this.config.get('reservation.reminder_offsets_minutes', context),
      this.config.get('reservation.no_show_grace_minutes', context),
      this.config.get('waitlist.max_parties', context),
      this.config.get('waitlist.claim_window_minutes', context),
      this.config.get('waitlist.status_link_hours', context),
    ]);

    return {
      bookingRules,
      holdMinutes,
      intervalMinutes,
      maxPartySize,
      reminderOffsetsMinutes: [...reminderOffsetsMinutes],
      noShowGraceMinutes,
      waitlist: { maxParties, claimWindowMinutes, statusLinkHours },
    };
  }

  async links(businessId: string): Promise<BookingLink[]> {
    const [rows, base] = await Promise.all([this.store.linksOf(businessId), this.webBaseUrl()]);
    return rows.map(({ row, reservations }) => toLink(row, reservations, base));
  }

  async createLink(businessId: string, body: unknown, actorId: string): Promise<BookingLink> {
    const write = parse(BookingLinkWriteSchema, body);
    const row = await this.store.insertLink({
      businessId,
      code: linkCode(),
      label: write.label,
      source: write.source,
      createdBy: actorId,
    });
    return toLink(row, 0, await this.webBaseUrl());
  }

  /**
   * The consumer origin a booking link is posted under.
   *
   * The same row `RestaurantAnnouncer` builds its absolute links from, so what
   * a restaurant pastes into its map listing and what its guests are texted
   * are the same origin by construction.
   */
  private async webBaseUrl(): Promise<string> {
    return this.config.get('notification.web_base_url');
  }

  async setLinkActive(businessId: string, linkId: string, active: boolean): Promise<BookingLink[]> {
    if (!(await this.store.setLinkActive(businessId, linkId, active))) {
      throw new RestaurantRejectedError('not_found', 'No such booking link.');
    }
    return this.links(businessId);
  }

  /** A public link, resolved to the business it books. */
  async linkTarget(code: string): Promise<BookingLinkTarget> {
    const link = await this.store.linkByCode(code);
    if (link === null || !link.active) {
      throw new RestaurantRejectedError('link_inactive', 'That booking link no longer works.');
    }
    const facts = await this.capabilities.facts(link.businessId);
    if (facts === undefined || !facts.published) {
      throw new RestaurantRejectedError('link_inactive', 'That booking link no longer works.');
    }
    return { businessId: link.businessId, businessName: facts.name, label: link.label, code };
  }
}

/** Ten characters from 62, without modulo bias: 59 bits, public by design, unique by constraint. */
function linkCode(): string {
  const out: string[] = [];
  while (out.length < LINK_LENGTH) {
    for (const byte of randomBytes(16)) {
      if (byte < 248 && out.length < LINK_LENGTH) out.push(LINK_ALPHABET[byte % 62] as string);
    }
  }
  return out.join('');
}

function invalid(
  field: string,
  message: string,
  details: Record<string, unknown>,
): RestaurantRejectedError {
  return new RestaurantRejectedError('invalid', message, { field, ...details });
}
