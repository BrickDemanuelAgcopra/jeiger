/* oxlint-disable no-await-in-loop -- the per-send partitions are deleted one at
   a time. Cassandra applies each `DELETE` at LOCAL_QUORUM, and a `Promise.all`
   over an account's whole delivery history is a burst against the coordinator
   for no gain in a job that is not waiting on a person. */
/**
 * What the notification engine erases and exports for one person (`AUTH-6`).
 *
 * The identity module runs both jobs and knows nothing about these five tables
 * — CLAUDE.md forbids it from reading them, and this is how that rule survives
 * PDD §15's "GDPR/CCPA export jobs" and "hard erasure across Postgres,
 * Cassandra, search and object store". The registration is one call in
 * `onModuleInit`, the same shape `DatingModeHook` uses for the `can()` mode
 * registry.
 *
 * Both halves come from one interface deliberately: an export that omits these
 * rows and an erasure that leaves them are the same bug seen from two
 * directions, and implementing one without the other is not possible here.
 *
 * Five tables, and one deliberate omission.
 *
 * - `device_tokens` is P34's push addresses. It *does* cascade from `users`,
 *   unlike the two below it, and is still deleted explicitly here: erasure
 *   removes a module's rows before PostgreSQL is touched at all, so relying on
 *   the cascade would leave a live push token behind for whatever part of the
 *   job runs between the two.
 * - `inbox_items` and `notification_preferences` are this module's PostgreSQL
 *   rows. They carry no foreign key to `users` — they predate it (P09 shipped
 *   before P10 created the table) — so nothing cascades and the deletion is
 *   explicit. That is worth knowing rather than fixing: an inbox item is
 *   addressed to a *recipient*, which is not always an account.
 * - `notification_log` is the Cassandra delivery log, partitioned by
 *   `recipient_key`, which is the user's id for anyone who has an account.
 *   One `DELETE` removes the whole partition.
 * - `notification_log_by_id` is the same data partitioned the other way, and it
 *   cannot be deleted by user. So the ids are read out of the first table
 *   before it is dropped, and each partition is deleted by id. Missing that
 *   step would leave a per-send row naming the erased account's `recipient_key`
 *   in a table nobody would think to look in.
 *
 * **`suppression_list` is deliberately left alone.** Its rows are keyed by
 * `address_hash` and are facts about an *address*, not about an account: a
 * hard bounce or a spam complaint. Deleting one because the account that
 * happened to hold that address was erased would resume mailing somebody who
 * asked to stop — the opposite of what data protection wants, and a
 * deliverability incident besides. Recorded here so the omission reads as a
 * decision rather than as an oversight.
 */

import { Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';

import { NotificationExportSectionSchema, type NotificationExportSection } from '@jeiger/contracts';

import { CassandraService } from '../../infra/cassandra/cassandra.service.js';
import { DataRightsRegistry } from '../../infra/data-rights/data-rights.registry.js';
import type { ErasureOutcome } from '../../infra/data-rights/data-rights.types.js';
import { DeviceTokenService, toRegisteredDevice } from './devices/device-token.service.js';
import { DeviceTokenStore } from './devices/device-token.store.js';
import { InboxItemRow } from './entities/inbox-item.entity.js';
import { NotificationPreferenceRow } from './entities/notification-preference.entity.js';

/**
 * How many inbox items an export carries.
 *
 * `notification.inbox_retention_days` already bounds the table, so this is a
 * second, harder ceiling for the pathological account — a thousand messages is
 * far more than anyone's real inbox and small enough to build in one job.
 */
const INBOX_EXPORT_LIMIT = 1_000;

@Injectable()
export class NotificationDataRightsContributor implements OnModuleInit {
  private readonly logger = new Logger(NotificationDataRightsContributor.name);

  constructor(
    @InjectRepository(InboxItemRow) private readonly inbox: Repository<InboxItemRow>,
    @InjectRepository(NotificationPreferenceRow)
    private readonly preferences: Repository<NotificationPreferenceRow>,
    private readonly cassandra: CassandraService,
    private readonly devices: DeviceTokenService,
    private readonly deviceStore: DeviceTokenStore,
    private readonly registry: DataRightsRegistry,
  ) {}

  onModuleInit(): void {
    this.registry.register({
      name: 'notification',
      erase: async (userId) => this.erase(userId),
      exportFor: async (userId) => this.exportFor(userId),
    });
  }

  /** Idempotent: a second run finds nothing and reports zeroes. */
  private async erase(userId: string): Promise<ErasureOutcome> {
    const [inbox, preferences, devices] = await Promise.all([
      this.inbox.delete({ userId }),
      this.preferences.delete({ userId }),
      this.devices.eraseFor(userId),
    ]);

    const logLines = await this.eraseDeliveryLog(userId);

    return {
      removed: {
        inbox_items: inbox.affected ?? 0,
        notification_preferences: preferences.affected ?? 0,
        device_tokens: devices,
        notification_log: logLines,
      },
    };
  }

  /**
   * What this module holds about a person, as JSON (`AUTH-6`).
   *
   * Preferences, inbox items and registered devices — the three things the
   * subject would recognise as *theirs*, and the same three a settings screen
   * shows them. The delivery log is deliberately absent: its rows carry an
   * `address_hash` and a provider message id and describe the platform's
   * operational history rather than the person's own content, and the useful
   * half of it ("what did you send me") is already the inbox. Recorded here so
   * the omission reads as a decision.
   *
   * Validated against `NotificationExportSectionSchema` before it is returned,
   * because a section that does not match its own contract is a document the
   * recipient's tools cannot read — and this is the last place that can notice.
   */
  private async exportFor(userId: string): Promise<NotificationExportSection> {
    const [preferences, inbox, devices] = await Promise.all([
      this.preferences.find({ where: { userId }, order: { category: 'ASC' } }),
      this.inbox.find({
        where: { userId },
        order: { createdAt: 'DESC' },
        take: INBOX_EXPORT_LIMIT,
      }),
      this.deviceStore.listFor(userId),
    ]);

    return NotificationExportSectionSchema.parse({
      preferences: preferences.map((row) => ({
        category: row.category,
        email: row.email,
        sms: row.sms,
        push: row.push,
        inbox: row.inbox,
        marketingOptIn: row.marketingOptIn,
        updatedAt: row.updatedAt.toISOString(),
      })),
      inbox: inbox.map((item) => ({
        templateKey: item.templateKey,
        category: item.category,
        title: item.title,
        body: item.body,
        createdAt: item.createdAt.toISOString(),
        readAt: item.readAt?.toISOString() ?? null,
      })),
      /*
       * The same projection `/me/devices` answers with, reused rather than
       * rewritten — which is what keeps the token out of the archive. A
       * hand-written mapping here is exactly where a `token: row.token` would
       * one day appear, and an export file is downloaded, forwarded and kept.
       */
      devices: devices.map((row) => {
        const { id: _id, ...device } = toRegisteredDevice(row);
        return device;
      }),
    });
  }

  /**
   * Drop both delivery-log tables for one recipient.
   *
   * The id list is read first because `notification_log_by_id` is partitioned
   * by `notification_id` and there is no other way to name its partitions. A
   * `LIMIT` is deliberately absent: this must remove *everything*, and a
   * partition that has grown large is exactly the account whose log matters.
   */
  private async eraseDeliveryLog(userId: string): Promise<number> {
    const client = this.cassandra.for('core');

    const rows = await client.rows(
      'SELECT notification_id FROM notification_log WHERE recipient_key = ?',
      [userId],
    );

    const ids = new Set<string>();
    for (const row of rows) {
      const id = row.get('notification_id') as unknown;
      if (id !== null && id !== undefined) ids.add(String(id));
    }

    for (const id of ids) {
      await client.execute('DELETE FROM notification_log_by_id WHERE notification_id = ?', [id]);
    }
    await client.execute('DELETE FROM notification_log WHERE recipient_key = ?', [userId]);

    if (rows.length > 0) {
      this.logger.log(
        `erased ${String(rows.length)} delivery-log line(s) across ${String(ids.size)} send(s) ` +
          `for user ${userId}`,
      );
    }
    return rows.length;
  }
}
