/**
 * Fakes for the ports `RbacService` and `EligibilityService` depend on.
 *
 * Narrow on purpose, like `test/modules/config/support/fakes.ts`: the RBAC
 * cache needs three Redis methods and a grant lookup needs one query builder
 * shape, so a test that stood up PostgreSQL to assert "a revocation drops the
 * cached entry" would be measuring PostgreSQL rather than the rule.
 */

import { vi } from 'vitest';
import type { EntityManager } from 'typeorm';

import type { RedisKeyValue } from '../../../../../src/infra/redis/redis.types.js';

/** An in-memory Redis with a call log, so round trips are assertable. */
export class FakeKeyValue implements RedisKeyValue {
  readonly store = new Map<string, string>();
  readonly calls: { op: 'get' | 'set' | 'del'; key: string }[] = [];
  /** Set to make every command throw, standing in for a Redis outage. */
  failing = false;

  async get(key: string): Promise<string | null> {
    this.calls.push({ op: 'get', key });
    if (this.failing) throw new Error('redis is down');
    return this.store.get(key) ?? null;
  }

  async set(key: string, value: string): Promise<'OK'> {
    this.calls.push({ op: 'set', key });
    if (this.failing) throw new Error('redis is down');
    this.store.set(key, value);
    return 'OK';
  }

  async del(key: string): Promise<number> {
    this.calls.push({ op: 'del', key });
    if (this.failing) throw new Error('redis is down');
    return this.store.delete(key) ? 1 : 0;
  }

  countOf(op: 'get' | 'set' | 'del'): number {
    return this.calls.filter((call) => call.op === op).length;
  }
}

/** One row as `RbacService.grantRows` selects it. */
export interface FakeGrantRow {
  id: string;
  user_id: string;
  role: string;
  scope: string;
  scope_id: string | null;
  job_title: string | null;
  location_ids: string[] | null;
  modules: string[] | null;
  granted_by: string | null;
  granted_at: Date;
}

export function grantRow(overrides: Partial<FakeGrantRow> = {}): FakeGrantRow {
  return {
    id: '11111111-1111-4111-8111-111111111111',
    user_id: 'u1',
    role: 'super_admin',
    scope: 'internal',
    scope_id: null,
    job_title: null,
    location_ids: [],
    modules: [],
    granted_by: null,
    granted_at: new Date('2026-09-07T00:00:00.000Z'),
    ...overrides,
  };
}

/**
 * A `Repository<UserRole>` stand-in whose `createQueryBuilder` records the
 * predicates it was given and answers with whatever rows the test supplies.
 *
 * The filtering is done here rather than by the builder so a test can assert
 * *that the query was scoped* — the property that stops one business's manager
 * removing another's team member — without a database.
 */
export function fakeUserRoleRepository(rows: FakeGrantRow[]) {
  const predicates: Record<string, unknown>[] = [];

  const builder = {
    innerJoin: () => builder,
    select: () => builder,
    addSelect: () => builder,
    orderBy: () => builder,
    andWhere: (_clause: string, parameters: Record<string, unknown>) => {
      predicates.push(parameters);
      return builder;
    },
    getRawMany: async () =>
      rows.filter((row) =>
        predicates.every((predicate) => {
          if ('userId' in predicate) return row.user_id === predicate.userId;
          if ('scopeId' in predicate) return row.scope_id === predicate.scopeId;
          if ('assignmentId' in predicate) return row.id === predicate.assignmentId;
          return true;
        }),
      ),
  };

  return {
    predicates,
    repository: {
      createQueryBuilder: () => {
        predicates.length = 0;
        return builder;
      },
    },
  };
}

/** A `DataSource` whose `transaction` hands back a recording `EntityManager`. */
export function fakeDataSource(manager: Partial<EntityManager>) {
  return {
    transaction: vi.fn(async (runner: (manager: EntityManager) => Promise<unknown>) =>
      runner(manager as EntityManager),
    ),
  };
}
