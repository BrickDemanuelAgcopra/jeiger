/**
 * `request.ageYears` — the input PDD §6 step 2 has been waiting for.
 *
 * `packages/contracts/src/eligibility.ts` says it outright: "`ageYears` arrives
 * from the profile module once P18 stores a birthdate; until then it is always
 * absent, which is why an age rule is never satisfied". So the two properties
 * to hold are the arithmetic and the failure posture:
 *
 * - the age is **computed from a cached birthdate**, not cached itself, so it
 *   is right the morning after somebody's birthday;
 * - the cache **fails open** (read through to PostgreSQL) and the value **fails
 *   closed** (an age that cannot be established is left absent, which every age
 *   rule already treats as a denial);
 * - the guard **never refuses**, so a cache blip cannot 403 a route with no age
 *   rule on it.
 */

import { describe, expect, it, vi } from 'vitest';

import { ProfileAgeGuard } from '../../../src/modules/profile/age/profile-age.guard.js';
import {
  ProfileAgeService,
  ageInYears,
} from '../../../src/modules/profile/age/profile-age.service.js';
import { FakeRedis, USER } from './support/fakes.js';

/** A `DataSource` whose query builder answers with one `value_json`. */
function dataSource(value: unknown, calls: { count: number }) {
  const builder = {
    innerJoin: () => builder,
    where: () => builder,
    andWhere: () => builder,
    select: () => builder,
    getRawOne: async () => {
      calls.count += 1;
      return value === undefined ? undefined : { value };
    },
  };
  return { getRepository: () => ({ createQueryBuilder: () => builder }) } as never;
}

function build(value: unknown) {
  const calls = { count: 0 };
  const redis = new FakeRedis();
  return { calls, redis, service: new ProfileAgeService(dataSource(value, calls), redis as never) };
}

const NOW = new Date('2026-09-09T12:00:00.000Z');

describe('ageInYears', () => {
  it('counts whole years in UTC', () => {
    expect(ageInYears('1994-03-17', NOW)).toBe(32);
  });

  it('does not round up before the birthday', () => {
    // The day before turning 18 is 17, which is the whole point of an age gate.
    expect(ageInYears('2008-09-10', NOW)).toBe(17);
    expect(ageInYears('2008-09-09', NOW)).toBe(18);
    expect(ageInYears('2008-08-09', NOW)).toBe(18);
  });

  it('handles a 29 February birthdate without inventing a day', () => {
    expect(ageInYears('2004-02-29', new Date('2026-02-28T12:00:00.000Z'))).toBe(21);
    expect(ageInYears('2004-02-29', new Date('2026-03-01T12:00:00.000Z'))).toBe(22);
  });

  it('answers `undefined` for anything that is not a date', () => {
    expect(ageInYears('not-a-date', NOW)).toBeUndefined();
    // A future birthdate is not a negative age; it is an answer nobody should
    // act on, and PDD §6 step 2 already denies on `undefined`.
    expect(ageInYears('2030-01-01', NOW)).toBeUndefined();
  });
});

describe('the service', () => {
  it('reads the birthdate once and serves the rest from cache', async () => {
    const { service, calls } = build('1994-03-17');

    expect(await service.ageYearsOf(USER, NOW)).toBe(32);
    expect(await service.ageYearsOf(USER, NOW)).toBe(32);
    expect(calls.count).toBe(1);
  });

  it('caches "not answered" too, so most accounts do not re-query', async () => {
    const { service, calls } = build(undefined);

    expect(await service.ageYearsOf(USER, NOW)).toBeUndefined();
    expect(await service.ageYearsOf(USER, NOW)).toBeUndefined();
    expect(calls.count).toBe(1);
  });

  it('caches the birthdate rather than the age', async () => {
    // Which is why there is no midnight-tracking TTL: the same cached value
    // answers 31 the day before a birthday and 32 the day after.
    const { service } = build('1994-09-10');

    expect(await service.ageYearsOf(USER, new Date('2026-09-09T12:00:00.000Z'))).toBe(31);
    expect(await service.ageYearsOf(USER, new Date('2026-09-10T12:00:00.000Z'))).toBe(32);
  });

  it('reads through to the database when the cache is unreachable', async () => {
    const { service, redis, calls } = build('1994-03-17');
    redis.broken = true;

    // Fails *open*: the cache exists to avoid a query, not to be the truth.
    expect(await service.ageYearsOf(USER, NOW)).toBe(32);
    expect(calls.count).toBe(1);
  });

  it('ignores a `value_json` that is not a date string', async () => {
    // A row written another way is not trusted to be a birthdate.
    const { service } = build({ year: 1994 });
    expect(await service.ageYearsOf(USER, NOW)).toBeUndefined();
  });
});

/** The slice of an `ExecutionContext` the guard actually touches. */
const context = (request: unknown, type = 'http') =>
  ({
    getType: () => type,
    switchToHttp: () => ({ getRequest: () => request }),
  }) as never;

describe('the guard', () => {
  it('attaches the age to the request', async () => {
    const { service } = build('1994-03-17');
    const request: Record<string, unknown> = { user: { id: USER } };

    expect(await new ProfileAgeGuard(service).canActivate(context(request))).toBe(true);
    expect(request['ageYears']).toBeGreaterThan(18);
  });

  it('leaves it absent for an account with no birthdate', async () => {
    const { service } = build(undefined);
    const request: Record<string, unknown> = { user: { id: USER } };

    await new ProfileAgeGuard(service).canActivate(context(request));
    expect(request['ageYears']).toBeUndefined();
  });

  it('does not query at all for an anonymous request', async () => {
    // `can()` answers for logged-out visitors, and they have no birthdate by
    // construction; a query here would be a round trip per public page view.
    const { service, calls } = build('1994-03-17');
    const request: Record<string, unknown> = {};

    expect(await new ProfileAgeGuard(service).canActivate(context(request))).toBe(true);
    expect(calls.count).toBe(0);
  });

  it('never refuses, even when the lookup throws', async () => {
    // Refusing here would turn a database blip into a 403 on routes with no age
    // rule at all. The denial belongs to the step that is asking the question.
    const service = {
      ageYearsOf: vi.fn(async () => {
        throw new Error('postgres is down');
      }),
    } as never;
    const request: Record<string, unknown> = { user: { id: USER } };

    expect(await new ProfileAgeGuard(service).canActivate(context(request))).toBe(true);
    expect(request['ageYears']).toBeUndefined();
  });

  it('skips a non-HTTP context', async () => {
    const { service, calls } = build('1994-03-17');
    expect(await new ProfileAgeGuard(service).canActivate(context({}, 'ws'))).toBe(true);
    expect(calls.count).toBe(0);
  });
});
