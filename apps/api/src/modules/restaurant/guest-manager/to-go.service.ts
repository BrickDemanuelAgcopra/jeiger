/**
 * To-go orders on the host stand (P97b · `RST-2`; feature map §22 row 3
 * "to-go"; ADR-131 §4).
 *
 * A to-go order here is a **ticket**, not a sale: who is collecting, what they
 * ordered as the host typed it, when, and whether it is ready. It carries no
 * price — menus, prices and online ordering are `RST-3`'s (P98), and money in
 * JEIGER is a `transactions` row in minor units, which a free-text order cannot
 * be (PRD §12 q872). `placed → ready → picked_up`, `cancelled` from either open
 * status, and `picked_up` straight from `placed` for an order collected the
 * moment it was bagged.
 *
 * Taking an order is the add-on (the owner's `can('guest_manager')`); moving
 * one along is not — a lapsed add-on must not strand a bag on the counter.
 * "Ready" texts the number the order gave, once per order.
 */

import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  TO_GO_ACTION_STATUS,
  ToGoActionSchema,
  ToGoListQuerySchema,
  ToGoOrderWriteSchema,
  addCalendarDays,
  canTransitionToGo,
  instantOfZoned,
  localDateOf,
  type CalendarDate,
  type ToGoOrder,
} from '@jeiger/contracts';

import { CONTACT_VAULT, type ContactVault } from '../../identity/crypto/contact-vault.port.js';
import { RestaurantAnnouncer } from '../restaurant.announcer.js';
import { RestaurantCapabilities } from '../restaurant-capabilities.service.js';
import { RestaurantRejectedError, parse } from '../restaurant.errors.js';
import { GuestOperationsStore, type ToGoOrderRow } from './guest-operations.store.js';

@Injectable()
export class ToGoService {
  private readonly logger = new Logger(ToGoService.name);

  constructor(
    private readonly store: GuestOperationsStore,
    private readonly capabilities: RestaurantCapabilities,
    private readonly announcer: RestaurantAnnouncer,
    @Inject(CONTACT_VAULT) private readonly vault: ContactVault,
  ) {}

  async create(businessId: string, body: unknown, actorId: string): Promise<ToGoOrder> {
    const write = parse(ToGoOrderWriteSchema, body);
    await this.capabilities.assertGuestManager(businessId);
    const phone =
      write.phone === null ? null : this.vault.seal('to_go_orders.guest_phone', write.phone);
    const row = await this.store.insertToGo({
      businessId,
      guestName: write.guestName,
      guestPhoneEncrypted: phone?.envelope ?? null,
      guestPhoneIndex: phone?.index ?? null,
      items: write.items,
      pickupAt: new Date(write.pickupAt),
      createdBy: actorId,
    });
    return this.view(row);
  }

  /** One local day's pickups (today by default), in pickup order. Never gated. */
  async list(businessId: string, rawQuery: unknown, now = new Date()): Promise<ToGoOrder[]> {
    const query = parse(ToGoListQuerySchema, rawQuery);
    const timezone = await this.timezoneOf(businessId);
    const date = query.date ?? localDateOf(timezone, now);
    const rows = await this.store.toGoOrders(businessId, dayWindow(timezone, date), query.status);
    return rows.map((row) => this.view(row));
  }

  /** Ready, picked up or cancelled — each only from where the machine allows. Never gated. */
  async act(
    businessId: string,
    orderId: string,
    body: unknown,
    now = new Date(),
  ): Promise<ToGoOrder> {
    const { action } = parse(ToGoActionSchema, body);
    const target = TO_GO_ACTION_STATUS[action];
    const row = await this.store.transaction(async (manager) => {
      const locked = await this.store.lockToGo(businessId, orderId, manager);
      if (locked === null) throw new RestaurantRejectedError('not_found', 'Not found.');
      if (!canTransitionToGo(locked.status, target)) {
        throw new RestaurantRejectedError(
          'invalid_transition',
          `A ${locked.status} order cannot become ${target}.`,
          { from: locked.status, to: target },
        );
      }
      await this.store.setToGoStatus(orderId, target, now, manager);
      return (await this.store.findToGo(businessId, orderId, manager)) as ToGoOrderRow;
    });
    if (target === 'ready') {
      const phone = this.openPhone(row);
      if (phone !== null) {
        const facts = await this.capabilities.facts(businessId);
        await this.announcer.toGoReady(
          row.id,
          facts?.name ?? 'The restaurant',
          row.guestName ?? 'Hello',
          phone,
        );
      }
    }
    return this.view(row);
  }

  private async timezoneOf(businessId: string): Promise<string> {
    const facts = await this.capabilities.facts(businessId);
    if (facts === undefined) throw new RestaurantRejectedError('not_found', 'Not found.');
    if (facts.timezone === null) {
      throw new RestaurantRejectedError(
        'no_timezone',
        'This listing has no time zone, so its days cannot be drawn.',
      );
    }
    return facts.timezone;
  }

  private view(row: ToGoOrderRow): ToGoOrder {
    return {
      id: row.id,
      guestName: row.guestName,
      guestPhone: this.openPhone(row),
      items: row.items,
      pickupAt: row.pickupAt.toISOString(),
      status: row.status,
      readyAt: row.readyAt?.toISOString() ?? null,
      closedAt: row.closedAt?.toISOString() ?? null,
      createdAt: row.createdAt.toISOString(),
    };
  }

  private openPhone(row: ToGoOrderRow): string | null {
    if (row.guestPhoneEncrypted === null) return null;
    try {
      return this.vault.open('to_go_orders.guest_phone', row.guestPhoneEncrypted);
    } catch (error) {
      this.logger.error(
        `could not open the number on to-go order ${row.id}: ` +
          (error instanceof Error ? error.message : 'unknown error'),
      );
      return null;
    }
  }
}

/** A local date in `timezone` as the instants `[midnight, next midnight)`. */
export function dayWindow(timezone: string, date: CalendarDate): { from: Date; to: Date } {
  return { from: midnightOf(timezone, date), to: midnightOf(timezone, addCalendarDays(date, 1)) };
}

function midnightOf(timezone: string, date: CalendarDate): Date {
  const [year, month, day] = date.split('-').map(Number) as [number, number, number];
  return instantOfZoned(timezone, { year, month, day, hour: 0, minute: 0 });
}
