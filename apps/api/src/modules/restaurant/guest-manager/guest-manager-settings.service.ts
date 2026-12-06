/**
 * The Guest Manager's own settings and the one thing they automate (P97b ·
 * `RST-2`; feature map §22 row 3 "auto-remove", "POS integrations"; ADR-131
 * §5–§6).
 *
 * ## Auto-remove of a no-show (PRD §12 q534, half answered)
 *
 * P81 left "whether a booking nobody seats should lapse on its own" open and
 * made the no-show a host's act. The Guest Manager answers it **for a business
 * that turns it on**: `autoNoShowMinutes` after its start, a confirmed booking
 * nobody arrived for is marked a no-show by the restaurant sweep — through
 * `ReservationService.applyHostAction`, the host's own code path, so the fee
 * the policy fixed is recorded (never charged) and the guest is told exactly as
 * if the host had pressed the button. It is never sooner than
 * `reservation.no_show_grace_minutes`. An `arrived` party is in the building
 * and is never removed. Off by default; turning it on is the add-on, and the
 * sweep stops for a business whose owner no longer holds `guest_manager` —
 * automation is what the add-on sells, and a lapsed one returns the book to
 * P81's hand-marked no-shows.
 *
 * ## Which till the floor tells
 *
 * `posProvider` is one of `PosRegistry.available()` — `none` unless an
 * operator registers and enables another (q871).
 */

import { Injectable, Logger } from '@nestjs/common';
import {
  DEFAULT_GUEST_MANAGER_SETTINGS,
  GuestManagerSettingsWriteSchema,
  autoNoShowDue,
  type GuestManagerRules,
  type GuestManagerSettings,
} from '@jeiger/contracts';

import { ConfigStore } from '../../config/config-store.service.js';
import { RestaurantCapabilities } from '../restaurant-capabilities.service.js';
import { RestaurantRejectedError, parse } from '../restaurant.errors.js';
import { RestaurantStore } from '../restaurant.store.js';
import { ReservationService } from '../reservations/reservation.service.js';
import { GuestOperationsStore } from './guest-operations.store.js';
import { PosRegistry } from './pos.port.js';

@Injectable()
export class GuestManagerSettingsService {
  private readonly logger = new Logger(GuestManagerSettingsService.name);

  constructor(
    private readonly store: GuestOperationsStore,
    private readonly restaurant: RestaurantStore,
    private readonly reservations: ReservationService,
    private readonly capabilities: RestaurantCapabilities,
    private readonly pos: PosRegistry,
    private readonly config: ConfigStore,
  ) {}

  async get(businessId: string): Promise<GuestManagerSettings> {
    return { ...DEFAULT_GUEST_MANAGER_SETTINGS, ...(await this.store.settings(businessId)) };
  }

  /**
   * What `put` holds a write to, and what a thread is held to (P97d): each read
   * exactly as the write that enforces it reads it, so a form built from this
   * cannot offer a minute or a till the write refuses.
   */
  async rules(): Promise<GuestManagerRules> {
    const [noShowGraceMinutes, posProviders, texting] = await Promise.all([
      this.config.get('reservation.no_show_grace_minutes'),
      this.pos.available(),
      this.config.get('guest_manager.texting'),
    ]);
    return { noShowGraceMinutes, posProviders, texting };
  }

  async put(businessId: string, body: unknown, actorId: string): Promise<GuestManagerSettings> {
    const write = parse(GuestManagerSettingsWriteSchema, body);
    // TASK-268: the add-on's settings are setup, allowed while the listing waits for review.
    await this.capabilities.assertGuestManager(businessId, { setup: true });
    const [grace, available] = await Promise.all([
      this.config.get('reservation.no_show_grace_minutes'),
      this.pos.available(),
    ]);
    if (write.autoNoShowMinutes !== null && write.autoNoShowMinutes < grace) {
      throw new RestaurantRejectedError(
        'invalid',
        `A booking can be marked a no-show ${grace} minutes after it starts, and no sooner.`,
        { field: 'autoNoShowMinutes', min: grace },
      );
    }
    if (!available.includes(write.posProvider)) {
      throw new RestaurantRejectedError('invalid', 'That POS is not available.', {
        field: 'posProvider',
        available,
      });
    }
    await this.store.saveSettings(businessId, write, actorId);
    return this.get(businessId);
  }

  /**
   * The sweep's half (run by the restaurant sweep): mark each due booking a
   * no-show, one transaction each, the owner's add-on asked once per business
   * per run. Returns how many were marked.
   */
  async autoRemoveNoShows(now: Date, batchSize: number): Promise<number> {
    const due = await this.store.autoNoShowDue(now, batchSize);
    if (due.length === 0) return 0;
    const grace = await this.config.get('reservation.no_show_grace_minutes');
    const allowed = new Map<string, Promise<boolean>>();
    let removed = 0;
    for (const { id, businessId } of due) {
      if (!allowed.has(businessId)) {
        allowed.set(
          businessId,
          this.capabilities.assertGuestManager(businessId).then(
            () => true,
            () => false,
          ),
        );
      }
      // oxlint-disable-next-line no-await-in-loop -- one business's answer, asked once per run.
      if (!(await allowed.get(businessId))) continue;
      // oxlint-disable-next-line no-await-in-loop -- re-read under the lock before each one.
      const settings = await this.store.settings(businessId);
      try {
        // oxlint-disable-next-line no-await-in-loop -- one short transaction per booking.
        const row = await this.restaurant.transaction(async (manager) => {
          const locked = await this.restaurant.lockReservation(id, manager);
          if (
            locked?.status !== 'confirmed' ||
            !autoNoShowDue(locked.startsAt, now, settings?.autoNoShowMinutes ?? null)
          ) {
            return null;
          }
          return this.reservations.applyHostAction(manager, {
            businessId,
            reservationId: id,
            action: 'no_show',
            note: null,
            now,
            graceMinutes: grace,
          });
        });
        if (row === null) continue;
        removed += 1;
        // oxlint-disable-next-line no-await-in-loop -- as above.
        await this.reservations.afterHostAction(businessId, row, 'no_show', null);
      } catch (error) {
        this.logger.warn(
          `could not auto-remove booking ${id} as a no-show: ` +
            (error instanceof Error ? error.message : 'unknown error'),
        );
      }
    }
    return removed;
  }
}
