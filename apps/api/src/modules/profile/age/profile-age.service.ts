/**
 * The caller's age, for PDD §6 step 2.
 *
 * `packages/contracts/src/eligibility.ts` says it outright: "`ageYears` arrives
 * from the profile module once P18 stores a birthdate; until then it is always
 * absent, which is why an age rule is never satisfied". This is that. Until it
 * existed, every `eligibility_rules` row stating an age band denied everybody,
 * silently and correctly.
 *
 * Three decisions.
 *
 * **The birthdate is cached, not the age.** An age is wrong the morning after
 * somebody's birthday, so caching it would need a TTL that tracked midnight in
 * a timezone nobody has established. A birthdate does not change, so the cache
 * is a plain TTL and the age is computed from it on every request.
 *
 * **The cache fails open; the value fails closed.** An unreachable Redis reads
 * through to PostgreSQL, because the cache exists to avoid a query rather than
 * to be the truth. A birthdate that cannot be established at all leaves
 * `ageYears` absent — and `evaluateEligibility` treats an unknown age as a
 * denial, which is what CLAUDE.md's "age gating enforced server-side" requires.
 *
 * **"Not answered" is cached too.** Most accounts have no birthdate, and a
 * sentinel is what stops every one of their requests re-querying. It expires on
 * the same clock, so answering the field takes effect within the TTL rather
 * than needing an invalidation from the write path — which would be a coupling
 * between the value writer and this cache for a delay nobody notices.
 */

import { Injectable, Logger } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';

import { InjectRedis } from '../../../infra/redis/redis.decorators.js';
import type { RedisKeyValue } from '../../../infra/redis/redis.types.js';
import { ProfileFieldValueRow } from '../entities/profile-field-value.entity.js';
import { ProfileFieldRow } from '../entities/profile-field.entity.js';

/** The catalogue key that establishes an age. Seeded `required` by P16. */
export const BIRTHDATE_FIELD_KEY = 'birthdate';

const CACHE_PREFIX = 'profile:birthdate';

/** What is stored for an account that has not answered. */
const NO_BIRTHDATE = '-';

/**
 * How long a cached birthdate lives.
 *
 * One hour: long enough that a busy account's requests are one query, short
 * enough that answering the field takes effect without an invalidation hook. A
 * cache bound rather than a product rule, so it is a constant.
 */
const CACHE_TTL_SECONDS = 3_600;

@Injectable()
export class ProfileAgeService {
  private readonly logger = new Logger(ProfileAgeService.name);

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @InjectRedis('cache') private readonly cache: RedisKeyValue,
  ) {}

  /** Whole years, or `undefined` when the platform does not know. */
  async ageYearsOf(userId: string, now: Date = new Date()): Promise<number | undefined> {
    const birthdate = await this.birthdateOf(userId);
    return birthdate === undefined ? undefined : ageInYears(birthdate, now);
  }

  /** The stored ISO date, or `undefined`. Cached both ways. */
  async birthdateOf(userId: string): Promise<string | undefined> {
    const key = `${CACHE_PREFIX}:${userId}`;

    const cached = await this.read(key);
    if (cached !== null) return cached === NO_BIRTHDATE ? undefined : cached;

    const stored = await this.query(userId);
    await this.write(key, stored ?? NO_BIRTHDATE);
    return stored ?? undefined;
  }

  /**
   * The one query.
   *
   * Joined on the catalogue key rather than on a hard-coded uuid, because a
   * field's id is per installation and its key is the catalogue's. Both tables
   * belong to this module, so the join breaks no boundary.
   */
  private async query(userId: string): Promise<string | null> {
    const row = await this.dataSource
      .getRepository(ProfileFieldValueRow)
      .createQueryBuilder('value')
      .innerJoin(ProfileFieldRow, 'field', 'field.id = value.field_id')
      .where('value.user_id = :userId', { userId })
      .andWhere('field.key = :key', { key: BIRTHDATE_FIELD_KEY })
      .select('value.value_json', 'value')
      .getRawOne<{ value: unknown }>();

    // `value_json` for a `date` field is a bare JSON string, which the driver
    // hands back as a string. Anything else is a row written another way and is
    // not trusted to be a date.
    return typeof row?.value === 'string' ? row.value : null;
  }

  private async read(key: string): Promise<string | null> {
    try {
      return await this.cache.get(key);
    } catch (error) {
      this.logger.warn(
        `birthdate cache unavailable, reading through: ` +
          (error instanceof Error ? error.message : String(error)),
      );
      return null;
    }
  }

  private async write(key: string, value: string): Promise<void> {
    try {
      await this.cache.set(key, value, 'EX', CACHE_TTL_SECONDS);
    } catch {
      // A cache that cannot be written is a cache miss next time. Nothing else.
    }
  }
}

/**
 * Whole years between a date and now, in UTC.
 *
 * UTC rather than the caller's timezone: an age gate that flickered as somebody
 * crossed a border would be a worse answer than one that is consistent, and no
 * document states which timezone a birthday is observed in.
 */
export function ageInYears(birthdate: string, now: Date): number | undefined {
  const born = new Date(`${birthdate}T00:00:00.000Z`);
  if (Number.isNaN(born.getTime())) return undefined;

  let years = now.getUTCFullYear() - born.getUTCFullYear();
  const monthDelta = now.getUTCMonth() - born.getUTCMonth();
  if (monthDelta < 0 || (monthDelta === 0 && now.getUTCDate() < born.getUTCDate())) years -= 1;

  return years < 0 ? undefined : years;
}
