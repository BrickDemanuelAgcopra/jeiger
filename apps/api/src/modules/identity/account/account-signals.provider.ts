/** `ACCOUNT_SIGNALS`, answered from `users` and `user_devices`. See the port. */

import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';

import type { AccountSignals, AccountSignalsPort } from './account-signals.port.js';

@Injectable()
export class AccountSignalsProvider implements AccountSignalsPort {
  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  /**
   * One statement, three facts.
   *
   * `sharedDeviceCount` is the interesting one: it counts *this account's*
   * devices whose `device_hash` also appears against some other account. The
   * `EXISTS` is deliberate rather than a join with a `DISTINCT` — a device on
   * fifty accounts must count once, because the signal is "this device is
   * shared" and not "how popular is it".
   *
   * `emailVerified` and `phoneVerified` are **nullable**, and the null means
   * "there is no address / no number on this account at all". That is a real
   * state — `users_identifier_check` requires one of the pair, not both — and
   * the detector treats an absent half as unknown rather than as unverified,
   * which is what stops `unverified_contact` firing on every email-only
   * account in the platform.
   *
   * A deleted account answers `null`: its rows are on their way out and a score
   * about them is a score about nobody.
   */
  async signalsFor(userId: string, now: Date = new Date()): Promise<AccountSignals | null> {
    const rows: {
      created_at: Date;
      email_verified: boolean | null;
      phone_verified: boolean | null;
      device_count: string;
      shared_device_count: string;
    }[] = await this.dataSource.query(
      `SELECT u.created_at,
              CASE WHEN u.email_index IS NULL THEN NULL ELSE u.email_verified_at IS NOT NULL END AS email_verified,
              CASE WHEN u.phone_index IS NULL THEN NULL ELSE u.phone_verified_at IS NOT NULL END AS phone_verified,
              (SELECT count(*) FROM user_devices d WHERE d.user_id = u.id) AS device_count,
              (SELECT count(*) FROM user_devices d
                WHERE d.user_id = u.id
                  AND EXISTS (SELECT 1 FROM user_devices o
                               WHERE o.device_hash = d.device_hash
                                 AND o.user_id <> u.id)) AS shared_device_count
         FROM users u
        WHERE u.id = $1 AND u.deleted_at IS NULL`,
      [userId],
    );

    const row = rows[0];
    if (row === undefined) return null;

    return {
      accountAgeHours: Math.max(
        0,
        (now.getTime() - new Date(row.created_at).getTime()) / 3_600_000,
      ),
      deviceCount: Number(row.device_count),
      sharedDeviceCount: Number(row.shared_device_count),
      emailVerified: row.email_verified,
      phoneVerified: row.phone_verified,
    };
  }
}
