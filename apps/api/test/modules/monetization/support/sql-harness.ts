/**
 * A `DataSource` whose manager records every `query` and answers from a
 * handler — for the monetization stores, which run plain parameterised SQL
 * through `manager.query` and map the rows themselves.
 */

import type { DataSource, EntityManager } from 'typeorm';

export interface SqlCall {
  readonly sql: string;
  readonly params: readonly unknown[];
}

export type SqlHandler = (sql: string, params: readonly unknown[]) => unknown;

export interface SqlHarness {
  readonly dataSource: DataSource;
  readonly manager: EntityManager;
  readonly calls: SqlCall[];
}

export function sqlHarness(handler: SqlHandler = () => []): SqlHarness {
  const calls: SqlCall[] = [];
  const query = async (sql: string, params: readonly unknown[] = []) => {
    calls.push({ sql, params });
    return handler(sql, params);
  };
  const manager = { query } as never as EntityManager;
  const dataSource = {
    manager,
    transaction: async <T>(work: (m: EntityManager) => Promise<T>) => work(manager),
  } as never as DataSource;
  return { dataSource, manager, calls };
}
