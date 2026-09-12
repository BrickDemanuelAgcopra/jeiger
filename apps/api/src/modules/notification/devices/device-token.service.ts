/**
 * Push device registration, as the rest of the module sees it (`NOT-1`, P34).
 *
 * Implements {@link PushTokenDirectory} — the port the dispatcher reads through
 * and the fan-out adapter prunes through — plus the three verbs
 * `/me/devices` needs. The store below it is the only code that knows the
 * table; this is where the two rules that are *decisions* live:
 *
 * **A directory failure never fails a notification.** `targetsFor` answers with
 * an empty list when PostgreSQL is unreachable, and the dispatcher then logs
 * `no_address` for the push channel and carries on with the email. The
 * alternative — throw, and let the channel job retry — would turn a database
 * blip into every push template in the system dead-lettering, and the email
 * half of the same trigger going out five times. The `SuppressionService`
 * reasoning in the other direction: the uncomfortable choice is the one whose
 * failure mode is smaller.
 *
 * **A rejected token is pruned best-effort.** `disable` swallows its own
 * failure for the same reason: the send already happened, and a failed
 * bookkeeping write must not turn a successful delivery into a retry that
 * delivers again.
 *
 * `PUSH_FANOUT_LIMIT` bounds the fan-out. An account with a hundred rows is
 * either a test harness or a token-rotation bug, and sending to all of them
 * multiplies one trigger into a hundred vendor calls.
 */

import { Injectable, Logger } from '@nestjs/common';

import {
  DEVICE_FINGERPRINT_LENGTH,
  type DeviceDisabledReason,
  type DeviceRegistration,
  type RegisteredDevice,
} from '@jeiger/contracts';

import type { PushTarget, PushTokenDirectory } from '../notification.types.js';
import type { DeviceTokenRow } from './device-token.entity.js';
import { DeviceTokenStore, deviceFingerprint, deviceTokenHash } from './device-token.store.js';

/**
 * The most devices one push fans out to.
 *
 * Eight is generous for a person — a phone, a tablet, the phone they replaced
 * last month and had not uninstalled — and small enough that a rotation bug
 * costs eight vendor calls rather than a thousand. The rows beyond it are the
 * stalest, because `liveTokensFor` orders by `last_seen_at`.
 */
export const PUSH_FANOUT_LIMIT = 8;

@Injectable()
export class DeviceTokenService implements PushTokenDirectory {
  private readonly logger = new Logger(DeviceTokenService.name);

  constructor(private readonly store: DeviceTokenStore) {}

  /* --- PushTokenDirectory ------------------------------------------------ */

  async targetsFor(userId: string): Promise<readonly PushTarget[]> {
    try {
      const live = await this.store.liveTokensFor(userId);
      return live
        .slice(0, PUSH_FANOUT_LIMIT)
        .map((device) => ({ token: device.token, platform: device.platform }));
    } catch (error) {
      // Fails open to "no devices". See the header.
      this.logger.error(
        `could not read device tokens for ${userId}; the push channel will log no_address: ` +
          (error instanceof Error ? error.message : String(error)),
      );
      return [];
    }
  }

  async disable(token: string, reason: DeviceDisabledReason): Promise<void> {
    try {
      await this.store.disable(deviceTokenHash(token), reason);
    } catch (error) {
      this.logger.error(
        `could not disable a rejected device token: ` +
          (error instanceof Error ? error.message : String(error)),
      );
    }
  }

  /* --- `/me/devices` ----------------------------------------------------- */

  /**
   * Register or refresh the calling device.
   *
   * Errors are **not** swallowed here: this is a request somebody is waiting
   * on, and a phone that is told "registered" when nothing was written would
   * silently never receive a notification.
   */
  async register(userId: string, registration: DeviceRegistration): Promise<RegisteredDevice> {
    const row = await this.store.register(userId, registration);
    this.logger.log(
      `device ${deviceFingerprint(row.tokenHash)} (${row.platform}) registered for ${userId}`,
    );
    return toRegisteredDevice(row);
  }

  /** Every device this account has registered, newest first. */
  async list(userId: string): Promise<readonly RegisteredDevice[]> {
    const rows = await this.store.listFor(userId);
    return rows.map(toRegisteredDevice);
  }

  /** The owner signing one device out. `false` when there was nothing to do. */
  async remove(userId: string, id: string): Promise<boolean> {
    return this.store.removeForUser(userId, id);
  }

  /** `AUTH-6` erasure, called by the module's data-rights contributor. */
  async eraseFor(userId: string): Promise<number> {
    return this.store.eraseFor(userId);
  }
}

/**
 * Row → wire shape.
 *
 * The one thing worth checking in review: there is no `token` on either side of
 * this function. The entity marks it `select: false` and `RegisteredDevice` has
 * no field for it, so a response carrying a live push token would have to be
 * written on purpose.
 */
export function toRegisteredDevice(row: DeviceTokenRow): RegisteredDevice {
  return {
    id: row.id,
    platform: row.platform,
    deviceName: row.deviceName,
    appVersion: row.appVersion,
    locale: row.locale,
    tokenFingerprint: row.tokenHash.slice(0, DEVICE_FINGERPRINT_LENGTH),
    createdAt: row.createdAt.toISOString(),
    lastSeenAt: row.lastSeenAt.toISOString(),
    disabledAt: row.disabledAt?.toISOString() ?? null,
    disabledReason: row.disabledReason,
  };
}
