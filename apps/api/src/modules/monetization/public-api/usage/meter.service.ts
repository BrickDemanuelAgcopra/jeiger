/**
 * Metering (`MON-3`: "metering + monthly rollup") — Redis counts, PostgreSQL keeps.
 *
 * A successful call adds one to `api:meter:{utcDay}:{applicationId}` under its
 * resource and marks the pair dirty; the minutely `api-worker` flush copies each
 * dirty pair into `api_usage_daily` with `GREATEST`, so a replayed flush can
 * neither lower nor double a count. This is the ads module's arrangement (P79):
 * Redis is the counting truth, PostgreSQL the billing truth, and a lost Redis
 * loses at most one flush interval of **unbilled** calls — JEIGER's loss, never
 * a customer's.
 *
 * A call is one request, however many records a list returns (ADR-118 §8). Only
 * a 2xx is counted: a refused or failed call was not a service rendered.
 *
 * **P91b** adds two counters to the same hash, under `signal:<name>` fields, for
 * the abuse detectors and nothing else: `rate_limited` (a call the tier's limit
 * refused) and `paged` (a served list call that carried a cursor). They flush
 * into `api_usage_signals_daily`, never into the billed table, so a refused call
 * is still never a billed one.
 */

import { Injectable, Logger } from '@nestjs/common';
import { API_USAGE_SIGNALS, type ApiUsageSignal, type PublicApiResource } from '@jeiger/contracts';

import { InjectRedis } from '../../../../infra/redis/redis.decorators.js';
import {
  METER_FLUSH_BATCH,
  METER_RETENTION_SECONDS,
  dirtyMember,
  isMeteredResource,
  parseDirtyMember,
  redisKeys,
} from '../public-api.constants.js';
import { ApiBillingStore, type ApiSignalRow } from '../billing/api-billing.store.js';
import { PublicApiStore } from '../public-api.store.js';
import type { ApiUsageDailyRow, PublicApiRedis } from '../public-api.types.js';

const SIGNAL_FIELD_PREFIX = 'signal:';

/** The hash field a detector signal is counted under. */
export function signalField(signal: ApiUsageSignal): string {
  return `${SIGNAL_FIELD_PREFIX}${signal}`;
}

function signalOfField(field: string): ApiUsageSignal | null {
  if (!field.startsWith(SIGNAL_FIELD_PREFIX)) return null;
  const name = field.slice(SIGNAL_FIELD_PREFIX.length);
  return (API_USAGE_SIGNALS as readonly string[]).includes(name) ? (name as ApiUsageSignal) : null;
}

@Injectable()
export class MeterService {
  private readonly logger = new Logger(MeterService.name);

  constructor(
    @InjectRedis('cache') private readonly redis: PublicApiRedis,
    private readonly store: PublicApiStore,
    private readonly signals: ApiBillingStore,
  ) {}

  /** Count one served call. Never throws: the response is already on its way. */
  async record(
    applicationId: string,
    resource: PublicApiResource,
    now = new Date(),
  ): Promise<void> {
    await this.count(applicationId, resource, now, `a ${resource} call`);
  }

  /** Count one detector signal (P91b). Never throws: a lost signal only makes a detector see less. */
  async signal(applicationId: string, signal: ApiUsageSignal, now = new Date()): Promise<void> {
    await this.count(applicationId, signalField(signal), now, `a ${signal} signal`);
  }

  /** Copy up to one batch of dirty counters into `api_usage_daily`. */
  async flush(
    batch = METER_FLUSH_BATCH,
  ): Promise<{ readonly flushed: number; readonly more: boolean }> {
    const members = await this.redis.spop(redisKeys.meterDirty(), batch);
    const pairs = members.map(parseDirtyMember).filter((pair) => pair !== null);
    if (pairs.length === 0) return { flushed: 0, more: false };

    const rows: ApiUsageDailyRow[] = [];
    const signalRows: ApiSignalRow[] = [];
    try {
      for (const pair of pairs) {
        // oxlint-disable-next-line no-await-in-loop -- one small hash per pair, bounded by the batch.
        const counts = await this.redis.hgetall(redisKeys.meter(pair.day, pair.applicationId));
        for (const [field, calls] of Object.entries(counts)) {
          const value = Number(calls);
          if (!Number.isSafeInteger(value) || value < 0) continue;
          if (isMeteredResource(field)) {
            rows.push({
              applicationId: pair.applicationId,
              day: pair.day,
              resource: field,
              calls: value,
            });
            continue;
          }
          const signal = signalOfField(field);
          if (signal !== null) {
            signalRows.push({
              applicationId: pair.applicationId,
              day: pair.day,
              signal,
              count: value,
            });
          }
        }
      }
      await this.store.upsertDaily(rows);
      await this.signals.upsertSignals(signalRows);
    } catch (error) {
      // Put the pairs back so the next run retries them.
      await this.redis.sadd(redisKeys.meterDirty(), ...members);
      throw error;
    }
    return { flushed: rows.length, more: members.length >= batch };
  }

  private async count(
    applicationId: string,
    field: string,
    now: Date,
    what: string,
  ): Promise<void> {
    const day = now.toISOString().slice(0, 10);
    const key = redisKeys.meter(day, applicationId);
    try {
      await this.redis.hincrby(key, field, 1);
      await this.redis.expire(key, METER_RETENTION_SECONDS);
      await this.redis.sadd(redisKeys.meterDirty(), dirtyMember(day, applicationId));
    } catch (error) {
      this.logger.error(
        `${what} by ${applicationId} was not metered: ` +
          (error instanceof Error ? error.message : 'unknown error'),
      );
    }
  }
}
