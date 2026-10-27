/**
 * Two-way texting on a party's number (P97b · `RST-2`; feature map §22 row 3
 * "two-way texting"; ADR-131 §3).
 *
 * ## A thread is a subject, never a person
 *
 * The host texts **a booking, a party in the line or a to-go order** — the
 * number that row carries, which the guest gave for exactly this. So a thread
 * is `(subject_type, subject_id)`, a text needs the subject to be this
 * business's, to have a number, and to be open or closed within
 * `guest_manager.texting.windowHours` (a Tuesday booking is not a licence to
 * text on Friday). Sending is what the add-on sells and it costs money, so it
 * asks the owner's `can('guest_manager')` and counts toward a daily cap under a
 * per-business lock. Reading a thread is never gated.
 *
 * ## A reply belongs to the last text sent to its number
 *
 * One platform sender (Telnyx's Messaging Profile number pool) texts every restaurant's
 * guests, so an inbound reply is matched by its sender's **blind index** to the
 * most recent text sent to that number within `replyWindowHours` — the
 * conversation it most plausibly answers. A reply to nothing is dropped. The
 * handler is registered with the notification module's `InboundSmsRegistry`
 * and is idempotent on the provider's message id (a unique index).
 *
 * ## The row, then the send
 *
 * The text is written, then handed to the notification engine with the row's
 * id as its idempotency key; if the engine will not take it, the row is
 * deleted and the host is told — a thread must never show a text that did not
 * go. The engine only enqueues, so "went" means "queued for the provider".
 */

import { Inject, Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import {
  GuestTextThreadQuerySchema,
  GuestTextWriteSchema,
  textWindowOpen,
  type GuestText,
  type GuestTextSubject,
} from '@jeiger/contracts';

import { ConfigStore } from '../../config/config-store.service.js';
import { CONTACT_VAULT, type ContactVault } from '../../identity/crypto/contact-vault.port.js';
import {
  InboundSmsRegistry,
  type InboundSms,
} from '../../notification/inbound/inbound-sms.registry.js';
import { RestaurantAnnouncer } from '../restaurant.announcer.js';
import { RestaurantCapabilities } from '../restaurant-capabilities.service.js';
import { RestaurantRejectedError, parse } from '../restaurant.errors.js';
import { RestaurantStore } from '../restaurant.store.js';
import { GuestOperationsStore, type GuestTextRow } from './guest-operations.store.js';

const MS_PER_HOUR = 3_600_000;

/** A subject's number and whether it may still be texted. */
interface Addressee {
  readonly phone: string;
  readonly phoneIndex: string;
  readonly closedAt: Date | null;
  readonly locale: string | null;
}

export function toGuestText(row: GuestTextRow): GuestText {
  return {
    id: row.id,
    subjectType: row.subjectType,
    subjectId: row.subjectId,
    direction: row.direction,
    body: row.body,
    sentBy: row.sentBy,
    createdAt: row.createdAt.toISOString(),
  };
}

@Injectable()
export class GuestTextsService implements OnModuleInit {
  private readonly logger = new Logger(GuestTextsService.name);

  constructor(
    private readonly store: GuestOperationsStore,
    private readonly restaurant: RestaurantStore,
    private readonly capabilities: RestaurantCapabilities,
    private readonly announcer: RestaurantAnnouncer,
    private readonly config: ConfigStore,
    private readonly inbound: InboundSmsRegistry,
    @Inject(CONTACT_VAULT) private readonly vault: ContactVault,
  ) {}

  onModuleInit(): void {
    this.inbound.register({
      name: 'restaurant.guest_texts',
      handle: async (message) => this.receive(message),
    });
  }

  async thread(businessId: string, rawQuery: unknown): Promise<GuestText[]> {
    const query = parse(GuestTextThreadQuerySchema, rawQuery);
    return (await this.store.thread(businessId, query.subjectType, query.subjectId)).map(
      toGuestText,
    );
  }

  async send(
    businessId: string,
    body: unknown,
    actorId: string,
    now = new Date(),
  ): Promise<GuestText> {
    const write = parse(GuestTextWriteSchema, body);
    await this.capabilities.assertGuestManager(businessId);
    const [facts, rules] = await Promise.all([
      this.capabilities.facts(businessId),
      this.config.get('guest_manager.texting'),
    ]);
    const addressee = await this.addressee(businessId, write.subjectType, write.subjectId);
    if (!textWindowOpen(addressee.closedAt, now, rules)) {
      throw new RestaurantRejectedError(
        'text_window_closed',
        `This was closed more than ${rules.windowHours} hours ago and can no longer be texted.`,
        { windowHours: rules.windowHours },
      );
    }
    const dayStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
    const row = await this.store.transaction(async (manager) => {
      await this.store.lockTexting(businessId, manager);
      if ((await this.store.sentSince(businessId, dayStart, manager)) >= rules.dailyCap) {
        throw new RestaurantRejectedError(
          'text_limit',
          `This restaurant has sent its ${rules.dailyCap} texts for today.`,
          { dailyCap: rules.dailyCap },
        );
      }
      return this.store.insertOutbound(
        {
          businessId,
          subjectType: write.subjectType,
          subjectId: write.subjectId,
          phoneIndex: addressee.phoneIndex,
          body: write.body,
          sentBy: actorId,
          createdAt: now,
        },
        manager,
      );
    });
    try {
      await this.announcer.guestText(
        row.id,
        facts?.name ?? 'The restaurant',
        addressee.phone,
        addressee.locale,
        write.body,
      );
    } catch (error) {
      await this.store.deleteText(row.id);
      this.logger.error(
        `could not queue text ${row.id}; removed from the thread: ` +
          (error instanceof Error ? error.message : 'unknown error'),
      );
      throw new RestaurantRejectedError('unconfigured', 'The text could not be sent. Try again.');
    }
    return toGuestText(row);
  }

  /** The `InboundSmsRegistry` handler: `true` when the reply joined a thread. */
  async receive(message: InboundSms): Promise<boolean> {
    const body = message.body.trim();
    if (body.length === 0) return false;
    const rules = await this.config.get('guest_manager.texting');
    let phoneIndex: string;
    try {
      phoneIndex = this.vault.seal('to_go_orders.guest_phone', message.from).index;
    } catch {
      return false;
    }
    const since = new Date(message.receivedAt.getTime() - rules.replyWindowHours * MS_PER_HOUR);
    const row = await this.store.insertReply(
      {
        phoneIndex,
        body: body.slice(0, 1600),
        providerMessageId: message.providerMessageId,
        receivedAt: message.receivedAt,
      },
      since,
    );
    return row !== null || (await this.store.hasProviderMessage(message.providerMessageId));
  }

  /** The number a subject carries, or a refusal. Another business's subject is `not_found`. */
  private async addressee(
    businessId: string,
    subjectType: GuestTextSubject,
    subjectId: string,
  ): Promise<Addressee> {
    let sealed: {
      envelope: Buffer | null;
      index: string | null;
      closedAt: Date | null;
      locale: string | null;
      field:
        'reservations.guest_phone' | 'waitlist_parties.guest_phone' | 'to_go_orders.guest_phone';
    } | null = null;
    if (subjectType === 'reservation') {
      const row = await this.restaurant.findReservation(subjectId);
      if (row?.businessId === businessId) {
        sealed = {
          envelope: row.guestPhoneEncrypted,
          index: row.guestPhoneIndex,
          closedAt: row.closedAt,
          locale: null,
          field: 'reservations.guest_phone',
        };
      }
    } else if (subjectType === 'waitlist') {
      const row = await this.restaurant.findParty(subjectId);
      if (row?.businessId === businessId) {
        sealed = {
          envelope: row.guestPhoneEncrypted,
          index: row.guestPhoneIndex,
          closedAt: row.closedAt,
          locale: row.locale,
          field: 'waitlist_parties.guest_phone',
        };
      }
    } else {
      const row = await this.store.findToGo(businessId, subjectId);
      if (row !== null) {
        sealed = {
          envelope: row.guestPhoneEncrypted,
          index: row.guestPhoneIndex,
          closedAt: row.closedAt,
          locale: null,
          field: 'to_go_orders.guest_phone',
        };
      }
    }
    if (sealed === null) throw new RestaurantRejectedError('not_found', 'Not found.');
    if (sealed.envelope === null || sealed.index === null) {
      throw new RestaurantRejectedError('no_phone', 'This guest gave no number to text.');
    }
    let phone: string;
    try {
      phone = this.vault.open(sealed.field, sealed.envelope);
    } catch (error) {
      this.logger.error(
        `could not open the number on ${subjectType} ${subjectId}: ` +
          (error instanceof Error ? error.message : 'unknown error'),
      );
      throw new RestaurantRejectedError('no_phone', 'This guest’s number cannot be read.');
    }
    return { phone, phoneIndex: sealed.index, closedAt: sealed.closedAt, locale: sealed.locale };
  }
}
