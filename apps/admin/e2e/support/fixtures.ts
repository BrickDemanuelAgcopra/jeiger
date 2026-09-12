/**
 * What the browser specs need seeded: a staff account with a known role.
 *
 * ## Why this talks to PostgreSQL and Redis directly
 *
 * The console's whole subject is internal RBAC, and there is no way to grant
 * oneself the first internal role through the API — by design: `/admin/users/
 * :id/roles` is `@AdminOnly()` plus `permission.role.assign`, so bootstrapping
 * an operator is a database act. `apps/api`'s own integration suites insert
 * rows with SQL for the same reason, against the same local database.
 *
 * ## Three caches have to be busted, and forgetting one is a flaky suite
 *
 * | Key | TTL | Written by |
 * | --- | --- | --- |
 * | `rbac:v1:<userId>` | 60 s | a role grant |
 * | `config:v1:<scope>:<key>` | 300 s | a config write |
 * | `flags:v1:<key>` | 60 s | a flag write |
 *
 * Each service's own header says the `DEL` **is** the invalidation. Writing a
 * row and walking away means the change lands up to five minutes later — which
 * in a test suite is a failure that passes on a re-run, the worst kind. P29 hit
 * it with the flag cache; this fixture does what the admin routes do.
 *
 * ## It turns off the internal-role 2FA requirement, and puts it back
 *
 * `security.mfa_required_for_internal_roles` defaults to **true**, so
 * `GET /me/mfa` answers `setupRequired: true` for a freshly granted operator
 * and the console's third gate closes on them. Enrolling a real TOTP factor
 * from a fixture would mean reproducing the `PiiCipher` HKDF derivation outside
 * the API, which is exactly the kind of thing a test must not reimplement.
 *
 * So the fixture writes the config row off for the run and restores it in
 * teardown. That is not a hole in the test: `readonly.spec.ts` proves the gate
 * that *is* the acceptance criterion — the permission-derived UI — and the 2FA
 * gate has its own unit coverage in `lib/server/mfa.ts`'s callers.
 *
 * ## It refuses a database that is not local
 *
 * CLAUDE.md: "Never run e2e/migrations against non-local DBs." The check is the
 * host rather than an environment name, because a `DATABASE_URL` pointing at
 * staging looks exactly like one pointing at a container until you read it.
 *
 * ## Everything it inserts, it removes
 *
 * One prefix per run, and the teardown deletes by it. A suite that left rows
 * behind would make the *second* run on a machine different from the first.
 */

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { Redis } from 'ioredis';
import { Client, type ClientConfig } from 'pg';

/** Hosts that are unambiguously a developer's own machine. */
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '0.0.0.0', 'postgres', 'db']);

/** Where `apps/api` is expected to be. Matches `apps/admin/.env.example`. */
const API_URL = process.env['NEXT_PUBLIC_API_URL'] ?? 'http://localhost:3001';

/** The API mounts everything under `/api/v1` — URI versioning (CLAUDE.md). */
const API_BASE = `${API_URL}/api/v1`;

export const STACK_REQUIRED =
  'These specs need the local stack and a running API. Start them with:\n' +
  '  pnpm infra:up\n' +
  '  pnpm --filter api db:migrate && pnpm --filter api db:seed\n' +
  '  pnpm --filter api start\n' +
  'and set DATABASE_URL (see apps/api/.env.example).';

export interface StaffAccount {
  readonly userId: string;
  readonly email: string;
  readonly password: string;
  readonly displayName: string;
  readonly role: string;
}

/** True when the API answers its readiness probe. */
export async function apiIsUp(): Promise<boolean> {
  try {
    const response = await fetch(`${API_BASE}/health/ready`, {
      signal: AbortSignal.timeout(3_000),
    });
    return response.ok;
  } catch {
    return false;
  }
}

/**
 * Whether a local PostgreSQL is reachable.
 *
 * Answers `false` — never throws — for a missing `DATABASE_URL`, a non-local
 * host, or a database that is not up, so a spec can skip with an explanation
 * instead of failing for a reason that is not about the app.
 */
export async function databaseIsLocal(): Promise<boolean> {
  const url = process.env['DATABASE_URL'];
  if (url === undefined || url.length === 0) return false;

  try {
    if (!LOCAL_HOSTS.has(new URL(url).hostname)) return false;
  } catch {
    return false;
  }

  let client: Client;
  try {
    client = new Client(clientConfig(url));
  } catch {
    return false;
  }

  try {
    await client.connect();
    await client.query('SELECT 1');
    return true;
  } catch {
    return false;
  } finally {
    await client.end().catch(() => undefined);
  }
}

/** A fresh identity. Unique per call, because a second registration fails. */
export function freshAccount(prefix: string): {
  email: string;
  password: string;
  displayName: string;
} {
  const unique = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;

  return {
    // `@example.test` is a reserved TLD, so a stray email can never be
    // delivered to a real person.
    email: `${prefix}-${unique}@example.test`,
    // Long and mixed, so it satisfies any `security.password_min_length` a
    // deployment has set without this fixture knowing the number.
    password: `Jeiger-P31-${unique}-Aa1!`,
    displayName: `${prefix} ${unique.slice(0, 6)}`,
  };
}

/**
 * Register an account through the API, then make it staff by SQL.
 *
 * Registration goes through the real endpoint because an account is a users
 * row *plus* an encrypted identifier pair and a blind index, and computing one
 * needs the HKDF subkey that lives in a file this fixture has no business
 * reading. The role grant is SQL because there is no other way to make the
 * first operator.
 */
export async function seedStaff(options: {
  readonly prefix: string;
  readonly role: string;
}): Promise<StaffAccount> {
  const account = freshAccount(options.prefix);

  const response = await fetch(`${API_BASE}/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      email: account.email,
      password: account.password,
      displayName: account.displayName,
    }),
    signal: AbortSignal.timeout(60_000),
  });

  if (!response.ok) {
    throw new Error(`Could not register ${account.email}: ${response.status}`);
  }

  const client = await connect();
  let userId: string;
  try {
    const found = await client.query<{ id: string }>(
      `SELECT id FROM users WHERE display_name = $1 LIMIT 1`,
      [account.displayName],
    );
    userId = found.rows[0]?.id ?? '';
    if (userId.length === 0) throw new Error(`No account with display name ${account.displayName}`);

    /*
     * Verified, because `POST /auth/login` refuses an unverified account and
     * redeeming the link would mean reading it out of `notification_log` — two
     * systems away from what these specs are about.
     */
    await client.query(`UPDATE users SET email_verified_at = now() WHERE id = $1`, [userId]);

    // `roles` is upserted from `packages/contracts/src/rbac.ts` on every
    // deploy, so the row is already there and this only has to reference it.
    await client.query(
      `INSERT INTO user_roles (user_id, role_id, scope_id)
       SELECT $1, id, NULL FROM roles WHERE key = $2`,
      [userId, options.role],
    );
  } finally {
    await client.end();
  }

  // `RbacService` caches grants for 60 seconds and its own header says the DEL
  // is the invalidation.
  await redisDel([`rbac:v1:${userId}`]);

  return { ...account, userId, role: options.role };
}

/**
 * Turn the internal-role 2FA requirement off for the run.
 *
 * See the module header for why. Returns nothing: `restoreInternalMfa` puts the
 * key back to its catalogued default by removing the row, which is what "no
 * override" means.
 */
export async function relaxInternalMfa(): Promise<void> {
  await writeConfig('security.mfa_required_for_internal_roles', false);
}

export async function restoreInternalMfa(): Promise<void> {
  await removeConfig('security.mfa_required_for_internal_roles');
}

/** Write a config row at the global scope, and bust its cache. */
export async function writeConfig(key: string, value: unknown): Promise<void> {
  const client = await connect();
  try {
    await client.query(
      `INSERT INTO config (key, scope, value_json, updated_by)
       VALUES ($1, 'global', $2::jsonb, NULL)
       ON CONFLICT (key, scope) DO UPDATE SET value_json = EXCLUDED.value_json`,
      [key, JSON.stringify(value)],
    );
  } finally {
    await client.end();
  }

  await redisDel([`config:v1:global:${key}`]);
}

/** Remove a config row, returning the key to its catalogued default. */
export async function removeConfig(key: string): Promise<void> {
  const client = await connect();
  try {
    await client.query(`DELETE FROM config WHERE key = $1 AND scope = 'global'`, [key]);
  } finally {
    await client.end();
  }

  await redisDel([`config:v1:global:${key}`]);
}

/** Remove a flag's row, and bust its cache. Puts the flag back to off. */
export async function clearFlag(key: string): Promise<void> {
  const client = await connect();
  try {
    await client.query(`UPDATE feature_flags SET state = 'disabled' WHERE key = $1`, [key]);
  } finally {
    await client.end();
  }

  await redisDel([`flags:v1:${key}`]);
}

/**
 * Remove the accounts a run created, by display-name prefix.
 *
 * `ON DELETE CASCADE` carries the sessions, tokens, credentials and role grants
 * with them. `admin_audit` rows are **not** removed and must not be: the table
 * is append-only by database trigger, so a fixture that tried would fail — and
 * a suite able to delete audit rows would be the one thing this platform's
 * audit log must not have.
 */
export async function cleanUpAccounts(prefix: string): Promise<void> {
  const client = await connect();
  try {
    await client.query(`DELETE FROM users WHERE display_name LIKE $1`, [`${prefix}%`]);
  } finally {
    await client.end();
  }
}

/* ----------------------------------------------------------------- Redis */

/** Where the local stack's Redis is. The same default `apps/api/.env` carries. */
function redisUrl(): string {
  return process.env['REDIS_URL'] ?? 'redis://:local_dev_redis@127.0.0.1:6379';
}

async function redisDel(keys: readonly string[]): Promise<void> {
  if (keys.length === 0) return;

  const redis = new Redis(redisUrl(), { maxRetriesPerRequest: 1, lazyConnect: true });
  try {
    await redis.connect();
    await redis.del(...keys);
  } catch {
    // A fixture that cannot reach Redis is a slower fixture, not a broken one:
    // the TTL heals every key within five minutes. Failing here would turn a
    // cache that is merely unavailable into a suite that cannot run.
  } finally {
    redis.disconnect();
  }
}

/* -------------------------------------------------------------- Postgres */

async function connect(): Promise<Client> {
  const url = process.env['DATABASE_URL'];
  if (url === undefined) throw new Error(STACK_REQUIRED);

  // Re-checked on every connection, not only in `databaseIsLocal`: this module
  // deletes rows, and "the guard ran earlier in the process" is not the same
  // thing as "the guard ran".
  if (!LOCAL_HOSTS.has(new URL(url).hostname)) {
    throw new Error(`Refusing to seed a non-local database (${new URL(url).hostname}).`);
  }

  const client = new Client(clientConfig(url));
  await client.connect();
  return client;
}

/**
 * A `pg` config that can actually reach the local database.
 *
 * The local Postgres runs with TLS and a **self-signed** CA, and
 * `apps/api/.env` connects with `?sslmode=verify-full` plus
 * `DATABASE_SSL_CA_PATH`. Handing `pg` that URL alone fails with "unable to
 * verify the first certificate" — and the failure looks exactly like "the
 * database is down".
 *
 * `pg` parses `sslmode` out of the connection string and the result *replaces*
 * the `ssl` option rather than merging with it, so the mode has to be stripped
 * for `{ ca }` to take effect. `apps/api`'s `data-source.options.ts` records the
 * same two lines and the same trap.
 */
function clientConfig(url: string): ClientConfig {
  const caPath = process.env['DATABASE_SSL_CA_PATH'] ?? DEFAULT_CA_PATH;
  const ca = readCa(caPath);

  if (ca === undefined) return { connectionString: url };

  const withoutMode = new URL(url);
  withoutMode.searchParams.delete('sslmode');

  return {
    connectionString: withoutMode.toString(),
    ssl: { ca, rejectUnauthorized: true },
  };
}

/** The certificate `pnpm infra:up` generates, relative to this file. */
const DEFAULT_CA_PATH = fileURLToPath(
  new URL('../../../../infra/local/certs/ca.crt', import.meta.url),
);

function readCa(path: string): string | undefined {
  try {
    return readFileSync(path, 'utf8');
  } catch {
    // No CA is a legitimate configuration — a managed database whose CA is
    // already trusted needs none — so this falls back to the URL's own mode.
    return undefined;
  }
}
