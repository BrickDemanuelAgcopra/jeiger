/**
 * An in-memory `GuestOperationsStore` (P97b · `RST-2`) for the restaurant
 * harness: the Guest Manager's settings, profiles, texts and to-go orders.
 *
 * It keeps what the real store's SQL guarantees and a service relies on: a
 * profile is one row per `(business, guest id)` created on first write, a
 * reply threads onto the latest text sent to its number since the window
 * opened and lands once per provider message, an order's `ready_at` and
 * `closed_at` follow its status, and the auto-remove page is confirmed bookings
 * past their business's minutes, soonest first. The guestbook's, the visits'
 * and the reports' SQL is only the integration suite's to prove.
 */

import { randomUUID } from 'node:crypto';

import type { GuestTextSubject, ToGoStatus } from '@jeiger/contracts';

import {
  guestIdOf,
  type GuestManagerSettingsRow,
  type GuestProfileRow,
  type GuestTextRow,
  type ToGoOrderRow,
} from '../../../../src/modules/restaurant/guest-manager/guest-operations.store.js';
import { guestKeyOf, type GuestKey } from '../../../../src/modules/restaurant/restaurant.store.js';
import type { FakeRestaurantStore } from './restaurant-suite-harness.js';

type Mutable<T> = { -readonly [K in keyof T]: T[K] };

/** A copy the caller may keep — what a row read back from the database is. */
const copy = <T extends object>(row: T): T => ({ ...row });

export class FakeGuestOperationsStore {
  readonly settingsOf = new Map<string, GuestManagerSettingsRow>();
  readonly profiles = new Map<string, Mutable<GuestProfileRow> & { businessId: string }>();
  readonly texts: (Mutable<GuestTextRow> & {
    phoneIndex: string | null;
    providerMessageId: string | null;
  })[] = [];
  readonly orders = new Map<string, Mutable<ToGoOrderRow>>();

  constructor(private readonly restaurant: FakeRestaurantStore) {}

  async transaction<T>(work: (manager: unknown) => Promise<T>): Promise<T> {
    return work({});
  }

  /* ----------------------------------------------------------- guestbook */

  knownGuestOfKey(businessId: string, key: GuestKey): { guestKey: string; guestId: string } | null {
    const guestKey = guestKeyOf(key);
    return guestKey === null ? null : { guestKey, guestId: guestIdOf(businessId, guestKey) };
  }

  async profile(businessId: string, guestId: string): Promise<GuestProfileRow | null> {
    const row = this.profiles.get(`${businessId}:${guestId}`);
    return row === undefined ? null : { ...row };
  }

  private upsert(businessId: string, guestId: string) {
    const key = `${businessId}:${guestId}`;
    const row = this.profiles.get(key) ?? {
      businessId,
      guestId,
      tags: [],
      note: null,
      emailEncrypted: null,
      emailConsentAt: null,
    };
    this.profiles.set(key, row);
    return row;
  }

  async saveProfile(
    businessId: string,
    guest: { guestId: string },
    profile: { tags: readonly string[]; note: string | null },
  ): Promise<void> {
    Object.assign(this.upsert(businessId, guest.guestId), {
      tags: [...profile.tags],
      note: profile.note,
    });
  }

  async saveEmail(
    businessId: string,
    guest: { guestId: string },
    email: { envelope: Buffer; consentAt: Date } | null,
  ): Promise<void> {
    Object.assign(this.upsert(businessId, guest.guestId), {
      emailEncrypted: email?.envelope ?? null,
      emailConsentAt: email?.consentAt ?? null,
    });
  }

  /* --------------------------------------------------------------- texts */

  async lockTexting(businessId: string): Promise<void> {
    this.restaurant.locks.push(`texting:${businessId}`);
  }

  async sentSince(businessId: string, since: Date): Promise<number> {
    return this.texts.filter(
      (row) => row.businessId === businessId && row.direction === 'out' && row.createdAt >= since,
    ).length;
  }

  async insertOutbound(text: {
    businessId: string;
    subjectType: GuestTextSubject;
    subjectId: string;
    phoneIndex: string;
    body: string;
    sentBy: string;
    createdAt: Date;
  }): Promise<GuestTextRow> {
    const row = { id: randomUUID(), direction: 'out' as const, providerMessageId: null, ...text };
    this.texts.push(row);
    return { ...row };
  }

  async deleteText(textId: string): Promise<void> {
    const index = this.texts.findIndex((row) => row.id === textId);
    if (index >= 0) this.texts.splice(index, 1);
  }

  async insertReply(
    reply: { phoneIndex: string; body: string; providerMessageId: string; receivedAt: Date },
    since: Date,
  ): Promise<GuestTextRow | null> {
    if (this.texts.some((row) => row.providerMessageId === reply.providerMessageId)) return null;
    const latest = this.texts
      .filter(
        (row) =>
          row.direction === 'out' && row.phoneIndex === reply.phoneIndex && row.createdAt >= since,
      )
      .toSorted((a, b) => b.createdAt.getTime() - a.createdAt.getTime())[0];
    if (latest === undefined) return null;
    const row = {
      id: randomUUID(),
      businessId: latest.businessId,
      subjectType: latest.subjectType,
      subjectId: latest.subjectId,
      direction: 'in' as const,
      phoneIndex: reply.phoneIndex,
      body: reply.body,
      sentBy: null,
      providerMessageId: reply.providerMessageId,
      createdAt: reply.receivedAt,
    };
    this.texts.push(row);
    return { ...row };
  }

  async hasProviderMessage(providerMessageId: string): Promise<boolean> {
    return this.texts.some((row) => row.providerMessageId === providerMessageId);
  }

  async thread(
    businessId: string,
    subjectType: GuestTextSubject,
    subjectId: string,
  ): Promise<GuestTextRow[]> {
    return this.texts
      .filter(
        (row) =>
          row.businessId === businessId &&
          row.subjectType === subjectType &&
          row.subjectId === subjectId,
      )
      .map(copy);
  }

  /* --------------------------------------------------------------- to-go */

  async insertToGo(order: {
    businessId: string;
    guestName: string;
    guestPhoneEncrypted: Buffer | null;
    guestPhoneIndex: string | null;
    items: string;
    pickupAt: Date;
  }): Promise<ToGoOrderRow> {
    const row = {
      id: randomUUID(),
      businessId: order.businessId,
      guestName: order.guestName,
      guestPhoneEncrypted: order.guestPhoneEncrypted,
      guestPhoneIndex: order.guestPhoneIndex,
      items: order.items,
      pickupAt: order.pickupAt,
      status: 'placed' as ToGoStatus,
      readyAt: null,
      closedAt: null,
      createdAt: new Date(),
    };
    this.orders.set(row.id, row);
    return { ...row };
  }

  async toGoOrders(
    businessId: string,
    window: { from: Date; to: Date },
    status: ToGoStatus | undefined,
  ): Promise<ToGoOrderRow[]> {
    return [...this.orders.values()]
      .filter(
        (row) =>
          row.businessId === businessId &&
          row.pickupAt >= window.from &&
          row.pickupAt < window.to &&
          (status === undefined || row.status === status),
      )
      .toSorted((a, b) => a.pickupAt.getTime() - b.pickupAt.getTime())
      .map(copy);
  }

  async findToGo(businessId: string, orderId: string): Promise<ToGoOrderRow | null> {
    const row = this.orders.get(orderId);
    return row?.businessId === businessId ? { ...row } : null;
  }

  async lockToGo(businessId: string, orderId: string): Promise<ToGoOrderRow | null> {
    this.restaurant.locks.push(`to-go:${orderId}`);
    return this.findToGo(businessId, orderId);
  }

  async setToGoStatus(orderId: string, status: ToGoStatus, now: Date): Promise<void> {
    const row = this.orders.get(orderId);
    if (row === undefined) return;
    row.status = status;
    if (status === 'ready') row.readyAt = now;
    if (status === 'picked_up' || status === 'cancelled') row.closedAt = now;
  }

  /* ------------------------------------------------------------ settings */

  async settings(businessId: string): Promise<GuestManagerSettingsRow | null> {
    return this.settingsOf.get(businessId) ?? null;
  }

  async saveSettings(businessId: string, settings: GuestManagerSettingsRow): Promise<void> {
    this.settingsOf.set(businessId, { ...settings });
  }

  async autoNoShowDue(now: Date, limit: number): Promise<{ id: string; businessId: string }[]> {
    return [...this.restaurant.reservations.values()]
      .filter((row) => {
        const minutes = this.settingsOf.get(row.businessId)?.autoNoShowMinutes ?? null;
        return (
          row.status === 'confirmed' &&
          minutes !== null &&
          row.startsAt.getTime() + minutes * 60_000 <= now.getTime()
        );
      })
      .toSorted((a, b) => a.startsAt.getTime() - b.startsAt.getTime())
      .slice(0, limit)
      .map((row) => ({ id: row.id, businessId: row.businessId }));
  }
}
