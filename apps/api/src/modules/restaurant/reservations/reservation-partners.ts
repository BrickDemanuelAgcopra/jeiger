/**
 * Reservation partners — feature map §22's "partner APIs" and "Google/Apple
 * Maps/social booking", §36's "reservation & ordering providers" (P81 ·
 * `RST-1`; ADR-089 §5).
 *
 * The abstraction and nothing behind it. No document names a partner, a feed
 * format or a contract, so no adapter ships (PRD §12 q538): an adapter
 * registers itself here, is switched on by adding its key to
 * `reservation.partner_providers`, and then hears every change to a booking
 * through `onReservationChanged`, while a booking it makes arrives through
 * `ReservationService.bookFromPartner` under the same inventory lock as any
 * other. Social and map booking *links* need no partner: they are booking links
 * (`reservation_links`) whose `source` says where they were posted.
 *
 * Best-effort, after commit, like every other announcement: a partner that
 * fails is logged and the booking stands.
 */

import { Injectable, Logger } from '@nestjs/common';
import type { ReservationSource, ReservationStatus } from '@jeiger/contracts';

import { ConfigStore } from '../../config/config-store.service.js';

/** What a partner is told about a booking — no name, no contact. */
export interface PartnerReservationChange {
  readonly reservationId: string;
  readonly businessId: string;
  readonly status: ReservationStatus;
  readonly source: ReservationSource;
  readonly partnerRef: string | null;
  readonly startsAt: string;
  readonly partySize: number;
  readonly change: 'confirmed' | 'modified' | 'cancelled' | 'no_show';
}

export interface ReservationPartner {
  /** The key `reservation.partner_providers` enables it by. */
  readonly key: string;
  onReservationChanged(change: PartnerReservationChange): Promise<void>;
}

interface ReservationLike {
  readonly id: string;
  readonly businessId: string;
  readonly status: ReservationStatus;
  readonly source: ReservationSource;
  readonly partnerKey: string | null;
  readonly partnerRef: string | null;
  readonly startsAt: Date;
  readonly partySize: number;
}

@Injectable()
export class ReservationPartnerRegistry {
  private readonly logger = new Logger(ReservationPartnerRegistry.name);
  private readonly partners = new Map<string, ReservationPartner>();

  constructor(private readonly config: ConfigStore) {}

  register(partner: ReservationPartner): void {
    if (this.partners.has(partner.key)) {
      throw new Error(`reservation partner ${partner.key} is already registered`);
    }
    this.partners.set(partner.key, partner);
  }

  /** Registered **and** switched on by an administrator. */
  async isEnabled(key: string): Promise<boolean> {
    if (!this.partners.has(key)) return false;
    return (await this.config.get('reservation.partner_providers')).includes(key);
  }

  /** Tell every enabled partner. Never throws. */
  async changed(row: ReservationLike, change: PartnerReservationChange['change']): Promise<void> {
    if (this.partners.size === 0) return;
    let enabled: readonly string[];
    try {
      enabled = await this.config.get('reservation.partner_providers');
    } catch {
      return;
    }
    const message: PartnerReservationChange = {
      reservationId: row.id,
      businessId: row.businessId,
      status: row.status,
      source: row.source,
      partnerRef: row.partnerRef,
      startsAt: row.startsAt.toISOString(),
      partySize: row.partySize,
      change,
    };
    await Promise.all(
      [...this.partners.values()]
        .filter((partner) => enabled.includes(partner.key))
        .map(async (partner) => {
          try {
            await partner.onReservationChanged(message);
          } catch (error) {
            this.logger.warn(
              `partner ${partner.key} could not take ${change} for ${row.id}: ` +
                (error instanceof Error ? error.message : 'unknown error'),
            );
          }
        }),
    );
  }
}
