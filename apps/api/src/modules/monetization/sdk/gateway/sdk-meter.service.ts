/**
 * Engine metering (TASK-107c · `MON-4` "usage metering"; ADR-172 §5) — Redis
 * counts, PostgreSQL keeps, the public API's arrangement (ADR-118 §8).
 *
 * A served call adds one to `sdk:meter:{utcDay}:{licenceId}` under its engine
 * and marks the pair dirty; the minutely `api-worker` flush copies each dirty
 * pair into `sdk_usage_daily` with `GREATEST`, so a replayed flush can neither
 * lower nor double a count. A lost Redis loses at most one flush interval of
 * **unbilled** calls — JEIGER's loss, never a licensee's.
 *
 * A call is one request, however large its input (q1191). Only a 2xx is
 * counted: a refused or failed call was not a service rendered.
 */

import { Injectable, Logger } from '@nestjs/common';
import { SDK_ENGINES, sdkDayOf, type SdkEngine } from '@jeiger/contracts';

import { InjectRedis } from '../../../../infra/redis/redis.decorators.js';
import {
  SDK_METER_FLUSH_BATCH,
  SDK_METER_RETENTION_SECONDS,
  parseSdkDirtyMember,
  sdkDirtyMember,
  sdkRedisKeys,
} from '../sdk.constants.js';
import { SdkStore } from '../sdk.store.js';
import type { SdkRedis, SdkUsageDailyRow } from '../sdk.types.js';

function isEngine(value: string): value is SdkEngine {
  return (SDK_ENGINES as readonly string[]).includes(value);
}

@Injectable()
export class SdkMeterService {
  private readonly logger = new Logger(SdkMeterService.name);

  constructor(
    @InjectRedis('cache') private readonly redis: SdkRedis,
    private readonly store: SdkStore,
  ) {}

  /** Count one served call. Never throws: the response is already on its way. */
  async record(licenceId: string, engine: SdkEngine, now = new Date()): Promise<void> {
    const day = sdkDayOf(now);
    const key = sdkRedisKeys.meter(day, licenceId);
    try {
      await this.redis.hincrby(key, engine, 1);
      await this.redis.expire(key, SDK_METER_RETENTION_SECONDS);
      await this.redis.sadd(sdkRedisKeys.meterDirty(), sdkDirtyMember(day, licenceId));
    } catch (error) {
      this.logger.error(
        `a ${engine} call by licence ${licenceId} was not metered: ` +
          (error instanceof Error ? error.message : 'unknown error'),
      );
    }
  }

  /** Copy up to one batch of dirty counters into `sdk_usage_daily`. */
  async flush(
    batch = SDK_METER_FLUSH_BATCH,
  ): Promise<{ readonly flushed: number; readonly more: boolean }> {
    const members = await this.redis.spop(sdkRedisKeys.meterDirty(), batch);
    const pairs = members.map(parseSdkDirtyMember).filter((pair) => pair !== null);
    if (pairs.length === 0) return { flushed: 0, more: false };

    const rows: SdkUsageDailyRow[] = [];
    try {
      for (const pair of pairs) {
        // oxlint-disable-next-line no-await-in-loop -- one small hash per pair, bounded by the batch.
        const counts = await this.redis.hgetall(sdkRedisKeys.meter(pair.day, pair.licenceId));
        for (const [field, value] of Object.entries(counts)) {
          const calls = Number(value);
          if (!isEngine(field) || !Number.isSafeInteger(calls) || calls < 0) continue;
          rows.push({ licenceId: pair.licenceId, day: pair.day, engine: field, calls });
        }
      }
      await this.store.upsertDaily(rows);
    } catch (error) {
      // Put the pairs back so the next run retries them.
      await this.redis.sadd(sdkRedisKeys.meterDirty(), ...members);
      throw error;
    }
    return { flushed: rows.length, more: members.length >= batch };
  }
}
