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
 */

import { Injectable, Logger } from '@nestjs/common';
import type { PublicApiResource } from '@jeiger/contracts';

import { InjectRedis } from '../../../../infra/redis/redis.decorators.js';
import {
  METER_FLUSH_BATCH,
  METER_RETENTION_SECONDS,
  dirtyMember,
  isMeteredResource,
  parseDirtyMember,
  redisKeys,
} from '../public-api.constants.js';
import { PublicApiStore } from '../public-api.store.js';
import type { ApiUsageDailyRow, PublicApiRedis } from '../public-api.types.js';

@Injectable()
export class MeterService {
  private readonly logger = new Logger(MeterService.name);

  constructor(
    @InjectRedis('cache') private readonly redis: PublicApiRedis,
    private readonly store: PublicApiStore,
  ) {}

  /** Count one served call. Never throws: the response is already on its way. */
  async record(
    applicationId: string,
    resource: PublicApiResource,
    now = new Date(),
  ): Promise<void> {
    const day = now.toISOString().slice(0, 10);
    const key = redisKeys.meter(day, applicationId);
    try {
      await this.redis.hincrby(key, resource, 1);
      await this.redis.expire(key, METER_RETENTION_SECONDS);
      await this.redis.sadd(redisKeys.meterDirty(), dirtyMember(day, applicationId));
    } catch (error) {
      this.logger.error(
        `a ${resource} call by ${applicationId} was served and not metered: ` +
          (error instanceof Error ? error.message : 'unknown error'),
      );
    }
  }

  /** Copy up to one batch of dirty counters into `api_usage_daily`. */
  async flush(
    batch = METER_FLUSH_BATCH,
  ): Promise<{ readonly flushed: number; readonly more: boolean }> {
    const members = await this.redis.spop(redisKeys.meterDirty(), batch);
    const pairs = members.map(parseDirtyMember).filter((pair) => pair !== null);
    if (pairs.length === 0) return { flushed: 0, more: false };

    const rows: ApiUsageDailyRow[] = [];
    try {
      for (const pair of pairs) {
        // oxlint-disable-next-line no-await-in-loop -- one small hash per pair, bounded by the batch.
        const counts = await this.redis.hgetall(redisKeys.meter(pair.day, pair.applicationId));
        for (const [resource, calls] of Object.entries(counts)) {
          if (!isMeteredResource(resource)) continue;
          const value = Number(calls);
          if (!Number.isSafeInteger(value) || value < 0) continue;
          rows.push({ applicationId: pair.applicationId, day: pair.day, resource, calls: value });
        }
      }
      await this.store.upsertDaily(rows);
    } catch (error) {
      // Put the pairs back so the next run retries them.
      await this.redis.sadd(redisKeys.meterDirty(), ...members);
      throw error;
    }
    return { flushed: rows.length, more: members.length >= batch };
  }
}
