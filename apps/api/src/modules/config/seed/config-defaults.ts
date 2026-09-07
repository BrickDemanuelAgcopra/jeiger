/**
 * The catalogue's defaults, as `config` rows.
 *
 * One function with two callers, on purpose:
 *
 *  - the **migration** that creates the table seeds it, so a fresh database is
 *    usable the moment it is migrated (the P07 acceptance criterion: "seed
 *    migration with all defaults");
 *  - **`pnpm db:seed`** applies it again, so a key added to the catalogue after
 *    that migration lands in existing databases without needing a migration of
 *    its own.
 *
 * Both are idempotent through `ON CONFLICT (key, scope) DO NOTHING`: an
 * administrator's value is never overwritten by a redeploy. That is the whole
 * reason this is `DO NOTHING` rather than an upsert — a seeder that "restores
 * defaults" on every deploy would silently revert product decisions.
 *
 * Keys in `CONFIG_KEYS_WITHOUT_DEFAULT` are skipped: they have no default *by
 * design* (a tax rate, a ranking weight, an AI model id), and inserting a
 * placeholder would be exactly the guess the catalogue refuses to make.
 */

import { CONFIG_KEYS, CONFIG_SCOPE_GLOBAL } from '@jeiger/contracts';

export interface ConfigDefaultRow {
  readonly key: string;
  readonly scope: string;
  readonly value: unknown;
}

/** Every catalogued key that has a default, at scope `global`. */
export function configDefaultRows(): ConfigDefaultRow[] {
  return CONFIG_KEYS.filter((definition) => definition.default !== undefined).map((definition) => ({
    key: definition.key,
    scope: CONFIG_SCOPE_GLOBAL,
    value: definition.default,
  }));
}

/**
 * Anything that runs a parameterised statement — TypeORM's `QueryRunner` (what a
 * migration holds) and `EntityManager` (what `db:seed` holds) both satisfy it.
 *
 * Declared structurally rather than as `Pick<QueryRunner, 'query'>` because
 * TypeORM's own `query` is generic in its return type, which makes it awkward to
 * supply a recording fake — the same reason the infra clients are declared as
 * narrow ports in their `*.types.ts` files.
 */
export interface ParameterisedQuery {
  query(sql: string, parameters?: unknown[]): Promise<unknown>;
}

/**
 * Insert the defaults, leaving any existing row alone.
 *
 * One statement with a `jsonb[]`-shaped `unnest`, rather than a loop: seventy
 * round-trips inside a migration's transaction is seventy chances for the
 * pre-deploy job to time out on a slow link, and the row count is only going to
 * grow.
 */
export async function insertConfigDefaults(executor: ParameterisedQuery): Promise<void> {
  const rows = configDefaultRows();
  if (rows.length === 0) return;

  await executor.query(
    `INSERT INTO config (key, scope, value_json, updated_by, updated_at)
     SELECT key, scope, value_json::jsonb, NULL, now()
       FROM unnest($1::text[], $2::text[], $3::text[]) AS t(key, scope, value_json)
     ON CONFLICT (key, scope) DO NOTHING`,
    [
      rows.map((row) => row.key),
      rows.map((row) => row.scope),
      // Serialised here rather than passed as objects: `pg` would send a
      // JavaScript array or a bare number as its own inferred type, and
      // `text[]` of JSON documents is the one shape that survives every value
      // the catalogue holds — scalars, arrays and objects alike.
      rows.map((row) => JSON.stringify(row.value)),
    ],
  );
}
