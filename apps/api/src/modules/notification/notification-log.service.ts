/**
 * Step 11 of PDD §12: the delivery log.
 *
 * Two Cassandra tables, both written on every terminal outcome — sent, failed,
 * suppressed, throttled, capped, opted out, no template, no address. Logging the
 * refusals is the point: "why did this user not get the email?" is the question
 * this table exists to answer, and a log of successes cannot answer it.
 *
 * **It never fails a delivery.** A write here is evidence of something that has
 * already happened. Throwing would turn a Cassandra blip into a retried job and
 * therefore a *second* email — the log would have caused the duplicate it was
 * meant to record. So every failure is logged at `error` and swallowed.
 *
 * **It never receives an address.** The caller passes the channel and the
 * destination; this service hashes it. A Cassandra keyspace has no column
 * encryption, and an email address in one is an email address in every backup of
 * one (CLAUDE.md, Security).
 */

import { randomUUID } from 'node:crypto';

import { Injectable, Logger } from '@nestjs/common';
import type { DeliveryOutcome, NotificationChannel } from '@jeiger/contracts';

import { CassandraService } from '../../infra/cassandra/cassandra.service.js';
import { addressHash } from './address.js';

/** One line of the log. */
export interface DeliveryLogEntry {
  readonly notificationId: string;
  readonly recipientKey: string;
  readonly templateKey: string;
  readonly category: string;
  readonly channel: NotificationChannel;
  readonly locale: string;
  readonly outcome: DeliveryOutcome;
  /** `smtp`, `sendgrid`, `brevo`, `twilio`, `inbox`, or `none` when nothing ran. */
  readonly provider: string;
  readonly providerMessageId?: string | undefined;
  readonly attempt: number;
  readonly error?: string | undefined;
  /** The raw destination. Hashed here; never stored. */
  readonly address?: string | undefined;
  readonly correlationId?: string | undefined;
  /** Injected by tests; defaults to now. */
  readonly sentAt?: Date | undefined;
}

const INSERT_BY_RECIPIENT = `
  INSERT INTO notification_log (
    recipient_key, sent_at, notification_id, template_key, category, channel, locale,
    outcome, provider, provider_message_id, attempt, error, address_hash, correlation_id
  ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`;

const INSERT_BY_ID = `
  INSERT INTO notification_log_by_id (
    notification_id, channel, recipient_key, template_key, outcome, provider,
    provider_message_id, attempt, error, sent_at
  ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`;

@Injectable()
export class NotificationLogService {
  private readonly logger = new Logger(NotificationLogService.name);

  constructor(private readonly cassandra: CassandraService) {}

  /**
   * Record one attempt.
   *
   * The two inserts go in one unlogged batch. Unlogged because they are two
   * different partitions and a logged batch would buy cross-partition atomicity
   * at a real coordinator cost — for a log, a `notification_log` row without its
   * `_by_id` twin is a worse outcome than nothing only if someone is querying by
   * id for a send that failed to write, which is a lookup that returns nothing
   * either way.
   */
  async record(entry: DeliveryLogEntry): Promise<void> {
    const sentAt = entry.sentAt ?? new Date();
    const hash = entry.address === undefined ? null : addressHash(entry.channel, entry.address);

    try {
      await this.cassandra.for('core').batch([
        {
          query: INSERT_BY_RECIPIENT,
          params: [
            entry.recipientKey,
            sentAt,
            entry.notificationId,
            entry.templateKey,
            entry.category,
            entry.channel,
            entry.locale,
            entry.outcome,
            entry.provider,
            entry.providerMessageId ?? null,
            entry.attempt,
            entry.error ?? null,
            hash,
            entry.correlationId ?? null,
          ],
        },
        {
          query: INSERT_BY_ID,
          params: [
            entry.notificationId,
            entry.channel,
            entry.recipientKey,
            entry.templateKey,
            entry.outcome,
            entry.provider,
            entry.providerMessageId ?? null,
            entry.attempt,
            entry.error ?? null,
            sentAt,
          ],
        },
      ]);
    } catch (error) {
      // Never rethrown: see the header. A lost log line is worse than nothing;
      // a duplicated email caused by a lost log line is worse than that.
      this.logger.error(
        `notification_log write failed for ${entry.templateKey}/${entry.channel} ` +
          `(${entry.notificationId}): ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  /**
   * Every channel's outcome for one send.
   *
   * The support console's "what happened to this?" and, in the integration
   * suite, the assertion that the pipeline actually logged.
   */
  async findByNotificationId(notificationId: string): Promise<readonly Record<string, unknown>[]> {
    const rows = await this.cassandra
      .for('core')
      .rows('SELECT * FROM notification_log_by_id WHERE notification_id = ?', [notificationId]);
    return rows.map(toPlainRow);
  }

  /**
   * The most recent lines for one recipient, newest first.
   *
   * A single-partition slice — the table is clustered `sent_at DESC` — so the
   * limit is applied by Cassandra rather than by this process.
   */
  async findByRecipient(key: string, limit = 50): Promise<readonly Record<string, unknown>[]> {
    const rows = await this.cassandra
      .for('core')
      .rows('SELECT * FROM notification_log WHERE recipient_key = ? LIMIT ?', [key, limit]);
    return rows.map(toPlainRow);
  }
}

/**
 * A driver `Row` as a plain object.
 *
 * `types.Row` carries the driver's own accessors; a caller that JSON-serialises
 * one gets those as well as the columns, and a test asserting on it has to know
 * the difference. `Object.assign` rather than a spread so the copy is one
 * allocation per row on a path that can return fifty.
 */
function toPlainRow(row: Record<string, unknown>): Record<string, unknown> {
  return Object.assign({}, row);
}

/** A fresh notification id. One per trigger; every channel line shares it. */
export function newNotificationId(): string {
  return randomUUID();
}
