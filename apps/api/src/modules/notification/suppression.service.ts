/**
 * The suppression list — the half of PDD §12's step 4 that nothing overrides.
 *
 * Reads are on the delivery path, one per message, so they are a primary-key
 * lookup on `(channel, address_hash)` and nothing else. There is no cache: the
 * table is small, the query is an index probe, and a cached *absence* is exactly
 * the entry that would keep mail flowing to an address that complained thirty
 * seconds ago. Correctness here is worth a round-trip.
 *
 * **The list holds hashes.** The caller passes the address; this service hashes
 * it with the same normalisation the unsubscribe token and the delivery log use
 * (`address.ts`), which is the only reason a bounce recorded by a webhook and a
 * check made by a send agree with each other.
 *
 * A **failed read lets the message through**, and this is the one place that
 * choice is genuinely uncomfortable. The alternative — fail closed — means a
 * PostgreSQL blip stops every verification email in the system, which is an
 * outage; failing open means a short window in which a suppressed address might
 * receive one more message, which is a complaint. The database being unreachable
 * already fails the request that triggered the send in almost every case, so the
 * window is narrow, and the failure is logged at `error` rather than swallowed
 * quietly.
 */

import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, IsNull, LessThanOrEqual, Repository } from 'typeorm';
import type { NotificationChannel, SuppressionReason } from '@jeiger/contracts';

import { addressHash } from './address.js';
import { SuppressionEntry } from './entities/suppression-entry.entity.js';

export interface SuppressionInput {
  readonly channel: NotificationChannel;
  /** The raw destination; hashed here, never stored. */
  readonly address: string;
  readonly reason: SuppressionReason;
  readonly sourceTemplateKey?: string | undefined;
  /** `null` or omitted is permanent. */
  readonly expiresAt?: Date | null | undefined;
}

@Injectable()
export class SuppressionService {
  private readonly logger = new Logger(SuppressionService.name);

  constructor(
    @InjectRepository(SuppressionEntry)
    private readonly entries: Repository<SuppressionEntry>,
  ) {}

  /**
   * Is this destination suppressed right now?
   *
   * An entry whose `expires_at` has passed does not suppress: a soft bounce
   * lapses. It is left in the table for the sweep rather than deleted on read,
   * because a read on the delivery path should not take a write lock.
   */
  async isSuppressed(
    channel: NotificationChannel,
    address: string,
    now = new Date(),
  ): Promise<boolean> {
    try {
      const entry = await this.entries.findOne({
        where: { channel, addressHash: addressHash(channel, address) },
      });
      if (entry === null) return false;
      return entry.expiresAt === null || entry.expiresAt > now;
    } catch (error) {
      this.logger.error(
        `suppression check failed for ${channel}; letting the message through: ` +
          `${error instanceof Error ? error.message : String(error)}`,
      );
      return false;
    }
  }

  /**
   * TASK-174 (q1279): why each of these addresses is suppressed right now —
   * the hosts' guest list shows a bounce as DeliveryError and an unsubscribe
   * or a complaint as Unsubscribed. One query for the lot; an address with no
   * live entry is absent. Fails open like `isSuppressed`: a list drawn without
   * delivery statuses is still a list.
   */
  async reasonsFor(
    channel: NotificationChannel,
    addresses: readonly string[],
    now = new Date(),
  ): Promise<Map<string, SuppressionReason>> {
    const reasons = new Map<string, SuppressionReason>();
    if (addresses.length === 0) return reasons;
    const byHash = new Map(addresses.map((address) => [addressHash(channel, address), address]));
    try {
      const entries = await this.entries.find({
        where: { channel, addressHash: In([...byHash.keys()]) },
      });
      for (const entry of entries) {
        const address = byHash.get(entry.addressHash);
        if (address === undefined) continue;
        if (entry.expiresAt !== null && entry.expiresAt <= now) continue;
        reasons.set(address, entry.reason);
      }
    } catch (error) {
      this.logger.error(
        `suppression lookup failed for ${channel}; showing no delivery statuses: ` +
          `${error instanceof Error ? error.message : String(error)}`,
      );
    }
    return reasons;
  }

  /**
   * Add or refresh an entry.
   *
   * An upsert, because the same address bouncing twice is one fact, and because
   * a soft bounce that later becomes a complaint has to be able to *escalate* —
   * the new reason and the new (usually null) expiry replace the old ones.
   */
  async suppress(input: SuppressionInput): Promise<void> {
    await this.entries
      .createQueryBuilder()
      .insert()
      .into(SuppressionEntry)
      .values({
        channel: input.channel,
        addressHash: addressHash(input.channel, input.address),
        reason: input.reason,
        sourceTemplateKey: input.sourceTemplateKey ?? null,
        expiresAt: input.expiresAt ?? null,
      })
      .orUpdate(['reason', 'source_template_key', 'expires_at'], ['channel', 'address_hash'])
      .execute();
  }

  /**
   * Suppress by hash rather than by address.
   *
   * The unsubscribe endpoint's entry point: the token carries the hash and never
   * the address, so this is the only way that flow can write a row at all. That
   * is the point — the link in a mail-provider's logs is then not an email
   * address in a mail-provider's logs.
   */
  async suppressHash(
    channel: NotificationChannel,
    hash: string,
    reason: SuppressionReason,
    sourceTemplateKey?: string,
  ): Promise<void> {
    await this.entries
      .createQueryBuilder()
      .insert()
      .into(SuppressionEntry)
      .values({
        channel,
        addressHash: hash,
        reason,
        sourceTemplateKey: sourceTemplateKey ?? null,
        expiresAt: null,
      })
      .orUpdate(['reason', 'source_template_key', 'expires_at'], ['channel', 'address_hash'])
      .execute();
  }

  /** Remove an entry — an operator clearing a mistaken bounce. */
  async release(channel: NotificationChannel, address: string): Promise<boolean> {
    const result = await this.entries.delete({
      channel,
      addressHash: addressHash(channel, address),
    });
    return (result.affected ?? 0) > 0;
  }

  /** Delete lapsed entries. Run by the sweep; permanent entries are never touched. */
  async purgeExpired(now = new Date()): Promise<number> {
    const result = await this.entries.delete({ expiresAt: LessThanOrEqual(now) });
    return result.affected ?? 0;
  }

  /** How many permanent entries exist, for the ops dashboard. */
  async countPermanent(): Promise<number> {
    return this.entries.count({ where: { expiresAt: IsNull() } });
  }
}
