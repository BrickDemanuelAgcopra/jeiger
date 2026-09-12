/**
 * Every query against `device_tokens`, in one place (`NOT-1`, P34 · TASK-034).
 *
 * The store, not the service: `DeviceTokenService` is the port the dispatcher
 * and the push adapter depend on, and this is the only code that knows the
 * table's shape — the `UserStore` arrangement.
 *
 * ## Registration is an upsert that can *move* a row
 *
 * `token_hash` is unique across the whole table rather than per user, and the
 * reason is the phone that changes hands: a wiped handset keeps its FCM
 * registration token, so the second owner's app registers a token the first
 * owner's row already holds. Inserting would violate the index; inserting "per
 * user" would deliver one person's notifications to another person's lock
 * screen. So a registration re-points the existing row at the new owner and
 * clears any disabled marker — a reinstall and a change of hands are the same
 * write, because from here they are indistinguishable and the safe reading of
 * both is "this token now belongs to whoever just authenticated with it".
 *
 * `ON CONFLICT` does that in one statement, which matters because two cold
 * starts of the same app can race: a read-then-write would let both see no row
 * and both insert.
 *
 * ## A dead token is marked, not deleted
 *
 * `disable()` sets `disabled_at`/`disabled_reason`. Three reasons: the settings
 * screen can say why a phone stopped receiving, the `AUTH-6` export carries the
 * device history rather than a gap, and a reinstall producing the same token
 * re-activates one row instead of racing the unique index against a delete.
 */

import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { IsNull, Repository } from 'typeorm';
import { createHash } from 'node:crypto';

import {
  DEVICE_FINGERPRINT_LENGTH,
  type DeviceDisabledReason,
  type DeviceRegistration,
} from '@jeiger/contracts';

import { DeviceTokenRow } from './device-token.entity.js';

/** A token plus the account it delivers to — what the adapter sends with. */
export interface LiveDeviceToken {
  readonly id: string;
  readonly token: string;
  readonly platform: DeviceTokenRow['platform'];
  readonly locale: string | null;
}

/**
 * SHA-256 of a device token, lower-case hex.
 *
 * The only derivation the table's unique index and every lookup use. Exported
 * so a test can compute the same value without reaching into the store, and so
 * the adapter can disable a token it was handed by hash rather than by row id.
 */
export function deviceTokenHash(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

/**
 * The prefix of the hash a client is shown (`DEVICE_FINGERPRINT_LENGTH`).
 *
 * Derived from the hash rather than from the token so the value in a response
 * is one step further from the credential: even the full fingerprint is a
 * truncated digest, not a truncated token.
 */
export function deviceFingerprint(tokenHash: string): string {
  return tokenHash.slice(0, DEVICE_FINGERPRINT_LENGTH);
}

@Injectable()
export class DeviceTokenStore {
  private readonly logger = new Logger(DeviceTokenStore.name);

  constructor(
    @InjectRepository(DeviceTokenRow)
    private readonly devices: Repository<DeviceTokenRow>,
  ) {}

  /**
   * Register or refresh one device. Idempotent by token.
   *
   * @returns the row as it now stands, without its token.
   */
  async register(userId: string, registration: DeviceRegistration): Promise<DeviceTokenRow> {
    const tokenHash = deviceTokenHash(registration.token);

    /*
     * `upsert` is `INSERT … ON CONFLICT (token_hash) DO UPDATE SET …` in one
     * statement, which is what makes two cold starts of the same app safe: a
     * read-then-write would let both see no row and both insert.
     *
     * Every mutable column is in the values, and therefore in the overwrite
     * list. `lastSeenAt` is the registration itself, and the two `disabled`
     * columns are cleared deliberately — a token being presented again is
     * proof it works, so a phone that was marked unregistered and then
     * reinstalled comes back to life rather than staying silently dark.
     */
    await this.devices.upsert(
      {
        userId,
        token: registration.token,
        tokenHash,
        platform: registration.platform,
        deviceName: registration.deviceName ?? null,
        appVersion: registration.appVersion ?? null,
        locale: registration.locale ?? null,
        lastSeenAt: new Date(),
        disabledAt: null,
        disabledReason: null,
      },
      {
        conflictPaths: ['tokenHash'],
        // Without this a repeat registration of an unchanged device still
        // writes, which is a row version and a WAL record per cold start of
        // every installed app. `lastSeenAt` always differs, so the skip only
        // bites when the clock has not moved.
        skipUpdateIfNoValuesChanged: true,
      },
    );

    const row = await this.byHash(tokenHash);
    if (row === null) {
      // Unreachable: the upsert above either inserted or updated a row with
      // this hash, on this connection.
      throw new Error(`device_tokens row for hash ${deviceFingerprint(tokenHash)} vanished`);
    }
    return row;
  }

  /** One row by its token's hash, without the token. */
  async byHash(tokenHash: string): Promise<DeviceTokenRow | null> {
    return this.devices.findOne({ where: { tokenHash } });
  }

  /**
   * This account's live tokens — the dispatcher's read, and the only query in
   * the module that selects the token column.
   *
   * Ordered newest-seen first so a recipient with more devices than a provider
   * batch allows loses the stalest ones rather than an arbitrary set.
   */
  async liveTokensFor(userId: string): Promise<readonly LiveDeviceToken[]> {
    const rows = await this.devices
      .createQueryBuilder('d')
      .addSelect('d.token')
      .where('d.user_id = :userId', { userId })
      .andWhere('d.disabled_at IS NULL')
      .orderBy('d.last_seen_at', 'DESC')
      .getMany();

    return rows.map((row) => ({
      id: row.id,
      token: row.token,
      platform: row.platform,
      locale: row.locale,
    }));
  }

  /** Every row for the settings screen and the export, newest first. */
  async listFor(userId: string): Promise<readonly DeviceTokenRow[]> {
    return this.devices.find({ where: { userId }, order: { createdAt: 'DESC' } });
  }

  /**
   * Mark a token dead.
   *
   * Keyed by hash because that is what a provider's rejection gives us — the
   * adapter sent a token and got "gone" back, and it has no row id. Already
   * disabled rows are left alone, so the first reason recorded is the one kept.
   */
  async disable(tokenHash: string, reason: DeviceDisabledReason): Promise<boolean> {
    const result = await this.devices.update(
      { tokenHash, disabledAt: IsNull() },
      { disabledAt: new Date(), disabledReason: reason },
    );
    const changed = (result.affected ?? 0) > 0;
    if (changed) {
      this.logger.log(`device ${deviceFingerprint(tokenHash)} disabled (${reason})`);
    }
    return changed;
  }

  /**
   * The owner removing a device from their settings screen.
   *
   * Scoped by `userId` as well as `id` so the route cannot be used to disable
   * somebody else's phone by guessing a uuid, and a no-op returns `false`
   * rather than throwing — a second tap on Remove is not an error.
   */
  async removeForUser(userId: string, id: string): Promise<boolean> {
    const result = await this.devices.update(
      { id, userId, disabledAt: IsNull() },
      { disabledAt: new Date(), disabledReason: 'removed_by_user' },
    );
    return (result.affected ?? 0) > 0;
  }

  /** `AUTH-6` erasure. Returns how many rows went. */
  async eraseFor(userId: string): Promise<number> {
    const result = await this.devices.delete({ userId });
    return result.affected ?? 0;
  }
}
