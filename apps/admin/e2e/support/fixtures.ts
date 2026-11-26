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

import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { setTimeout as wait } from 'node:timers/promises';

import { Redis } from 'ioredis';
import { Client, type ClientConfig } from 'pg';
import { test } from '@playwright/test';

/** Hosts that are unambiguously a developer's own machine. */
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '0.0.0.0', 'postgres', 'db']);

/** Where `apps/api` is expected to be. Matches `apps/admin/.env.example`. */
const API_URL = process.env['NEXT_PUBLIC_API_URL'] ?? 'http://localhost:3001';

/** The API mounts everything under `/api/v1` — URI versioning (CLAUDE.md). */
const API_BASE = `${API_URL}/api/v1`;

/** The API root the specs call directly, for a read the console itself makes. */
export const API_BASE_URL = API_BASE;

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

/**
 * True when the API answers its readiness probe.
 *
 * Asks up to five times, a second apart, while the API is listening but not
 * ready: on a busy CI runner one Cassandra ping can run past Terminus's 2 s
 * budget and fail a single probe, and a spec whose `beforeAll` read that one
 * `false` skipped itself (CI run 38455155756, business 3/3). Nothing listening
 * is an answer at once, so a local run without the stack still skips quickly.
 */
export async function apiIsUp(): Promise<boolean> {
  return probeReady(5);
}

async function probeReady(attemptsLeft: number): Promise<boolean> {
  try {
    const response = await fetch(`${API_BASE}/health/ready`, {
      signal: AbortSignal.timeout(3_000),
    });
    if (response.ok || attemptsLeft <= 1) return response.ok;
  } catch (error) {
    if (attemptsLeft <= 1 || isRefused(error)) return false;
  }
  await wait(1_000);
  return probeReady(attemptsLeft - 1);
}

function isRefused(error: unknown): boolean {
  const cause: unknown = error instanceof Error ? error.cause : undefined;
  return (
    typeof cause === 'object' && cause !== null && 'code' in cause && cause.code === 'ECONNREFUSED'
  );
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

/**
 * A fresh identity. Unique per call, because a second registration fails — and
 * because the **display name is how every seeder finds the row it just made**.
 *
 * An account's address is stored encrypted with a keyed blind index, so a
 * fixture cannot look one up by email without the HKDF subkey it has no
 * business reading. The display name is the only handle, which makes its
 * uniqueness load-bearing rather than cosmetic: two accounts sharing one in a
 * single run means a seeder silently returns the *other* account's id, and
 * everything downstream is then asserted against the wrong person. P32 lost an
 * evening to exactly that — `unique.slice(0, 6)` is the first six characters of
 * a base-36 millisecond clock, which only changes every 1 296 ms, so two
 * accounts seeded in the same second collided.
 */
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
    // The whole of `unique`, not a prefix of it: see above.
    displayName: `${prefix} ${unique}`,
  };
}

/**
 * A `POST /auth/*` that waits out the `auth` throttle bucket instead of failing.
 *
 * The bucket is twenty a minute per api-core, and a CI shard that registers
 * and signs in more than that got a 429 back as "Could not register" (PR #44's
 * run 38506336463, admin 3/4). The API answers a 429 with how long the block
 * lasts (`Retry-After`, seconds: unsuffixed, because the one registered
 * throttler is `default`), so this waits that long, extends the running test's
 * or hook's timeout by the same amount, and asks again: three
 * attempts at most, after which the 429 reaches the caller as before. The same
 * helper as `apps/business/e2e/support/fixtures.ts`; the bucket itself is a
 * security control and stays as it is.
 */
export async function authPost(path: string, body: unknown): Promise<Response> {
  for (let attempt = 1; ; attempt += 1) {
    // oxlint-disable-next-line no-await-in-loop -- a retry waits for the one before it.
    const response = await fetch(`${API_BASE}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(60_000),
    });
    if (response.status !== 429 || attempt === 3) return response;

    const seconds = Number(response.headers.get('retry-after'));
    const waitMs = (Number.isFinite(seconds) && seconds > 0 ? seconds : 60) * 1000 + 500;
    test.info().setTimeout(test.info().timeout + waitMs);
    // oxlint-disable-next-line no-await-in-loop -- the wait is the point.
    await wait(waitMs);
  }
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

  const response = await authPost('/auth/register', {
    email: account.email,
    password: account.password,
    displayName: account.displayName,
  });

  if (!response.ok) {
    throw new Error(`Could not register ${account.email}: ${response.status}`);
  }

  const client = await connect();
  let userId: string;
  try {
    userId = await onlyAccountNamed(client, account.displayName);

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

/** Turn a flag on, and bust its cache. The twin of {@link clearFlag}. */
export async function enableFlag(key: string): Promise<void> {
  const client = await connect();
  try {
    await client.query(`UPDATE feature_flags SET state = 'enabled' WHERE key = $1`, [key]);
  } finally {
    await client.end();
  }

  await redisDel([`flags:v1:${key}`]);
}

/**
 * A published listing with one question on it (P83d · `QA-1`).
 *
 * Written straight to the tables rather than through the API, because the
 * console's subject is **moderating** a question and getting one there through
 * two registrations and a form would be three minutes of somebody else's
 * criterion. `business_questions.author_id` is left null — an anonymous author
 * is a row the queue must still render, and it is also what an erasure leaves
 * behind.
 */
export async function seedQuestion(prefix: string): Promise<{
  readonly businessId: string;
  readonly questionId: string;
  readonly body: string;
}> {
  const client = await connect();
  const body = `Is there parking nearby ${prefix}?`;

  try {
    const { rows: business } = await client.query<{ id: string }>(
      `INSERT INTO businesses (slug, name, status, timezone, description)
       VALUES ($1, $2, 'published', 'Europe/London', 'Seeded for the Q&A console.')
       RETURNING id`,
      [`${prefix}-koya`, `${prefix} Koya`],
    );
    const businessId = business[0]?.id ?? '';

    const { rows: question } = await client.query<{ id: string }>(
      `INSERT INTO business_questions (business_id, author_id, body, status)
       VALUES ($1, NULL, $2, 'published')
       RETURNING id`,
      [businessId, body],
    );

    return { businessId, questionId: question[0]?.id ?? '', body };
  } finally {
    await client.end();
  }
}

/** Every row {@link seedQuestion} made, and nothing else. */
export async function cleanUpQuestions(prefix: string): Promise<void> {
  const client = await connect();
  try {
    await client.query(
      `DELETE FROM business_questions
        WHERE business_id IN (SELECT id FROM businesses WHERE slug LIKE $1)`,
      [`${prefix}%`],
    );
    await client.query(`DELETE FROM businesses WHERE slug LIKE $1`, [`${prefix}%`]);
  } finally {
    await client.end();
  }
}

/** What the queue now holds for one question, read straight from the row. */
export async function questionStatus(questionId: string): Promise<{
  readonly status: string;
  readonly removalReason: string | null;
} | null> {
  const client = await connect();
  try {
    const { rows } = await client.query<{ status: string; removal_reason: string | null }>(
      `SELECT status, removal_reason FROM business_questions WHERE id = $1`,
      [questionId],
    );
    const row = rows[0];
    return row === undefined ? null : { status: row.status, removalReason: row.removal_reason };
  } finally {
    await client.end();
  }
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
/**
 * Promotion packages a spec created, and every boost bought from one (P87e).
 *
 * `ad_packages` ships empty and the Boosts/Spotlights console is the only
 * thing that writes one, so a spec that creates one has to take it away
 * again — otherwise the next run's table has yesterday's package in it and
 * "the console shows what I just created" stops being a claim about anything.
 */
export async function cleanUpAdPackages(codePrefix: string): Promise<void> {
  const client = await connect();
  try {
    await client.query(
      `DELETE FROM ad_campaign_transitions
        WHERE campaign_id IN (
          SELECT id FROM ad_campaigns
           WHERE package_id IN (SELECT id FROM ad_packages WHERE code LIKE $1)
        )`,
      [`${codePrefix}%`],
    );
    await client.query(
      `DELETE FROM ad_campaigns WHERE package_id IN (SELECT id FROM ad_packages WHERE code LIKE $1)`,
      [`${codePrefix}%`],
    );
    await client.query(`DELETE FROM ad_packages WHERE code LIKE $1`, [`${codePrefix}%`]);
  } finally {
    await client.end();
  }
}

/** A package's prices as the table holds them — the assertion behind q681. */
export async function adPackagePrices(
  code: string,
): Promise<{ country: string | null; currency: string; amountMinor: number }[]> {
  const client = await connect();
  try {
    const { rows } = await client.query<{
      country: string | null;
      currency: string;
      amount_minor: string;
    }>(
      `SELECT pr.country, pr.currency, pr.amount_minor
         FROM ad_package_prices pr
         JOIN ad_packages p ON p.id = pr.package_id
        WHERE p.code = $1
        ORDER BY pr.country NULLS FIRST`,
      [code],
    );
    return rows.map((row) => ({
      country: row.country === null ? null : row.country.trim(),
      currency: row.currency.trim(),
      amountMinor: Number(row.amount_minor),
    }));
  } finally {
    await client.end();
  }
}

export async function cleanUpAccounts(prefix: string): Promise<void> {
  const client = await connect();
  try {
    await client.query(`DELETE FROM users WHERE display_name LIKE $1`, [`${prefix}%`]);
  } finally {
    await client.end();
  }
}

/* -------------------------------------------------------- P32 · seeding */

/**
 * A consumer account, registered and verified, with no internal role.
 *
 * The submission and entitlement specs both need somebody who is *not* staff: a
 * submission has a submitter and a subscription has a subscriber, and using the
 * operator's own account for either would prove less than it appears to — a
 * Super Admin resolves `can()` differently from everybody else.
 */
export async function seedConsumer(prefix: string): Promise<StaffAccount> {
  const account = freshAccount(prefix);

  const response = await authPost('/auth/register', {
    email: account.email,
    password: account.password,
    displayName: account.displayName,
  });
  if (!response.ok) throw new Error(`Could not register ${account.email}: ${response.status}`);

  const client = await connect();
  let userId: string;
  try {
    userId = await onlyAccountNamed(client, account.displayName);
    await client.query(`UPDATE users SET email_verified_at = now() WHERE id = $1`, [userId]);
  } finally {
    await client.end();
  }

  return { ...account, userId, role: 'consumer' };
}

/**
 * One access token per account, per run.
 *
 * `POST /auth/login` is in the `auth` throttle bucket — twenty a minute per
 * address — and each attempt costs an Argon2id hash. A `canFor` inside an
 * `expect.poll` signs in on every retry, which trips that bucket within a few
 * seconds and fails the spec with a 429 that looks like a broken login.
 *
 * Caching is safe as well as necessary: an access token carries identity and
 * deliberately nothing that goes stale — roles, entitlements and flags are all
 * re-resolved per request — so a token taken before a matrix change answers the
 * new matrix.
 */
const tokens = new Map<string, string>();

/** An access token for an account, through the real login route. */
export async function accessTokenFor(account: StaffAccount): Promise<string> {
  const cached = tokens.get(account.email);
  if (cached !== undefined) return cached;

  const response = await authPost('/auth/login', {
    email: account.email,
    password: account.password,
  });
  if (!response.ok) throw new Error(`Could not sign ${account.email} in: ${response.status}`);

  const payload = (await response.json()) as { tokens?: { accessToken?: string } };
  const token = payload.tokens?.accessToken;
  if (token === undefined) throw new Error('Login answered no access token.');

  tokens.set(account.email, token);
  return token;
}

/** A category, so a spec has something to file a business under. */
export async function seedCategory(slug: string): Promise<{ id: string }> {
  const client = await connect();
  try {
    /*
     * No `ON CONFLICT`: the unique key is `(kind, parent_id, slug)` with
     * `NULLS NOT DISTINCT`, which an `ON CONFLICT (slug)` would not match — and
     * every slug this fixture is given carries a per-run suffix, so a collision
     * is a bug worth failing on rather than a race to absorb.
     */
    const inserted = await client.query<{ id: string }>(
      `INSERT INTO categories (kind, parent_id, name, slug, status)
       VALUES ('business', NULL, $1, $1, 'active')
       RETURNING id`,
      [slug],
    );
    const id = inserted.rows[0]?.id;
    if (id === undefined) throw new Error(`Could not seed category ${slug}`);
    return { id };
  } finally {
    await client.end();
  }
}

/**
 * An `add` submission, waiting in feature map §8's queue.
 *
 * Submitted through the real route, because the duplicate engine runs at intake
 * and a row inserted by SQL would skip it — which is exactly the behaviour the
 * detail screen is about. The contact address is then marked verified by SQL:
 * proving it means redeeming a link out of `notification_log`, two systems away
 * from what this spec asserts, and the API refuses to approve an unverified
 * `add`.
 */
export async function seedAddSubmission(options: {
  readonly submitter: StaffAccount;
  readonly name: string;
  readonly categoryId: string;
}): Promise<{ id: string }> {
  const token = await accessTokenFor(options.submitter);

  const response = await fetch(`${API_BASE}/businesses/submissions`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
      /*
       * `@RequiresIdempotencyKey()` makes this mandatory, and rightly: a
       * submission is an invitation-shaped write, and a retried one that
       * created a second listing would be a duplicate the engine never saw.
       * Unique per call, because this fixture is asserting a *new* submission
       * each run rather than exercising the replay path — and letters, digits,
       * `_`, `-`, `.` and `:` only, which is why the listing's name (it has a
       * space in it) is not part of the key.
       */
      'Idempotency-Key': `p32-submission-${Date.now().toString(36)}`,
    },
    body: JSON.stringify({
      kind: 'add',
      payload: {
        kind: 'add',
        name: options.name,
        categoryIds: [options.categoryId],
        address: { line1: '1 High Street', country: 'GB' },
        coordinates: { latitude: 51.5265, longitude: -0.0785 },
        contactEmail: options.submitter.email,
      },
    }),
    signal: AbortSignal.timeout(60_000),
  });

  if (!response.ok) {
    const detail = await response.text();
    throw new Error(`Could not submit ${options.name}: ${response.status} ${detail}`);
  }

  const submission = (await response.json()) as { id: string };

  const client = await connect();
  try {
    await client.query(`UPDATE business_submissions SET email_verified_at = now() WHERE id = $1`, [
      submission.id,
    ]);
  } finally {
    await client.end();
  }

  return submission;
}

/**
 * A plan, and a live subscription to it for one account.
 *
 * By SQL rather than through `/admin/plans`, because the spec is about changing
 * a matrix rather than about creating a plan — and because the entitlement
 * cache has to be busted afterwards either way, which a fixture can do and a
 * spec's own HTTP call cannot.
 */
export async function seedPlanWithSubscriber(options: {
  readonly slug: string;
  readonly userId: string;
}): Promise<{ planId: string }> {
  const client = await connect();
  let planId: string;
  try {
    /*
     * `plans_price_check` refuses an active plan with no price unless it is its
     * audience's default, and `plans_interval_check` spells the intervals
     * `weekly | monthly | annual | lifetime`. Both are database constraints, so
     * a fixture that guessed either fails at insert rather than producing a
     * plan the resolver ignores.
     */
    const plan = await client.query<{ id: string }>(
      `INSERT INTO plans (slug, audience, name, interval, price_json, status)
       VALUES ($1, 'consumer', $1, 'monthly', '{"amount":499,"currency":"GBP"}'::jsonb, 'active')
       ON CONFLICT (slug) DO UPDATE SET status = 'active'
       RETURNING id`,
      [options.slug],
    );
    planId = plan.rows[0]?.id ?? '';
    if (planId.length === 0) throw new Error(`Could not seed plan ${options.slug}`);

    // `store` is one of web | apple | google | admin; a comped subscription is
    // `admin`, which is also what `POST /admin/users/:id/subscriptions` writes.
    await client.query(
      `INSERT INTO user_subscriptions (user_id, plan_id, status, store)
       VALUES ($1, $2, 'active', 'admin')`,
      [options.userId, planId],
    );
  } finally {
    await client.end();
  }

  await bustEntitlements(options.userId);
  return { planId };
}

/**
 * Drop an account's resolved-entitlement cache.
 *
 * `ENTITLEMENT_CACHE_PREFIX` in `apps/api` — restated here because this fixture
 * cannot import a Nest module constant, and asserted in practice by the specs
 * that read `/me/can` immediately after a write.
 *
 * `EntitlementMatrixService` caches the whole resolved matrix per account and
 * its own `del` **is** the invalidation. A fixture that wrote rows and walked
 * away would leave the spec's first `/me/can` answering from a snapshot taken
 * before the subscription existed — a failure that passes on a re-run, which is
 * the kind this suite must not have.
 */
export async function bustEntitlements(userId: string): Promise<void> {
  await redisDel([`entitlement:v1:${userId}`]);
}

/* ------------------------------------------------------- P32 · reading back */

/**
 * What `GET /me/can` answers for one account, read *as* that account.
 *
 * The whole of the entitlements criterion: the console writes the matrix and
 * this has to change. Reading it as the operator would prove nothing, because a
 * Super Admin resolves differently.
 */
export async function canFor(
  account: StaffAccount,
  key: string,
): Promise<{ allowed: boolean; reason?: string } | undefined> {
  const token = await accessTokenFor(account);
  const response = await fetch(`${API_BASE}/me/can?keys=${encodeURIComponent(key)}`, {
    headers: { Authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) return undefined;

  const payload = (await response.json()) as {
    decisions?: Record<string, { allowed: boolean; reason?: string }>;
  };
  return payload.decisions?.[key];
}

/**
 * The slugs the **public** taxonomy route offers — a consumer's filter list.
 *
 * Unauthenticated on purpose: the criterion is that a category created in the
 * console reaches the surface a visitor sees, and a read that carried a session
 * would prove something narrower.
 */
export async function publicCategorySlugs(): Promise<readonly string[]> {
  const response = await fetch(`${API_BASE}/taxonomy/categories`, {
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) return [];

  return flattenSlugs((await response.json()) as CategoryNode[]);
}

/** A category with its children, as the public route may answer it. */
interface CategoryNode {
  readonly slug: string;
  readonly children?: readonly CategoryNode[];
}

/**
 * Every slug in a tree, depth first.
 *
 * `GET /taxonomy/categories` answers a flat list or a tree depending on `?tree`,
 * and a caller that only read the top level would miss a child category — which
 * is most of them once the taxonomy is real.
 */
function flattenSlugs(rows: readonly CategoryNode[]): string[] {
  return rows.flatMap((row) => [row.slug, ...flattenSlugs(row.children ?? [])]);
}

/** Whether the public business route answers for a slug — "the business is live". */
export async function publicBusiness(idOrSlug: string): Promise<{
  readonly status: number;
  readonly name?: string;
}> {
  const response = await fetch(`${API_BASE}/businesses/${encodeURIComponent(idOrSlug)}`, {
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) return { status: response.status };

  const payload = (await response.json()) as { name?: string };
  return { status: response.status, ...(payload.name === undefined ? {} : { name: payload.name }) };
}

/* ------------------------------------------------------- P32 · cleaning up */

/** Remove the categories a run created, by slug prefix. */
export async function cleanUpCategories(prefix: string): Promise<void> {
  const client = await connect();
  try {
    await client.query(`DELETE FROM categories WHERE slug LIKE $1`, [`${prefix}%`]);
  } finally {
    await client.end();
  }
}

/** Remove the listings and submissions a run created, by name. */
export async function cleanUpBusinesses(prefix: string): Promise<void> {
  const client = await connect();
  try {
    await client.query(`DELETE FROM business_submissions WHERE payload_json->>'name' LIKE $1`, [
      `${prefix}%`,
    ]);
    await client.query(`DELETE FROM businesses WHERE name LIKE $1`, [`${prefix}%`]);
  } finally {
    await client.end();
  }
}

/** Remove the plans and subscriptions a run created, by slug prefix. */
export async function cleanUpPlans(prefix: string): Promise<void> {
  const client = await connect();
  try {
    await client.query(
      `DELETE FROM user_subscriptions WHERE plan_id IN (SELECT id FROM plans WHERE slug LIKE $1)`,
      [`${prefix}%`],
    );
    await client.query(`DELETE FROM plans WHERE slug LIKE $1`, [`${prefix}%`]);
  } finally {
    await client.end();
  }
}

/**
 * Take one feature key out of every plan except the one a spec is testing, and
 * give back what was removed so `afterAll` can put it back.
 *
 * ## Why a spec needs this
 *
 * `activePlanIds` resolves a subscriber's plans as *what they are subscribed to*
 * **plus the audience default**. A spec that seeds its own plan with an empty
 * matrix and then asserts "denied with reason `plan`" is therefore asserting
 * something about the default plan as well — and it has no control over that.
 *
 * On a freshly migrated database it is fine, because `entitlements` ships empty
 * (ADR-021, PRD §12 q33). On the staging environment P41a seeds it is not: the
 * seed grants every catalogued capability on `free` and `free_page`, so
 * `badges` is already allowed and the spec fails at its first assertion with a
 * message about the wrong thing entirely. That is how these three specs failed
 * on their first real run.
 *
 * The fix belongs here rather than in the seed. A test that reads ambient state
 * as its precondition is a test that passes because of where it ran, and the
 * seed's grant is deliberate — staging is not a paywall.
 */
export async function isolateFeatureKey(
  featureKey: string,
  keepPlanId: string,
): Promise<readonly { planId: string; valueJson: unknown }[]> {
  const client = await connect();
  try {
    const removed = await client.query<{ plan_id: string; value_json: unknown }>(
      `DELETE FROM entitlements WHERE feature_key = $1 AND plan_id <> $2
       RETURNING plan_id, value_json`,
      [featureKey, keepPlanId],
    );
    return removed.rows.map((row) => ({ planId: row.plan_id, valueJson: row.value_json }));
  } finally {
    await client.end();
  }
}

/** The value of one cell on an audience's default plan, `undefined` when there is none. */
async function defaultPlanCell(audience: string, featureKey: string): Promise<unknown> {
  const client = await connect();
  try {
    const found = await client.query<{ value_json: unknown }>(
      `SELECT e.value_json FROM entitlements e JOIN plans p ON p.id = e.plan_id
        WHERE p.audience = $1 AND p.is_default AND e.feature_key = $2`,
      [audience, featureKey],
    );
    return found.rows[0]?.value_json;
  } finally {
    await client.end();
  }
}

/** Write one cell on an audience's default plan, or remove it for `undefined`. */
async function setDefaultPlanCell(
  audience: string,
  featureKey: string,
  value: unknown,
): Promise<void> {
  const client = await connect();
  try {
    await (value === undefined
      ? client.query(
          `DELETE FROM entitlements e USING plans p
            WHERE p.id = e.plan_id AND p.audience = $1 AND p.is_default AND e.feature_key = $2`,
          [audience, featureKey],
        )
      : client.query(
          `INSERT INTO entitlements (plan_id, feature_key, value_json)
           SELECT id, $2, $3::jsonb FROM plans WHERE audience = $1 AND is_default
           ON CONFLICT (plan_id, feature_key) DO UPDATE SET value_json = EXCLUDED.value_json`,
          [audience, featureKey, JSON.stringify(value)],
        ));
  } finally {
    await client.end();
  }
}

/** Put back exactly what {@link isolateFeatureKey} removed. */
export async function restoreFeatureKey(
  featureKey: string,
  cells: readonly { planId: string; valueJson: unknown }[],
): Promise<void> {
  if (cells.length === 0) return;
  const client = await connect();
  try {
    for (const cell of cells) {
      // eslint-disable-next-line no-await-in-loop -- a handful of rows, in order
      await client.query(
        `INSERT INTO entitlements (plan_id, feature_key, value_json)
         VALUES ($1, $2, $3::jsonb)
         ON CONFLICT (plan_id, feature_key) DO UPDATE SET value_json = EXCLUDED.value_json`,
        [cell.planId, featureKey, JSON.stringify(cell.valueJson)],
      );
    }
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

/**
 * The one account with this display name, or a failure that says which it was.
 *
 * `LIMIT 1` was the old shape and it is the trap: with two matching rows it
 * returns an arbitrary one, and the caller then seeds a subscription against an
 * account that is not the one it will sign in as. Refusing both zero and two is
 * what turns that into a message instead of an afternoon.
 */
async function onlyAccountNamed(client: Client, displayName: string): Promise<string> {
  const found = await client.query<{ id: string }>(`SELECT id FROM users WHERE display_name = $1`, [
    displayName,
  ]);

  if (found.rowCount === 1) return found.rows[0]?.id as string;
  throw new Error(
    found.rowCount === 0
      ? `No account with display name "${displayName}" — did registration fail?`
      : `${found.rowCount} accounts share the display name "${displayName}", so a seeder cannot ` +
          'tell which one it just created. Clean up leftovers from an interrupted run.',
  );
}

/* -------------------------------------------------------------- Postgres */

/**
 * An **active** gift, as a paid checkout leaves it (P76) — for Money ▸ Gifts.
 *
 * A succeeded `gift` charge (with a Stripe-shaped reference, as the webhook
 * would have left) and the gift pointing at it, addressed to an email so no
 * account is involved. The product and business ids are random: the finance
 * console reads the gift's own snapshot of their names, which is the point of
 * the snapshot. Left behind after the run — a gift's log is append-only.
 */
export async function plantGift(options: {
  readonly productName: string;
  readonly businessName: string;
}): Promise<string> {
  const hash = createHash('sha256').update(randomBytes(16)).digest('hex');
  const client = await connect();
  try {
    const { rows: charge } = await client.query<{ id: string }>(
      `INSERT INTO transactions (type, amount, fee_amount, currency, stream, surface, provider,
                                 provider_ref, status)
       VALUES ('gift', 2650, 150, 'GBP', 'gift_fee', 'home_masonry', 'stripe', $1, 'succeeded')
       RETURNING id`,
      [`pi_e2e_${hash.slice(0, 16)}`],
    );
    const { rows } = await client.query<{ id: string }>(
      `INSERT INTO gifts (product_id, business_id, product_name, business_name, recipient_kind,
                          recipient_email_encrypted, recipient_email_index, currency, region,
                          price_amount, gift_fee_amount, commission_amount, status,
                          redeem_code_hash, code_issued_at, expires_at, transaction_id, activated_at)
       VALUES (gen_random_uuid(), gen_random_uuid(), $1, $2, 'email', decode('00', 'hex'), $3,
               'GBP', 'GB', 2500, 150, 250, 'active', $4, now(), now() + interval '30 days', $5,
               now())
       RETURNING id`,
      [options.productName, options.businessName, `e2e-${hash}`, hash, charge[0]?.id],
    );
    return rows[0]?.id ?? '';
  } finally {
    await client.end();
  }
}

/**
 * A cost-share settlement **on hold** because its venue cannot be paid, as the
 * charge job leaves one (P77) — for Money ▸ Cost-Share Settlements. One 100%
 * share, not yet charged. The event and venue ids are random, so the console
 * reads "Untitled event"; the spec opens the settlement by its id. Left behind
 * after the run: a settlement's history is append-only.
 */
export async function plantHeldSettlement(): Promise<string> {
  const client = await connect();
  try {
    const { rows } = await client.query<{ id: string }>(
      `INSERT INTO settlements (event_id, event_type, venue_business_id, region, currency,
                                total_amount, stream, decided_by_rps, charge_policy, confirmed_at,
                                charge_due_at, payout_due_at, status, hold_reason, held_from)
       VALUES (gen_random_uuid(), 'date', gen_random_uuid(), 'GB', 'GBP', 4200, 'commission_rps',
               true, 'on_confirm', now() - interval '1 hour', now() - interval '1 hour',
               now() + interval '2 days', 'on_hold', 'venue_not_payable', 'scheduled')
       RETURNING id`,
    );
    const id = rows[0]?.id ?? '';
    await client.query(
      `INSERT INTO settlement_charges (settlement_id, party, participant_id, payer_user_id,
                                       share_pct, amount, status)
       VALUES ($1, 'participant', gen_random_uuid(), gen_random_uuid(), 100, 4200, 'scheduled')`,
      [id],
    );
    return id;
  } finally {
    await client.end();
  }
}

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

/* ------------------------------------------- P55 · groups, events and schemes */

/**
 * A group in a known state, by SQL.
 *
 * Through the database rather than `POST /groups` because the console's subject
 * is the **reviewer's** side: a spec about the approval queue needs a `pending`
 * group with policy findings on it, and the create route deliberately decides
 * both of those for itself (`group.approval_required`, the scan). Seeding the
 * outcome is what lets the spec assert what the queue shows rather than
 * re-testing P42's scanner.
 */
export async function seedGroup(options: {
  readonly prefix: string;
  readonly status: 'pending' | 'approved';
  readonly visibility?: 'public' | 'private';
  readonly organizerId: string;
  /**
   * Findings shaped as `PolicyFindingSchema` — `kind`, `field`, `excerpt` and
   * `confidence`, and nothing else.
   *
   * Typed loosely here and validated by the console, deliberately: the read
   * parses every group with the contracts schema, so a fixture that invented a
   * finding shape makes the whole page read as unavailable rather than showing
   * a bad row. That is the posture P51 asked for, and this comment exists
   * because the first version of this fixture invented one.
   */
  readonly policyFindings?: readonly Record<string, unknown>[];
}): Promise<{ id: string; name: string; slug: string }> {
  const slug = `${options.prefix}-${Math.random().toString(36).slice(2, 10)}`;
  const client = await connect();
  try {
    const inserted = await client.query<{ id: string }>(
      `INSERT INTO groups
         (slug, name, description, currency, status, visibility, membership_policy,
          primary_organizer_id, created_by, policy_findings_json)
       VALUES ($1, $2, 'Seeded by the P55 browser suite.', 'GBP', $3, $4, 'open', $5, $5, $6::jsonb)
       RETURNING id`,
      [
        slug,
        slug,
        options.status,
        options.visibility ?? 'public',
        options.organizerId,
        JSON.stringify(options.policyFindings ?? []),
      ],
    );
    const id = inserted.rows[0]?.id ?? '';
    if (id.length === 0) throw new Error(`Could not seed group ${slug}`);
    return { id, name: slug, slug };
  } finally {
    await client.end();
  }
}

export async function cleanUpGroups(prefix: string): Promise<void> {
  const client = await connect();
  try {
    await client.query(`DELETE FROM groups WHERE slug LIKE $1`, [`${prefix}%`]);
  } finally {
    await client.end();
  }
}

/** One group's status, read straight from the row the console wrote. */
export async function groupStatus(groupId: string): Promise<string | undefined> {
  const client = await connect();
  try {
    const found = await client.query<{ status: string }>(
      `SELECT status FROM groups WHERE id = $1`,
      [groupId],
    );
    return found.rows[0]?.status;
  } finally {
    await client.end();
  }
}

/**
 * A Meetup Event draft, created **through the API as its organizer**.
 *
 * Not by SQL: the point of the scheme criterion is that the organizer's own
 * form is offered a different list after an administrator edits the catalogue,
 * and an event the create route never saw would be an event the cost-share
 * route might refuse for an unrelated reason.
 *
 * `meetup` rather than `date`, because `EVENT_TYPE_RULES` gates a Date Event on
 * the `date_events` flag as well as a capability — two switches for a spec that
 * is about neither.
 */
export async function seedMeetupDraft(
  account: StaffAccount,
  title: string,
): Promise<{ eventId: string }> {
  const token = await accessTokenFor(account);
  /*
   * `event.create.meetup` on the consumer default plan for the one create, then
   * back as found. `entitlements` ships empty, so on a fresh database (CI,
   * TASK-108g) the create is refused `plan`; locally it passed only because the
   * staging seed had granted the key on `free`. A cell on the shared default
   * plan is every account's, hence the restore.
   */
  const found = await defaultPlanCell('consumer', 'event.create.meetup');
  await setDefaultPlanCell('consumer', 'event.create.meetup', true);
  await redisDel([`entitlement:v1:${account.userId}`]);
  let response: Response;
  try {
    response = await fetch(`${API_BASE}/events`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ type: 'meetup', title, currency: 'GBP' }),
      signal: AbortSignal.timeout(60_000),
    });
  } finally {
    await setDefaultPlanCell('consumer', 'event.create.meetup', found);
    await redisDel([`entitlement:v1:${account.userId}`]);
  }
  if (!response.ok) {
    throw new Error(`Could not create a Meetup Event draft: ${String(response.status)}`);
  }
  const body = (await response.json()) as { id?: string };
  if (body.id === undefined) throw new Error('Event create answered no id.');
  return { eventId: body.id };
}

/**
 * The scheme codes an organizer is offered for their own event.
 *
 * **This is what `/events/new` shows.** The consumer form renders the list this
 * route sends rather than a contracts default (P52), so asserting the route as
 * the organizer is asserting the form — without a second browser context whose
 * only job would be to read a `<select>`.
 */
export async function offeredSchemeCodes(
  account: StaffAccount,
  eventId: string,
): Promise<readonly string[]> {
  const token = await accessTokenFor(account);
  const response = await fetch(`${API_BASE}/events/${eventId}/cost-share/schemes`, {
    headers: { Authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(60_000),
  });
  if (!response.ok) {
    throw new Error(`Could not read the offered schemes: ${String(response.status)}`);
  }
  const body = (await response.json()) as { items?: { code?: string }[] };
  return (body.items ?? []).flatMap((item) => (item.code === undefined ? [] : [item.code]));
}

/** Whether a catalogue row is currently offered, and its id — for save and restore. */
export async function schemeRow(
  eventType: string,
  code: string,
): Promise<{ id: string; enabled: boolean } | undefined> {
  const client = await connect();
  try {
    const found = await client.query<{ id: string; enabled: boolean }>(
      `SELECT id, enabled FROM cost_share_schemes WHERE event_type = $1 AND code = $2`,
      [eventType, code],
    );
    return found.rows[0];
  } finally {
    await client.end();
  }
}

/** Put a scheme row back exactly as the spec found it. */
export async function restoreScheme(schemeId: string, enabled: boolean): Promise<void> {
  const client = await connect();
  try {
    await client.query(`UPDATE cost_share_schemes SET enabled = $2 WHERE id = $1`, [
      schemeId,
      enabled,
    ]);
  } finally {
    await client.end();
  }
}

export async function cleanUpEvents(prefix: string): Promise<void> {
  const client = await connect();
  try {
    await client.query(`DELETE FROM events WHERE title LIKE $1`, [`${prefix}%`]);
  } finally {
    await client.end();
  }
}

/* ------------------------------------------------------ P74 · Dating, VER-1 */

/** The global row of a config key as it stands, so a spec can put it back exactly. */
export async function globalConfigValue(key: string): Promise<{ value: unknown } | undefined> {
  const client = await connect();
  try {
    const { rows } = await client.query<{ value_json: unknown }>(
      `SELECT value_json FROM config WHERE key = $1 AND scope = 'global'`,
      [key],
    );
    return rows[0] === undefined ? undefined : { value: rows[0].value_json };
  } finally {
    await client.end();
  }
}

/**
 * Put a key's global row back as `globalConfigValue` found it — written, or
 * removed when there was none — and bust every scope's cache of it, because a
 * plan-scoped key is also cached per plan (`config:v1:plan:<id>:<key>`).
 */
export async function restoreGlobalConfig(
  key: string,
  before: { value: unknown } | undefined,
): Promise<void> {
  if (before === undefined) await removeConfig(key);
  else await writeConfig(key, before.value);
  await redisDelMatching(`config:v1:*${key}`);
}

/** Write a key at the global scope and bust its cache at every scope. */
export async function writeConfigEverywhere(key: string, value: unknown): Promise<void> {
  await writeConfig(key, value);
  await redisDelMatching(`config:v1:*${key}`);
}

async function redisDelMatching(pattern: string): Promise<void> {
  const redis = new Redis(redisUrl(), { maxRetriesPerRequest: 1, lazyConnect: true });
  try {
    await redis.connect();
    const keys = await redis.keys(pattern);
    if (keys.length > 0) await redis.del(...keys);
  } catch {
    // As `redisDel`: an unreachable cache heals by TTL.
  } finally {
    redis.disconnect();
  }
}

/**
 * Consumers the dating engine will let like each other (P74 · `DATE-4`), the
 * way `apps/web`'s `seedDaters` writes them minus the index rebuild: a swipe
 * through the API reads the facts in SQL (`candidateFactsOf`), not the search
 * index. **Date Mode on**, a **home city with a centroid**, a **birthdate** (the
 * geo step carries age) and a **gender** (read by `match.first_move_rules`).
 */
export async function seedDaters(
  prefix: string,
  daters: readonly { readonly userId: string; readonly gender: string }[],
): Promise<void> {
  const client = await connect();
  try {
    const unique = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
    const country = await client.query<{ id: string }>(
      `INSERT INTO locations (kind, parent_id, name, slug, code)
       VALUES ('country', NULL, 'United Kingdom', $1, NULL) RETURNING id`,
      [`${prefix}-gb-${unique}`],
    );
    const city = await client.query<{ id: string }>(
      `INSERT INTO locations (kind, parent_id, name, slug, code, centroid)
       VALUES ('city', $1, $2, $3, NULL, ST_SetSRID(ST_MakePoint(-0.1276, 51.5072), 4326))
       RETURNING id`,
      [country.rows[0]?.id, `${prefix} London`, `${prefix}-london-${unique}`],
    );
    const cityId = city.rows[0]?.id;

    const fieldId = async (key: string): Promise<string> => {
      const { rows } = await client.query<{ id: string }>(
        `SELECT id FROM profile_fields WHERE key = $1`,
        [key],
      );
      const id = rows[0]?.id;
      if (id === undefined) throw new Error(`No profile field ${key}; run db:seed.`);
      return id;
    };
    const [birthdate, gender] = [await fieldId('birthdate'), await fieldId('gender')];

    // One `pg` client runs one query at a time, so these are sequential anyway.
    for (const dater of daters) {
      // oxlint-disable-next-line no-await-in-loop -- one client, one query at a time.
      await client.query(
        `INSERT INTO profiles (user_id, display_name, dating_enabled, home_location_id)
         SELECT id, display_name, true, $2 FROM users WHERE id = $1
         ON CONFLICT (user_id) DO UPDATE
            SET dating_enabled = true, home_location_id = $2`,
        [dater.userId, cityId],
      );
      for (const [field, value] of [
        [birthdate, '1995-03-01'],
        [gender, dater.gender],
      ] as const) {
        // oxlint-disable-next-line no-await-in-loop -- as above.
        await client.query(
          `INSERT INTO profile_field_values (user_id, field_id, value_json, visibility)
           VALUES ($1, $2, $3::jsonb, 'public')
           ON CONFLICT (user_id, field_id) DO UPDATE SET value_json = EXCLUDED.value_json`,
          [dater.userId, field, JSON.stringify(value)],
        );
      }
    }
  } finally {
    await client.end();
  }
  await redisDel(daters.map((dater) => `entitlement:v1:${dater.userId}`));
}

/** The match between two accounts, once the listener has made it. */
export async function matchBetween(
  a: string,
  b: string,
): Promise<{ createdAt: Date; expiresAt: Date } | undefined> {
  const client = await connect();
  try {
    const { rows } = await client.query<{ created_at: Date; expires_at: Date }>(
      `SELECT created_at, expires_at FROM matches
        WHERE (user_a = $1 AND user_b = $2) OR (user_a = $2 AND user_b = $1)`,
      [a, b],
    );
    const row = rows[0];
    return row === undefined ? undefined : { createdAt: row.created_at, expiresAt: row.expires_at };
  } finally {
    await client.end();
  }
}

/** A city for the Travel Mode catalogue spec, named so a search finds it alone. */
export async function seedCity(prefix: string): Promise<{ id: string; name: string }> {
  const client = await connect();
  try {
    const unique = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
    const name = `${prefix} Lisbon ${unique}`;
    // A city is never a root (`locations_root_check`), so it gets its own country.
    const country = await client.query<{ id: string }>(
      `INSERT INTO locations (kind, parent_id, name, slug, code)
       VALUES ('country', NULL, 'Portugal', $1, NULL) RETURNING id`,
      [`${prefix}-pt-${unique}`],
    );
    const { rows } = await client.query<{ id: string }>(
      `INSERT INTO locations (kind, parent_id, name, slug, code, centroid)
       VALUES ('city', $1, $2, $3, NULL, ST_SetSRID(ST_MakePoint(-9.1393, 38.7223), 4326))
       RETURNING id`,
      [country.rows[0]?.id, name, `${prefix}-lisbon-${unique}`],
    );
    return { id: rows[0]?.id as string, name };
  } finally {
    await client.end();
  }
}

/**
 * One verification attempt waiting for a person (P74 · `VER-1`), inserted the
 * way the P70 integration suite inserts one. A photo attempt names a selfie
 * media id that has no row, so the compare view shows its "could not be
 * signed" sentence rather than an image — the spec is about the queue and the
 * decision, and a real upload would need the media pipeline.
 */
export async function seedVerificationAttempt(options: {
  readonly userId: string;
  readonly kind: 'photo' | 'id';
  readonly underage?: boolean;
  readonly compareScore?: number;
}): Promise<string> {
  const client = await connect();
  try {
    const photo = options.kind === 'photo';
    const { rows } = await client.query<{ id: string }>(
      `INSERT INTO person_verifications
         (user_id, kind, status, provider, selfie_media_id, provider_session_id,
          compare_score, underage_suspected, signals, document_type)
       VALUES ($1, $2, 'review', $3, $4, $5, $6, $7, $8, $9)
       RETURNING id`,
      [
        options.userId,
        options.kind,
        photo ? 'none' : 'veriff',
        photo ? randomUUID() : null,
        photo ? null : `p74-${randomUUID()}`,
        photo ? (options.compareScore ?? null) : null,
        options.underage ?? false,
        options.underage === true ? ['age_estimate'] : [],
        photo ? null : 'PASSPORT',
      ],
    );
    return rows[0]?.id as string;
  } finally {
    await client.end();
  }
}

export async function verificationStatus(attemptId: string): Promise<string | undefined> {
  const client = await connect();
  try {
    const { rows } = await client.query<{ status: string }>(
      `SELECT status FROM person_verifications WHERE id = $1`,
      [attemptId],
    );
    return rows[0]?.status;
  } finally {
    await client.end();
  }
}

/**
 * What a P74 run leaves in modules that do not cascade from `users`: swipes,
 * matches, verification attempts, badges and the run's locations. Run before
 * `cleanUpAccounts`, which it needs the display names for.
 */
export async function cleanUpDating(prefix: string): Promise<void> {
  const client = await connect();
  try {
    const people = `(SELECT id FROM users WHERE display_name LIKE $1)`;
    const like = [`${prefix}%`];
    await client.query(
      `DELETE FROM matches WHERE user_a IN ${people} OR user_b IN ${people}`,
      like,
    );
    await client.query(
      `DELETE FROM dating_swipes WHERE actor_id IN ${people} OR target_id IN ${people}`,
      like,
    );
    await client.query(`DELETE FROM person_verifications WHERE user_id IN ${people}`, like);
    await client.query(`DELETE FROM user_badges WHERE user_id IN ${people}`, like);
    await client.query(
      `DELETE FROM travel_cities
        WHERE location_id IN (SELECT id FROM locations WHERE slug LIKE $1)`,
      like,
    );
    await client.query(
      `UPDATE profiles SET home_location_id = NULL
        WHERE home_location_id IN (SELECT id FROM locations WHERE slug LIKE $1)`,
      like,
    );
    await client.query(`DELETE FROM locations WHERE slug LIKE $1 AND kind = 'city'`, like);
    await client.query(`DELETE FROM locations WHERE slug LIKE $1`, like);
  } finally {
    await client.end();
  }
}

/**
 * Every version of one prompt key, gone (P84d).
 *
 * `/admin/ai/prompts` has no delete and is not meant to — a version is
 * immutable and "stop using this" is a deactivation — so a spec that writes one
 * cleans up here. A prompt left behind on a local database is not inert: the
 * next run's "nobody has written this prompt yet" assertion would fail, and a
 * feature whose key it matches would start reaching a provider.
 */
export async function cleanUpPrompts(key: string): Promise<void> {
  const client = await connect();
  try {
    await client.query(`DELETE FROM ai_prompts WHERE key = $1`, [key]);
  } finally {
    await client.end();
  }
}

/** Whether a prompt key has an active version, read from the row. */
export async function activePromptVersion(key: string): Promise<number | undefined> {
  const client = await connect();
  try {
    const rows = await client.query<{ version: number }>(
      `SELECT version FROM ai_prompts WHERE key = $1 AND active = true`,
      [key],
    );
    return rows.rows[0]?.version;
  } finally {
    await client.end();
  }
}

/* ----------------------------------------- automated detection (P85e) */

/*
 * A finding, planted the way the nightly scan writes one.
 *
 * The console reads and measures and cannot act, so there is no route that
 * produces a detection on demand — the detectors only run behind three switches
 * that ship closed, and turning them on would mean sending text to a vendor
 * this suite has no credential for. Planting the row is what receiving the scan
 * achieves, exactly as `plantInvitationLink` stands in for the mailbox.
 */
export async function plantDetection(input: {
  readonly detector: string;
  readonly entityType: string;
  readonly entityId: string;
  readonly score: number;
  readonly threshold: number;
  readonly detail: string;
  readonly caseId?: string | null;
  readonly foundOn?: string;
}): Promise<string> {
  const client = await connect();
  try {
    const { rows } = await client.query<{ id: string }>(
      `INSERT INTO trust_detections
         (detector, entity_type, entity_id, found_on, score, threshold, detail, case_id)
       VALUES ($1, $2, $3, $4::date, $5, $6, $7, $8)
       ON CONFLICT (detector, entity_type, entity_id, found_on) DO UPDATE
         SET score = EXCLUDED.score, threshold = EXCLUDED.threshold, detail = EXCLUDED.detail
       RETURNING id`,
      [
        input.detector,
        input.entityType,
        input.entityId,
        input.foundOn ?? new Date().toISOString().slice(0, 10),
        input.score,
        input.threshold,
        input.detail,
        input.caseId ?? null,
      ],
    );
    const id = rows[0]?.id;
    if (id === undefined) throw new Error('The detection was not planted.');
    return id;
  } finally {
    await client.end();
  }
}

/** What a person said about a finding, read from the table rather than the screen. */
export async function detectionVerdict(
  detectionId: string,
): Promise<{ verdict: string; source: string; note: string | null } | undefined> {
  const client = await connect();
  try {
    const { rows } = await client.query<{ verdict: string; source: string; note: string | null }>(
      `SELECT verdict, source, note FROM detection_feedback WHERE detection_id = $1`,
      [detectionId],
    );
    return rows[0];
  } finally {
    await client.end();
  }
}

export async function cleanUpDetections(entityId: string): Promise<void> {
  const client = await connect();
  try {
    // `detection_feedback` cascades from the detection.
    await client.query(`DELETE FROM trust_detections WHERE entity_id = $1`, [entityId]);
  } finally {
    await client.end();
  }
}

/** The version of a detector's parameters that is scoring, if any. */
export async function activeDetectionModel(
  key: string,
): Promise<{ version: number; params: unknown } | undefined> {
  const client = await connect();
  try {
    const { rows } = await client.query<{ version: number; params_json: unknown }>(
      `SELECT version, params_json FROM detection_models WHERE key = $1 AND active`,
      [key],
    );
    const row = rows[0];
    return row === undefined ? undefined : { version: row.version, params: row.params_json };
  } finally {
    await client.end();
  }
}

export async function detectionModelVersions(key: string): Promise<number> {
  const client = await connect();
  try {
    const { rows } = await client.query<{ count: string }>(
      `SELECT count(*)::text AS count FROM detection_models WHERE key = $1`,
      [key],
    );
    return Number(rows[0]?.count ?? '0');
  } finally {
    await client.end();
  }
}

export async function cleanUpDetectionModels(key: string): Promise<void> {
  const client = await connect();
  try {
    await client.query(`DELETE FROM detection_models WHERE key = $1`, [key]);
  } finally {
    await client.end();
  }
}

/* ----------------------------------------------- recognitions (P85e) */

/**
 * A badge held by an account, with `granted_by` saying who decided.
 *
 * `null` is a rule engine's grant and a uuid is an operator's, and the
 * difference is the whole of "an administrator outranks the engine" — so the
 * fixture takes it rather than assuming.
 */
export async function plantBadge(input: {
  readonly userId: string;
  readonly badgeKey: string;
  readonly reason: string;
  readonly grantedBy?: string | null;
  readonly revoked?: boolean;
}): Promise<void> {
  const client = await connect();
  try {
    // `user_badges` cascades from `profiles`, which is created lazily on an
    // account's first write — so a seeded account may not have one yet.
    await client.query(
      `INSERT INTO profiles (user_id) VALUES ($1) ON CONFLICT (user_id) DO NOTHING`,
      [input.userId],
    );
    await client.query(
      `INSERT INTO user_badges (user_id, badge_key, status, reason, granted_by, granted_at, revoked_at, revoked_by)
       VALUES ($1, $2, $3, $4, $5, now(), $6, $7)
       ON CONFLICT (user_id, badge_key) DO UPDATE
         SET status = EXCLUDED.status, reason = EXCLUDED.reason, granted_by = EXCLUDED.granted_by,
             revoked_at = EXCLUDED.revoked_at, revoked_by = EXCLUDED.revoked_by`,
      [
        input.userId,
        input.badgeKey,
        input.revoked === true ? 'revoked' : 'active',
        input.reason,
        input.grantedBy ?? null,
        input.revoked === true ? new Date() : null,
        input.revoked === true ? (input.grantedBy ?? null) : null,
      ],
    );
  } finally {
    await client.end();
  }
}

export async function cleanUpBadges(userId: string): Promise<void> {
  const client = await connect();
  try {
    await client.query(`DELETE FROM user_badges WHERE user_id = $1`, [userId]);
  } finally {
    await client.end();
  }
}

/*
 * ---------------------------------------------------------------------------
 * P88f · official events and Content ▸ Talk
 * ---------------------------------------------------------------------------
 */

/** An official event the console wrote, read straight from the row. */
export async function officialEventRow(eventId: string): Promise<{
  readonly type: string;
  readonly status: string;
  readonly title: string | null;
  readonly isPaid: boolean;
  readonly groupId: string | null;
  readonly venueBusinessId: string | null;
  readonly cancelReason: string | null;
} | null> {
  const client = await connect();
  try {
    const { rows } = await client.query<{
      type: string;
      status: string;
      title: string | null;
      is_paid: boolean;
      group_id: string | null;
      venue_business_id: string | null;
      cancel_reason: string | null;
    }>(
      `SELECT type, status, title, is_paid, group_id, venue_business_id, cancel_reason
         FROM events WHERE id = $1`,
      [eventId],
    );
    const row = rows[0];
    return row === undefined
      ? null
      : {
          type: row.type,
          status: row.status,
          title: row.title,
          isPaid: row.is_paid,
          groupId: row.group_id,
          venueBusinessId: row.venue_business_id,
          cancelReason: row.cancel_reason,
        };
  } finally {
    await client.end();
  }
}

/**
 * The official events a run created, by title prefix. `admin_audit` keeps its
 * rows — it is append-only by trigger, and a fixture able to delete them is the
 * one thing it must not have.
 */
export async function cleanUpOfficialEvents(titlePrefix: string): Promise<void> {
  const client = await connect();
  try {
    await client.query(`DELETE FROM events WHERE type = 'community' AND title LIKE $1`, [
      `${titlePrefix}%`,
    ]);
  } finally {
    await client.end();
  }
}

/**
 * A published Talk thread with two published replies (P88f).
 *
 * Straight to the tables, because this spec's subject is **moderating** a
 * thread; getting one there through the consumer composer is P88e's spec. It
 * is filed under a supported city and an active category, whichever the local
 * database has first, so the taxonomy read names both.
 *
 * `db:seed` supports no city, and a fresh database may hold no active category
 * either: the unsharded CI run passed only because an earlier spec had left
 * both behind (TASK-108h). Whichever is missing is created under `prefix`, and
 * `cleanUpForumThreads` removes it.
 */
export async function seedForumThread(prefix: string): Promise<{
  readonly threadId: string;
  readonly replyIds: readonly [string, string];
  readonly title: string;
  readonly cityId: string;
}> {
  const client = await connect();
  try {
    const place = await client.query<{ city: string; category: string }>(
      `SELECT (SELECT id FROM locations WHERE kind = 'city' AND supported ORDER BY name LIMIT 1) AS city,
              (SELECT id FROM categories WHERE status = 'active' ORDER BY slug LIMIT 1) AS category`,
    );
    let { city, category } = place.rows[0] ?? {};
    const unique = randomBytes(3).toString('hex');
    if (city === undefined || city === null) {
      const country = await client.query<{ id: string }>(
        `INSERT INTO locations (kind, parent_id, name, slug, code)
         VALUES ('country', NULL, 'Japan', $1, NULL) RETURNING id`,
        [`${prefix}-jp-${unique}`],
      );
      const created = await client.query<{ id: string }>(
        `INSERT INTO locations (kind, parent_id, name, slug, code, supported)
         VALUES ('city', $1, $2, $3, NULL, true) RETURNING id`,
        [country.rows[0]?.id, `${prefix} Tokyo`, `${prefix}-tokyo-${unique}`],
      );
      city = created.rows[0]?.id;
    }
    if (category === undefined || category === null) {
      const created = await client.query<{ id: string }>(
        `INSERT INTO categories (kind, parent_id, name, slug, status)
         VALUES ('business', NULL, $1, $1, 'active') RETURNING id`,
        [`${prefix}-talk-${unique}`],
      );
      category = created.rows[0]?.id;
    }
    if (city === undefined || category === undefined) {
      throw new Error('seedForumThread could not find or create a supported city and a category.');
    }
    const title = `${prefix} thread ${randomBytes(3).toString('hex')}`;
    const thread = await client.query<{ id: string }>(
      `INSERT INTO forum_threads (location_id, category_id, author_id, title, body, reply_count)
       VALUES ($1, $2, NULL, $3, 'Where is the best late-night ramen?', 2)
       RETURNING id`,
      [city, category, title],
    );
    const threadId = thread.rows[0]!.id;
    const replies = await client.query<{ id: string }>(
      `INSERT INTO forum_replies (thread_id, author_id, body, created_at)
       VALUES ($1, NULL, $2, now() - interval '2 minutes'), ($1, NULL, $3, now() - interval '1 minute')
       RETURNING id`,
      [threadId, `${prefix} first reply`, `${prefix} second reply`],
    );
    const [first, second] = replies.rows.map((row) => row.id);
    return { threadId, replyIds: [first!, second!], title, cityId: city };
  } finally {
    await client.end();
  }
}

export async function forumPostRow(
  table: 'forum_threads' | 'forum_replies',
  id: string,
): Promise<{
  readonly status: string;
  readonly removalReason: string | null;
  readonly locked: boolean;
} | null> {
  const client = await connect();
  try {
    const { rows } = await client.query<{
      status: string;
      removal_reason: string | null;
      locked: boolean;
    }>(
      table === 'forum_threads'
        ? `SELECT status, removal_reason, locked_at IS NOT NULL AS locked FROM forum_threads WHERE id = $1`
        : `SELECT status, removal_reason, false AS locked FROM forum_replies WHERE id = $1`,
      [id],
    );
    const row = rows[0];
    return row === undefined
      ? null
      : { status: row.status, removalReason: row.removal_reason, locked: row.locked };
  } finally {
    await client.end();
  }
}

export async function cleanUpForumThreads(prefix: string): Promise<void> {
  const client = await connect();
  try {
    // Replies go with their thread (`ON DELETE CASCADE`); a removed thread has
    // lost its title, so the prefix is matched on the replies' bodies as well.
    await client.query(
      `DELETE FROM forum_threads
        WHERE title LIKE $1
           OR id IN (SELECT thread_id FROM forum_replies WHERE body LIKE $1 OR removal_reason LIKE $1)
           OR removal_reason LIKE $1`,
      [`${prefix}%`],
    );
    // What `seedForumThread` had to create on a fresh database (TASK-108h).
    await client.query(`DELETE FROM categories WHERE slug LIKE $1`, [`${prefix}-talk-%`]);
    await client.query(`DELETE FROM locations WHERE slug LIKE $1 AND kind = 'city'`, [
      `${prefix}-%`,
    ]);
    await client.query(`DELETE FROM locations WHERE slug LIKE $1`, [`${prefix}-jp-%`]);
  } finally {
    await client.end();
  }
}

/* -------------------------------------------------------------- analytics */

export interface PlantedFacts {
  readonly subjectId: string;
  /** The `analytics_rollup_runs` rows written here, so only those are removed. */
  readonly runs: readonly string[];
}

/**
 * A business's page views on the days given, as the rollups would have written
 * them, plus the `events` source's run row for each day (P89 · TASK-089c) —
 * without which the read model rightly calls the day "not measured". The
 * subject id is a fresh uuid no listing has, so the owner's public read cannot
 * name it and the console says so. A run row a real nightly pass already wrote
 * is left alone and not removed.
 */
export async function plantPageViews(
  subjectId: string,
  days: readonly { readonly day: string; readonly views: number }[],
): Promise<PlantedFacts> {
  const client = await connect();
  const runs: string[] = [];
  try {
    for (const { day, views } of days) {
      const bucket = `${day}T00:00:00Z`;
      // oxlint-disable-next-line no-await-in-loop -- a few days, in order.
      await client.query(
        `INSERT INTO analytics_facts
           (grain, bucket_start, source, metric, subject_type, subject_id, dim_key, dim_value, currency, value)
         VALUES ('day', $1, 'events', 'business.page_view', 'business', $2, NULL, NULL, NULL, $3)`,
        [bucket, subjectId, views],
      );
      // oxlint-disable-next-line no-await-in-loop -- as above.
      const inserted = await client.query(
        `INSERT INTO analytics_rollup_runs (grain, bucket_start, source, succeeded_at, facts)
         VALUES ('day', $1, 'events', now(), 1)
         ON CONFLICT (grain, bucket_start, source) DO NOTHING
         RETURNING source`,
        [bucket],
      );
      if (inserted.rowCount === 1) runs.push(bucket);
    }
  } finally {
    await client.end();
  }
  return { subjectId, runs };
}

export async function removePlantedFacts(planted: PlantedFacts | undefined): Promise<void> {
  if (planted === undefined) return;
  const client = await connect();
  try {
    await client.query(`DELETE FROM analytics_facts WHERE subject_id = $1`, [planted.subjectId]);
    for (const bucket of planted.runs) {
      // oxlint-disable-next-line no-await-in-loop -- a few rows.
      await client.query(
        `DELETE FROM analytics_rollup_runs
          WHERE grain = 'day' AND bucket_start = $1 AND source = 'events'`,
        [bucket],
      );
    }
  } finally {
    await client.end();
  }
}

/**
 * Give an account a home, as onboarding would (P90e · TASK-090e).
 *
 * Registration creates no `profiles` row, so an account that never onboarded
 * has no home and is in no place — a campaign's audience is its consenting
 * accounts **by home location** (ADR-117 §2), and P90d's live walk found the
 * empty count this leaves. Consent itself is given through the API, as the
 * account would give it.
 */
export async function giveHome(userId: string, locationId: string): Promise<void> {
  const client = await connect();
  try {
    await client.query(
      `INSERT INTO profiles (user_id, display_name, home_location_id)
       VALUES ($1, 'P90e resident', $2)
       ON CONFLICT (user_id) DO UPDATE SET home_location_id = EXCLUDED.home_location_id`,
      [userId, locationId],
    );
  } finally {
    await client.end();
  }
}

/** A flag's stored state, so a spec can put back exactly what it found. */
export async function flagState(key: string): Promise<string | undefined> {
  const client = await connect();
  try {
    const { rows } = await client.query<{ state: string }>(
      `SELECT state FROM feature_flags WHERE key = $1`,
      [key],
    );
    return rows[0]?.state;
  } finally {
    await client.end();
  }
}

/** Put a flag back to a state {@link flagState} read. */
export async function restoreFlagState(key: string, state: string): Promise<void> {
  const client = await connect();
  try {
    await client.query(`UPDATE feature_flags SET state = $2 WHERE key = $1`, [key, state]);
  } finally {
    await client.end();
  }
  await redisDel([`flags:v1:${key}`]);
}

/**
 * Remove the campaigns a spec sent to its own seeded city (their pages
 * cascade). The `admin_audit` rows stay: they are append-only.
 */
export async function cleanUpCampaigns(placeLocationId: string): Promise<void> {
  const client = await connect();
  try {
    await client.query(`DELETE FROM marketing_campaigns WHERE place_location_id = $1`, [
      placeLocationId,
    ]);
  } finally {
    await client.end();
  }
}

/* ------------------------------------------- P91d · a public API caller */

/**
 * A business that may hold public-API credentials, and its owner (P91d ·
 * TASK-091d).
 *
 * `api.access` is asked **service-side of the owner's business plan** at every
 * credential write and on every call (ADR-118 §3), so four things must be true
 * and none of them is on a fresh database: the owner's account is in the
 * `business` audience (PRD §12 q543 — registration never promotes anybody),
 * the listing is published and owned, the owner holds `business.owner` there
 * (for `permission.developer.manage`), and some business plan the owner holds
 * sells `api.access`. The plan is this spec's own, so the shared default plan
 * is never touched.
 */
export async function seedApiCaller(prefix: string): Promise<{
  readonly owner: StaffAccount;
  readonly businessId: string;
}> {
  const owner = await seedConsumer(prefix);
  const client = await connect();
  let businessId: string;
  try {
    await client.query(`UPDATE users SET user_type = 'business' WHERE id = $1`, [owner.userId]);

    const business = await client.query<{ id: string }>(
      `INSERT INTO businesses (name, slug, status, address_json, geom, timezone, owner_user_id,
                               claimed_at, website, phone_e164)
       VALUES ($1, $2, 'published',
               '{"line1":"1 High Street","locality":"London","country":"GB"}'::jsonb,
               ST_SetSRID(ST_MakePoint(-0.0785, 51.5265), 4326),
               'Europe/London', $3, now(), 'https://example.com/koya', '+442079460000')
       RETURNING id`,
      [`${prefix} Koya Place`, `${prefix}-koya-place`, owner.userId],
    );
    businessId = business.rows[0]?.id ?? '';
    if (businessId.length === 0) throw new Error('Could not seed the API business.');

    await client.query(
      `INSERT INTO user_roles (user_id, role_id, scope_id)
       SELECT $1, id, $2 FROM roles WHERE key = 'business.owner'`,
      [owner.userId, businessId],
    );

    const plan = await client.query<{ id: string }>(
      `INSERT INTO plans (slug, audience, name, interval, price_json, status)
       VALUES ($1, 'business', $1, 'monthly', '{"amount":999,"currency":"GBP"}'::jsonb, 'active')
       RETURNING id`,
      [`${prefix}_api_biz`],
    );
    const planId = plan.rows[0]?.id ?? '';
    // A `quota` cell is `{ "limit": n, "period": … }` — without the period the
    // API ignores the row and answers `plan` (TASK-108g); `api.access` is asked
    // with `consume: false`.
    await client.query(
      `INSERT INTO entitlements (plan_id, feature_key, value_json)
       VALUES ($1, 'api.access', '{"limit": 5, "period": "monthly"}'::jsonb)`,
      [planId],
    );
    await client.query(
      `INSERT INTO user_subscriptions (user_id, plan_id, status, store)
       VALUES ($1, $2, 'active', 'admin')`,
      [owner.userId, planId],
    );
  } finally {
    await client.end();
  }

  await redisDel([`entitlement:v1:${owner.userId}`, `rbac:v1:${owner.userId}`]);
  return { owner, businessId };
}

/**
 * An application on `apiPlanId` and one key for it, made the way a business
 * makes them — on its developer portal's API, as its owner — so the key is a
 * real one and its secret is the create's answer, as it is for anybody.
 */
export async function mintApiKey(options: {
  readonly owner: StaffAccount;
  readonly businessId: string;
  readonly apiPlanId: string;
  readonly scopes: readonly string[];
}): Promise<{ readonly applicationId: string; readonly secret: string }> {
  const token = await accessTokenFor(options.owner);
  const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
  const base = `${API_BASE}/businesses/${options.businessId}/developer`;

  const application = await fetch(`${base}/applications`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      name: 'Menu sync',
      description: null,
      apiPlanId: options.apiPlanId,
      apiVersion: '1',
    }),
    signal: AbortSignal.timeout(30_000),
  });
  if (application.status !== 201) {
    throw new Error(
      `Could not make an application: ${application.status} ${await application.text()}`,
    );
  }
  const { id: applicationId } = (await application.json()) as { id: string };

  const key = await fetch(`${base}/applications/${applicationId}/keys`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ name: 'server', scopes: options.scopes, allowedCidrs: [] }),
    signal: AbortSignal.timeout(30_000),
  });
  if (key.status !== 201)
    throw new Error(`Could not make a key: ${key.status} ${await key.text()}`);
  const { secret } = (await key.json()) as { secret: string };
  return { applicationId, secret };
}

/** One public-API read with a key, answered as the gateway answers it. */
export async function publicApiRead(
  path: string,
  secret: string,
): Promise<{ readonly status: number; readonly body: Record<string, unknown> }> {
  const response = await fetch(`${API_BASE}/public${path}`, {
    headers: { 'x-jeiger-api-key': secret },
    signal: AbortSignal.timeout(15_000),
  });
  return { status: response.status, body: (await response.json()) as Record<string, unknown> };
}

/** The id of a tier the console created, by its slug. */
export async function apiPlanIdOf(slug: string): Promise<string | undefined> {
  const client = await connect();
  try {
    const { rows } = await client.query<{ id: string }>(
      `SELECT id FROM api_plans WHERE slug = $1`,
      [slug],
    );
    return rows[0]?.id;
  } finally {
    await client.end();
  }
}

/**
 * Everything {@link seedApiCaller}, {@link mintApiKey} and the console made, in
 * the order the foreign keys allow: applications (their keys, usage and
 * findings cascade), the tiers, the listing, the business plan. `admin_audit`
 * stays — it is append-only.
 */
export async function cleanUpApiCallers(prefix: string, tierSlugPrefix: string): Promise<void> {
  const client = await connect();
  try {
    await client.query(
      `DELETE FROM api_applications
        WHERE business_id IN (SELECT id FROM businesses WHERE slug LIKE $1)
           OR api_plan_id IN (SELECT id FROM api_plans WHERE slug LIKE $2)`,
      [`${prefix}%`, `${tierSlugPrefix}%`],
    );
    await client.query(`DELETE FROM api_plans WHERE slug LIKE $1`, [`${tierSlugPrefix}%`]);
    await client.query(`DELETE FROM businesses WHERE slug LIKE $1`, [`${prefix}%`]);
  } finally {
    await client.end();
  }
  await cleanUpPlans(prefix);
}

/** A provider row as it stands, so a spec that edits one can put it back. */
export async function integrationProviderRow(
  key: string,
): Promise<{ enabled: boolean; priority: number | null; rate: number | null } | undefined> {
  const client = await connect();
  try {
    const { rows } = await client.query<{
      enabled: boolean;
      priority: number | null;
      rate_limit_per_minute: number | null;
    }>(
      `SELECT enabled, priority, rate_limit_per_minute FROM integration_providers
        WHERE provider_key = $1`,
      [key],
    );
    const row = rows[0];
    return row === undefined
      ? undefined
      : { enabled: row.enabled, priority: row.priority, rate: row.rate_limit_per_minute };
  } finally {
    await client.end();
  }
}

/** Put a provider row back as {@link integrationProviderRow} found it — or remove the one a spec made. */
export async function restoreIntegrationProvider(
  key: string,
  before: { enabled: boolean; priority: number | null; rate: number | null } | undefined,
): Promise<void> {
  const client = await connect();
  try {
    if (before === undefined) {
      await client.query(`DELETE FROM integration_providers WHERE provider_key = $1`, [key]);
    } else {
      await client.query(
        `UPDATE integration_providers
            SET enabled = $2, priority = $3, rate_limit_per_minute = $4
          WHERE provider_key = $1`,
        [key, before.enabled, before.priority, before.rate],
      );
    }
  } finally {
    await client.end();
  }
}

/* ------------------------------------------------- P92e · monetization */

/** The columns a plan save must not reset (ADR-125), as stored. */
export async function planRowBySlug(slug: string): Promise<
  | {
      readonly id: string;
      readonly name: string;
      readonly interval: string;
      readonly quantityRule: unknown;
      readonly firstTimeFree: boolean;
    }
  | undefined
> {
  const client = await connect();
  try {
    const { rows } = await client.query<{
      id: string;
      name: string;
      interval: string;
      quantity_rule_json: unknown;
      first_time_free: boolean;
    }>(
      `SELECT id, name, interval, quantity_rule_json, first_time_free FROM plans WHERE slug = $1`,
      [slug],
    );
    const row = rows[0];
    return row === undefined
      ? undefined
      : {
          id: row.id,
          name: row.name,
          interval: row.interval,
          quantityRule: row.quantity_rule_json,
          firstTimeFree: row.first_time_free,
        };
  } finally {
    await client.end();
  }
}

/** How many book rows a plan still has — `0` once a spec withdrew what it scheduled. */
export async function planPriceRowCount(planId: string): Promise<number> {
  const client = await connect();
  try {
    const { rows } = await client.query<{ count: string }>(
      `SELECT count(*)::text AS count FROM plan_prices WHERE plan_id = $1`,
      [planId],
    );
    return Number(rows[0]?.count ?? 0);
  } finally {
    await client.end();
  }
}

/** A fee row a spec wrote, found by its note. */
export async function feeRowByNote(
  note: string,
): Promise<{ readonly id: string; readonly active: boolean } | undefined> {
  const client = await connect();
  try {
    const { rows } = await client.query<{ id: string; active: boolean }>(
      `SELECT id, active FROM fee_schedule WHERE note = $1`,
      [note],
    );
    return rows[0];
  } finally {
    await client.end();
  }
}

/**
 * What the Monetization spec made: fee rows by note, the price tests and the
 * plans by slug prefix. A spec only ever schedules *future* book rows and
 * withdraws them, because `plan_prices_frozen` refuses to delete a price that
 * has taken effect — and `plan_prices.plan_id` is `ON DELETE RESTRICT`, so one
 * live row would keep the plan for ever.
 */
export async function cleanUpMonetization(prefix: string): Promise<void> {
  const client = await connect();
  try {
    await client.query(`DELETE FROM fee_schedule WHERE note LIKE $1`, [`${prefix}%`]);
    await client.query(
      `DELETE FROM plan_prices
        WHERE effective_from > now()
          AND plan_id IN (SELECT id FROM plans WHERE slug LIKE $1)`,
      [`${prefix}%`],
    );
    await client.query(
      `DELETE FROM price_tests WHERE plan_id IN (SELECT id FROM plans WHERE slug LIKE $1)`,
      [`${prefix}%`],
    );
  } finally {
    await client.end();
  }
  await cleanUpPlans(prefix);
}

/* ------------------------------------------------ TASK-092i value drivers */

/**
 * A support request as the member's filing would leave it. Planted rather than
 * filed through the API so a spec can put a *priority* request behind a
 * standard one in time — the queue order is the thing under test, and the tier
 * is decided by a plan grant no fixture account holds.
 */
export async function seedSupportRequest(options: {
  readonly userId: string;
  readonly subject: string;
  readonly tier: 'priority' | 'standard';
  readonly createdMinutesAgo: number;
  readonly dueMinutesFromNow: number | null;
}): Promise<string> {
  const client = await connect();
  try {
    const { rows } = await client.query<{ id: string }>(
      `INSERT INTO support_requests (user_id, subject, body, tier, due_at, created_at, updated_at)
       VALUES ($1, $2, 'The app will not let me change my photo.', $3,
               CASE WHEN $4::int IS NULL THEN NULL ELSE now() + make_interval(mins => $4::int) END,
               now() - make_interval(mins => $5::int), now() - make_interval(mins => $5::int))
       RETURNING id`,
      [
        options.userId,
        options.subject,
        options.tier,
        options.dueMinutesFromNow,
        options.createdMinutesAgo,
      ],
    );
    return rows[0]!.id;
  } finally {
    await client.end();
  }
}

export async function supportRequestRow(
  id: string,
): Promise<{ readonly status: string; readonly closedAt: Date | null } | undefined> {
  const client = await connect();
  try {
    const { rows } = await client.query<{ status: string; closed_at: Date | null }>(
      `SELECT status, closed_at FROM support_requests WHERE id = $1`,
      [id],
    );
    const row = rows[0];
    return row === undefined ? undefined : { status: row.status, closedAt: row.closed_at };
  } finally {
    await client.end();
  }
}

export async function cleanUpSupportRequests(subjectPrefix: string): Promise<void> {
  const client = await connect();
  try {
    await client.query(`DELETE FROM support_requests WHERE subject LIKE $1`, [`${subjectPrefix}%`]);
  } finally {
    await client.end();
  }
}

/** A pack's stored boost terms, `null` for none, `undefined` when there is no such pack. */
export async function consumableSkuBoost(
  code: string,
): Promise<{ readonly minutes: number; readonly multiplier: number } | null | undefined> {
  const client = await connect();
  try {
    const { rows } = await client.query<{
      boost_json: { minutes: number; multiplier: number } | null;
    }>(`SELECT boost_json FROM consumable_skus WHERE code = $1`, [code]);
    return rows[0] === undefined ? undefined : rows[0].boost_json;
  } finally {
    await client.end();
  }
}

/** Packs a spec created — never sold, so deleting them removes nobody's credit. */
export async function cleanUpConsumableSkus(codePrefix: string): Promise<void> {
  const client = await connect();
  try {
    await client.query(`DELETE FROM consumable_skus WHERE code LIKE $1`, [`${codePrefix}%`]);
  } finally {
    await client.end();
  }
}

/* ------------------------------------------------ P95 · the Phase 4 consoles */

/**
 * An auction campaign waiting in the review queue, owned by a business id
 * nothing else uses.
 *
 * By SQL, because reaching `in_review` through the API needs a paying
 * advertiser, an open placement and a funded budget — three systems away from
 * a review decision. The row obeys every CHECK (`ad_campaigns_shape_check`
 * above all), and the business id is fresh per run so the spec can filter the
 * queue to it. It is never deleted: its transitions are append-only by trigger
 * and reference it, which is the point of them.
 */
export async function plantReviewCampaign(options: {
  readonly businessId: string;
  readonly name: string;
}): Promise<{ id: string }> {
  const client = await connect();
  try {
    const inserted = await client.query<{ id: string }>(
      `INSERT INTO ad_campaigns
         (business_id, kind, status, name, objective, subject_type, subject_id, placements,
          targeting, bid_model, bid_minor, daily_budget_minor, currency, timezone, headline, cta)
       VALUES ($1, 'auction', 'in_review', $2, 'traffic', 'business', $1, ARRAY['search'],
               '{}'::jsonb, 'cpc', 50, 1000, 'GBP', 'Europe/London', $2, 'learn_more')
       RETURNING id`,
      [options.businessId, options.name],
    );
    const id = inserted.rows[0]?.id;
    if (id === undefined) throw new Error('Could not plant a campaign');
    return { id };
  } finally {
    await client.end();
  }
}

/** A campaign's status and quality, as the table holds them. */
export async function campaignRow(
  campaignId: string,
): Promise<{ status: string; quality: string } | undefined> {
  const client = await connect();
  try {
    const found = await client.query<{ status: string; quality: string }>(
      `SELECT status, quality::text AS quality FROM ad_campaigns WHERE id = $1`,
      [campaignId],
    );
    return found.rows[0];
  } finally {
    await client.end();
  }
}

/** Remove the featured slots and questionnaires a run wrote. */
export async function cleanUpDiscoveryAndServices(options: {
  readonly slotNotePrefix: string;
  readonly categorySlugPrefix: string;
}): Promise<void> {
  const client = await connect();
  try {
    await client.query(`DELETE FROM search_featured_slots WHERE note LIKE $1`, [
      `${options.slotNotePrefix}%`,
    ]);
    await client.query(
      `DELETE FROM service_questionnaires
        WHERE category_id IN (SELECT id FROM categories WHERE slug LIKE $1)`,
      [`${options.categorySlugPrefix}%`],
    );
  } finally {
    await client.end();
  }
}

/** A category's questionnaire, as the table holds it. */
export async function questionnaireRow(
  categoryId: string,
): Promise<{ version: number; active: boolean; questions: unknown } | undefined> {
  const client = await connect();
  try {
    const found = await client.query<{ version: number; active: boolean; questions: unknown }>(
      `SELECT version, active, questions FROM service_questionnaires WHERE category_id = $1`,
      [categoryId],
    );
    return found.rows[0];
  } finally {
    await client.end();
  }
}

/* ---------------------------------------------- P99d · AI ▸ Receptionist/Host */

/**
 * The business plans whose matrix grants `receptionist`, and how many
 * businesses have the receptionist switched on — the two facts the console
 * states, read from the rows rather than from the screen (P83d).
 */
export async function receptionistFacts(): Promise<{
  readonly grantingPlans: readonly string[];
  readonly switchedOn: number;
}> {
  const client = await connect();
  try {
    const plans = await client.query<{ name: string }>(
      `SELECT p.name FROM plans p JOIN entitlements e ON e.plan_id = p.id
        WHERE e.feature_key = 'receptionist' AND e.value_json = 'true'::jsonb
          AND p.audience = 'business'
        ORDER BY p.name`,
    );
    const on = await client.query<{ n: string }>(
      'SELECT count(*) AS n FROM receptionist_settings WHERE enabled',
    );
    return {
      grantingPlans: plans.rows.map((row) => row.name),
      switchedOn: Number(on.rows[0]?.n ?? 0),
    };
  } finally {
    await client.end();
  }
}

/* ------------------------------------------------ P100g · Pro Networks, segments */

/**
 * A Pro Network in a known state, by SQL — the P55 posture: the console's
 * subject is the **administrator's** side, and founding one through the API
 * needs the `pro_networks` flag and a `network.create` plan cell this spec is
 * not about. Its groups are given as rows in the states named, its admins as
 * `network.admin` grants at the network, and one saved segment is planted
 * when asked for.
 */
export async function seedNetwork(options: {
  readonly prefix: string;
  readonly ownerId: string;
  readonly groups: readonly { readonly id: string; readonly status: 'invited' | 'active' }[];
  readonly adminIds: readonly string[];
  readonly segmentName?: string;
}): Promise<{ id: string; name: string; slug: string; segmentId: string | undefined }> {
  const slug = `${options.prefix}-${Math.random().toString(36).slice(2, 10)}`;
  const client = await connect();
  try {
    const inserted = await client.query<{ id: string }>(
      `INSERT INTO networks (slug, name, description, status, owner_user_id, created_by)
       VALUES ($1, $1, 'Seeded by the P100g browser suite.', 'pending', $2, $2)
       RETURNING id`,
      [slug, options.ownerId],
    );
    const id = inserted.rows[0]?.id ?? '';
    if (id.length === 0) throw new Error(`Could not seed network ${slug}`);

    for (const group of options.groups) {
      // oxlint-disable-next-line no-await-in-loop -- one client, one query at a time.
      await client.query(
        `INSERT INTO network_groups (network_id, group_id, status, invited_by, joined_at)
         VALUES ($1, $2, $3, $4, CASE WHEN $3 = 'active' THEN now() END)`,
        [id, group.id, group.status, options.ownerId],
      );
    }
    for (const userId of options.adminIds) {
      // oxlint-disable-next-line no-await-in-loop -- as above.
      await client.query(
        `INSERT INTO user_roles (user_id, role_id, scope_id)
         SELECT $1, id, $2 FROM roles WHERE key = 'network.admin'`,
        [userId, id],
      );
    }

    let segmentId: string | undefined;
    if (options.segmentName !== undefined) {
      const segment = await client.query<{ id: string }>(
        `INSERT INTO broadcast_segments (subject_type, subject_id, name, rules_json, created_by, updated_by)
         VALUES ('network', $1, $2, $3::jsonb, $4, $4)
         RETURNING id`,
        [
          id,
          options.segmentName,
          JSON.stringify([
            { kind: 'joined_within', days: 30 },
            { kind: 'attended', withinDays: 90 },
          ]),
          options.ownerId,
        ],
      );
      segmentId = segment.rows[0]?.id;
    }
    return { id, name: slug, slug, segmentId };
  } finally {
    await client.end();
  }
}

/** One network's decision columns, read straight from the row the console wrote. */
export async function networkRow(networkId: string): Promise<
  | {
      readonly status: string;
      readonly decisionNote: string | null;
      readonly decidedBy: string | null;
    }
  | undefined
> {
  const client = await connect();
  try {
    const found = await client.query<{
      status: string;
      decision_note: string | null;
      decided_by: string | null;
    }>(`SELECT status, decision_note, decided_by FROM networks WHERE id = $1`, [networkId]);
    const row = found.rows[0];
    return row === undefined
      ? undefined
      : { status: row.status, decisionNote: row.decision_note, decidedBy: row.decided_by };
  } finally {
    await client.end();
  }
}

/** How many audited decisions a network has, in `admin_audit`. */
export async function networkDecisionAudits(networkId: string): Promise<number> {
  const client = await connect();
  try {
    const found = await client.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM admin_audit WHERE entity_id = $1 AND action = 'network.decide'`,
      [networkId],
    );
    return Number(found.rows[0]?.n ?? 0);
  } finally {
    await client.end();
  }
}

/** Everything {@link seedNetwork} wrote under a prefix. The audit rows stay: they are append-only. */
export async function cleanUpNetworks(prefix: string): Promise<void> {
  const client = await connect();
  try {
    const networks = await client.query<{ id: string }>(
      `SELECT id FROM networks WHERE slug LIKE $1`,
      [`${prefix}%`],
    );
    const ids = networks.rows.map((row) => row.id);
    if (ids.length > 0) {
      await client.query(`DELETE FROM broadcast_segments WHERE subject_id = ANY($1::uuid[])`, [
        ids,
      ]);
      await client.query(`DELETE FROM network_groups WHERE network_id = ANY($1::uuid[])`, [ids]);
      await client.query(`DELETE FROM user_roles WHERE scope_id = ANY($1::uuid[])`, [ids]);
      await client.query(`DELETE FROM networks WHERE id = ANY($1::uuid[])`, [ids]);
    }
  } finally {
    await client.end();
  }
}

/* --------------------------------------------------- P101f · organizations */

/**
 * An active organization founded by `ownerId`, with two listings as locations
 * (one with a store code, one that has left) and one checked upload — the
 * state the console reads. Written as the API would; nothing here decides.
 */
export async function seedOrganization(options: {
  readonly prefix: string;
  readonly ownerId: string;
}): Promise<{
  readonly id: string;
  readonly name: string;
  readonly shops: readonly { readonly id: string; readonly name: string }[];
}> {
  const client = await connect();
  try {
    const name = `${options.prefix} Coffee`;
    const { rows: organization } = await client.query<{ id: string }>(
      `INSERT INTO business_organizations (name, description, owner_user_id, created_by)
       VALUES ($1, 'Seeded for the enterprise console.', $2, $2) RETURNING id`,
      [name, options.ownerId],
    );
    const id = organization[0]?.id ?? '';
    const shops: { id: string; name: string }[] = [];
    for (const [label, code, active] of [
      ['Soho', 'LDN-01', true],
      ['Leeds', null, false],
    ] as const) {
      const shopName = `${options.prefix} ${label}`;
      // oxlint-disable-next-line no-await-in-loop -- two listings, in order.
      const { rows: business } = await client.query<{ id: string }>(
        `INSERT INTO businesses (slug, name, status, timezone)
         VALUES ($1, $2, 'published', 'Europe/London') RETURNING id`,
        [`${options.prefix}-${label.toLowerCase()}`, shopName],
      );
      const businessId = business[0]?.id ?? '';
      // oxlint-disable-next-line no-await-in-loop -- the location row of each.
      await client.query(
        `INSERT INTO organization_locations (organization_id, business_id, store_code, status, ended_at)
         VALUES ($1, $2, $3, $4, $5)`,
        [id, businessId, code, active ? 'active' : 'left', active ? null : new Date()],
      );
      shops.push({ id: businessId, name: shopName });
    }
    await client.query(
      `INSERT INTO user_roles (user_id, role_id, scope_id)
       SELECT $1, id, $2 FROM roles WHERE key = 'business.owner'`,
      [options.ownerId, id],
    );
    await client.query(
      `INSERT INTO organization_imports (organization_id, rows_json, problems_json, created_by)
       VALUES ($1, '[]'::jsonb,
               '[{"record":2,"column":"location","code":"unknown_location","message":"No such location."}]'::jsonb,
               $2)`,
      [id, options.ownerId],
    );
    return { id, name, shops };
  } finally {
    await client.end();
  }
}

/** One organization's stored status and last decision. */
export async function organizationRow(
  organizationId: string,
): Promise<{ status: string; decisionNote: string | null; decidedBy: string | null } | undefined> {
  const client = await connect();
  try {
    const { rows } = await client.query<{
      status: string;
      decision_note: string | null;
      decided_by: string | null;
    }>(`SELECT status, decision_note, decided_by FROM business_organizations WHERE id = $1`, [
      organizationId,
    ]);
    const row = rows[0];
    return row === undefined
      ? undefined
      : { status: row.status, decisionNote: row.decision_note, decidedBy: row.decided_by };
  } finally {
    await client.end();
  }
}

/** How many audited decisions an organization has, in `admin_audit`. */
export async function organizationDecisionAudits(organizationId: string): Promise<number> {
  const client = await connect();
  try {
    const { rows } = await client.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM admin_audit
        WHERE entity_id = $1 AND action = 'organization.decide'`,
      [organizationId],
    );
    return rows[0]?.n ?? 0;
  } finally {
    await client.end();
  }
}

/** Remove the organizations a run seeded, and their listings, by name prefix. */
export async function cleanUpOrganizations(prefix: string): Promise<void> {
  const client = await connect();
  try {
    const { rows } = await client.query<{ id: string }>(
      `SELECT id FROM business_organizations WHERE name LIKE $1`,
      [`${prefix}%`],
    );
    const ids = rows.map((row) => row.id);
    if (ids.length > 0) {
      for (const statement of [
        'DELETE FROM user_roles WHERE scope_id = ANY($1::uuid[])',
        // P101j · its advertising. Campaign transitions are append-only and RESTRICT, so a
        // campaign (and the contract line it names) is stopped rather than deleted.
        'DELETE FROM ad_tracking_numbers WHERE organization_id = ANY($1::uuid[])',
        'DELETE FROM ad_creative_variants WHERE organization_id = ANY($1::uuid[])',
        `UPDATE ad_campaigns SET status = 'cancelled'
          WHERE organization_id = ANY($1::uuid[]) AND status NOT IN ('completed', 'cancelled')`,
        'UPDATE ad_campaigns SET audience_id = NULL WHERE organization_id = ANY($1::uuid[])',
        'DELETE FROM ad_audiences WHERE organization_id = ANY($1::uuid[])',
        `UPDATE ad_contracts SET status = 'ended', ended_at = now(), end_note = 'e2e clean-up'
          WHERE organization_id = ANY($1::uuid[]) AND status <> 'ended'`,
        'DELETE FROM organization_lead_routes WHERE organization_id = ANY($1::uuid[])',
        'DELETE FROM organization_lead_routing WHERE organization_id = ANY($1::uuid[])',
        'DELETE FROM organization_imports WHERE organization_id = ANY($1::uuid[])',
        'DELETE FROM organization_location_groups WHERE organization_id = ANY($1::uuid[])',
        'DELETE FROM organization_locations WHERE organization_id = ANY($1::uuid[])',
        'DELETE FROM business_organizations WHERE id = ANY($1::uuid[])',
      ]) {
        // oxlint-disable-next-line no-await-in-loop -- children before parents.
        await client.query(statement, [ids]);
      }
    }
    await client.query(`DELETE FROM businesses WHERE name LIKE $1`, [`${prefix}%`]);
  } finally {
    await client.end();
  }
}

/**
 * An organization's running enterprise advertising, as P101c, P101d and P101g
 * would have left it (P101j): an accepted contract selling a metered Showcase,
 * a brand Showcase campaign under it, a standard variant waiting for review, an
 * audience of two rules, and a tracking number ringing one location. By SQL,
 * because reaching each through the API takes a saved card, a review, a
 * telephony purchase and four flags — and the console under test only reads
 * them and decides the variant. Every row obeys its CHECKs.
 */
export async function plantEnterpriseAds(options: {
  readonly organizationId: string;
  readonly businessId: string;
  readonly ownerId: string;
  readonly name: string;
}): Promise<{
  readonly contractId: string;
  readonly campaignId: string;
  readonly variantId: string;
  readonly audienceId: string;
  readonly number: string;
}> {
  const client = await connect();
  try {
    const contract = await client.query<{ id: string }>(
      `INSERT INTO ad_contracts
         (organization_id, status, currency, timezone, invoice_period, net_days, starts_on,
          billing_user_id, accepted_by, accepted_at)
       VALUES ($1, 'active', 'GBP', 'Europe/London', 'monthly', 30,
               date_trunc('month', now() AT TIME ZONE 'Europe/London')::date, $2, $2, now())
       RETURNING id`,
      [options.organizationId, options.ownerId],
    );
    const contractId = contract.rows[0]?.id ?? '';
    const line = await client.query<{ id: string }>(
      `INSERT INTO ad_contract_lines (contract_id, product, pricing, price_minor, daily_cap_minor)
       VALUES ($1, 'showcase', 'cpc', 45, 5000) RETURNING id`,
      [contractId],
    );
    const audience = await client.query<{ id: string }>(
      `INSERT INTO ad_audiences (organization_id, name, rules, created_by)
       VALUES ($1, $2, $3::jsonb, $4) RETURNING id`,
      [
        options.organizationId,
        `${options.name} regulars`,
        JSON.stringify([
          { kind: 'retargeting', event: 'clicked', withinDays: 7 },
          { kind: 'diners', withinDays: 90, locationIds: [options.businessId] },
        ]),
        options.ownerId,
      ],
    );
    const audienceId = audience.rows[0]?.id ?? '';
    const campaign = await client.query<{ id: string }>(
      `INSERT INTO ad_campaigns
         (organization_id, kind, status, name, objective, subject_type, subject_id, placements,
          targeting, currency, timezone, headline, cta, contract_line_id, enterprise_product,
          audience_id)
       VALUES ($1, 'enterprise', 'active', $2, 'awareness', 'organization', $1, ARRAY['search'],
               '{}'::jsonb, 'GBP', 'Europe/London', $2, 'learn_more', $3, 'showcase', $4)
       RETURNING id`,
      [options.organizationId, `${options.name} brand`, line.rows[0]?.id ?? '', audienceId],
    );
    const campaignId = campaign.rows[0]?.id ?? '';
    const variant = await client.query<{ id: string }>(
      `INSERT INTO ad_creative_variants
         (campaign_id, organization_id, kind, status, headline, body, cta, created_by)
       VALUES ($1, $2, 'standard', 'in_review', $3, 'Fresh every morning.', 'view', $4)
       RETURNING id`,
      [campaignId, options.organizationId, `${options.name} variant`, options.ownerId],
    );
    // A number nobody else holds live: the unique index is on live numbers.
    const number = `+4470${String(Date.now()).slice(-8)}`;
    await client.query(
      `INSERT INTO ad_tracking_numbers
         (organization_id, campaign_id, business_id, number, provider, provider_ref)
       VALUES ($1, $2, $3, $4, 'planted', 'planted-e2e')`,
      [options.organizationId, campaignId, options.businessId, number],
    );
    return { contractId, campaignId, variantId: variant.rows[0]?.id ?? '', audienceId, number };
  } finally {
    await client.end();
  }
}

export interface StoredContract {
  readonly id: string;
  readonly status: string;
  readonly note: string | null;
  readonly endNote: string | null;
  readonly lines: readonly {
    readonly product: string;
    readonly pricing: string;
    readonly priceMinor: number;
    readonly capMinor: number | null;
  }[];
}

/** The organization's newest contract as stored, with its lines (P101j). */
export async function latestContractOf(
  organizationId: string,
): Promise<StoredContract | undefined> {
  const client = await connect();
  try {
    const contract = await client.query<{
      id: string;
      status: string;
      note: string | null;
      end_note: string | null;
    }>(
      `SELECT id, status, note, end_note FROM ad_contracts
        WHERE organization_id = $1 ORDER BY created_at DESC LIMIT 1`,
      [organizationId],
    );
    const row = contract.rows[0];
    if (row === undefined) return undefined;
    const lines = await client.query<{
      product: string;
      pricing: string;
      price_minor: string;
      daily_cap_minor: string | null;
    }>(
      `SELECT product, pricing, price_minor, daily_cap_minor FROM ad_contract_lines
        WHERE contract_id = $1 ORDER BY product`,
      [row.id],
    );
    return {
      id: row.id,
      status: row.status,
      note: row.note,
      endNote: row.end_note,
      lines: lines.rows.map((line) => ({
        product: line.product,
        pricing: line.pricing,
        priceMinor: Number(line.price_minor),
        capMinor: line.daily_cap_minor === null ? null : Number(line.daily_cap_minor),
      })),
    };
  } finally {
    await client.end();
  }
}

/** A creative variant's stored status and review note (P101j). */
export async function variantRow(
  variantId: string,
): Promise<{ readonly status: string; readonly reviewNote: string | null } | undefined> {
  const client = await connect();
  try {
    const found = await client.query<{ status: string; review_note: string | null }>(
      'SELECT status, review_note FROM ad_creative_variants WHERE id = $1',
      [variantId],
    );
    const row = found.rows[0];
    return row === undefined ? undefined : { status: row.status, reviewNote: row.review_note };
  } finally {
    await client.end();
  }
}

/* ------------------------------------------- P102d · the virtual-goods consoles */

/** A catalogue item by SKU, as stored, or `undefined`. */
export async function virtualGoodRow(sku: string): Promise<
  | {
      readonly id: string;
      readonly kind: string;
      readonly name: string;
      readonly priceCoins: number | null;
      readonly dropRate: number | null;
      readonly active: boolean;
      readonly assets: Record<string, unknown>;
    }
  | undefined
> {
  const client = await connect();
  try {
    const { rows } = await client.query<{
      id: string;
      kind: string;
      name: string;
      price_coins: number | null;
      drop_rate: string | null;
      active: boolean;
      assets: Record<string, unknown>;
    }>(
      `SELECT id::text AS id, kind, name, price_coins, drop_rate::text AS drop_rate, active, assets
         FROM virtual_goods WHERE sku = $1`,
      [sku],
    );
    const row = rows[0];
    return row === undefined
      ? undefined
      : {
          id: row.id,
          kind: row.kind,
          name: row.name,
          priceCoins: row.price_coins,
          dropRate: row.drop_rate === null ? null : Number(row.drop_rate),
          active: row.active,
          assets: row.assets,
        };
  } finally {
    await client.end();
  }
}

/**
 * Rename an item behind the API's back — the "row edited by hand" the till
 * refuses (P102a), which the console must name before a buyer meets it.
 */
export async function renameVirtualGoodBySql(sku: string, name: string): Promise<void> {
  const client = await connect();
  try {
    await client.query(`UPDATE virtual_goods SET name = $2 WHERE sku = $1`, [sku, name]);
  } finally {
    await client.end();
  }
}

/** Remove a spec's items. Nobody owns or equips them: the spec never buys. */
export async function cleanUpVirtualGoods(skuPrefix: string): Promise<void> {
  const client = await connect();
  try {
    await client.query(`DELETE FROM virtual_goods WHERE sku LIKE $1`, [`${skuPrefix}%`]);
  } finally {
    await client.end();
  }
}

/** A coin pack by code, as stored, with its prices, or `undefined`. */
export async function coinPackRow(code: string): Promise<
  | {
      readonly id: string;
      readonly coins: number;
      readonly active: boolean;
      readonly storeProducts: Record<string, string>;
      readonly prices: readonly string[];
    }
  | undefined
> {
  const client = await connect();
  try {
    const { rows } = await client.query<{
      id: string;
      coins: number;
      active: boolean;
      store_products: Record<string, string>;
    }>(`SELECT id, coins, active, store_products FROM coin_packs WHERE code = $1`, [code]);
    const row = rows[0];
    if (row === undefined) return undefined;
    const { rows: prices } = await client.query<{ line: string }>(
      `SELECT coalesce(country, '*') || ' ' || currency || ' ' || amount AS line
         FROM coin_pack_prices WHERE pack_id = $1 ORDER BY coalesce(country, '')`,
      [row.id],
    );
    return {
      id: row.id,
      coins: row.coins,
      active: row.active,
      storeProducts: row.store_products,
      prices: prices.map((price) => price.line),
    };
  } finally {
    await client.end();
  }
}

/**
 * One credited purchase of a pack that a refund later reversed while the coins
 * were already spent (q1020): 500 coins, 100 taken back, 400 unrecovered — the
 * figure the console exists to show. The charge is a `virtual_goods` row with
 * a Stripe-shaped reference, as the webhook would leave it; the buyer is a
 * random id (the read never names one). {@link cleanUpCoinPacks} removes the
 * purchase row; the charge itself stays, as a ledger row does.
 */
export async function plantReversedCoinPurchase(packId: string): Promise<void> {
  const hash = createHash('sha256').update(randomBytes(16)).digest('hex');
  const client = await connect();
  try {
    const { rows } = await client.query<{ id: string }>(
      `INSERT INTO transactions (type, amount, fee_amount, refunded_amount, currency, stream,
                                 surface, provider, provider_ref, status)
       VALUES ('virtual_goods', 499, 150, 100, 'GBP', 'virtual_goods', 'checkout', 'stripe', $1,
               'partially_refunded')
       RETURNING id`,
      [`pi_e2e_${hash.slice(0, 16)}`],
    );
    await client.query(
      `INSERT INTO coin_pack_purchases (transaction_id, user_id, pack_id, coins, credited_at,
                                        revoked_coins, unrecovered_coins)
       VALUES ($1, gen_random_uuid(), $2, 500, now(), 100, 400)`,
      [rows[0]?.id, packId],
    );
  } finally {
    await client.end();
  }
}

/** Remove a spec's packs, their prices and any purchase rows planted against them. */
export async function cleanUpCoinPacks(codePrefix: string): Promise<void> {
  const client = await connect();
  try {
    await client.query(
      `DELETE FROM coin_pack_purchases
        WHERE pack_id IN (SELECT id FROM coin_packs WHERE code LIKE $1)`,
      [`${codePrefix}%`],
    );
    await client.query(`DELETE FROM coin_packs WHERE code LIKE $1`, [`${codePrefix}%`]);
  } finally {
    await client.end();
  }
}

/* ------------------------------------- TASK-103d · Tickets/Dues/Donations */

/**
 * One billed dues period and one gift, as the cycle and a settled checkout
 * leave them: a `paid` dues charge in a seeded group, and a `paid`, anonymous
 * donation to a fundraising event's campaign, each against a succeeded ledger
 * row (the paid CHECKs want one). The ledger rows name nobody and the provider
 * references are made up — nothing here is sent anywhere. Dues, campaigns and
 * donations keep append-only logs, so they are left behind under the prefix
 * (the web giving spec's rule); `cleanUpEvents`/`cleanUpGroups` take the rest.
 */
export async function plantGivingRows(options: {
  readonly prefix: string;
  readonly organizerId: string;
  readonly payerId: string;
}): Promise<{ groupId: string; chargeId: string; eventId: string; donationId: string }> {
  const group = await seedGroup({
    prefix: options.prefix,
    status: 'approved',
    organizerId: options.organizerId,
  });
  const client = await connect();
  try {
    const ledger = async (type: 'dues' | 'donation', total: number, fee: number) => {
      const { rows } = await client.query<{ id: string }>(
        `INSERT INTO transactions (type, amount, fee_amount, currency, stream, surface, provider,
                                   provider_ref, status)
         VALUES ($1, $2, $3, 'GBP', $4, 'checkout', 'stripe', $5, 'succeeded')
         RETURNING id`,
        [type, total, fee, `${type}_fee`, `pi_e2e_${randomBytes(8).toString('hex')}`],
      );
      return rows[0]!.id;
    };
    const start = new Date(Date.now() - 86_400_000);
    const end = new Date(start.getTime() + 30 * 86_400_000);
    const { rows: dues } = await client.query<{ id: string }>(
      `INSERT INTO member_dues (group_id, user_id, status, currency, interval, anchor_day,
                                current_period_start, current_period_end, next_charge_at)
       VALUES ($1, $2, 'active', 'GBP', 'month', $3, $4, $5, $5)
       RETURNING id`,
      [group.id, options.payerId, start.getUTCDate(), start, end],
    );
    const { rows: charge } = await client.query<{ id: string }>(
      `INSERT INTO member_dues_charges (dues_id, group_id, payer_user_id, payee_user_id, status,
                                        period_start, period_end, currency, amount_minor,
                                        fee_minor, total_minor, attempts, paid_transaction_id,
                                        paid_at)
       VALUES ($1, $2, $3, $4, 'paid', $5, $6, 'GBP', 750, 30, 780, 1, $7, now())
       RETURNING id`,
      [
        dues[0]!.id,
        group.id,
        options.payerId,
        options.organizerId,
        start,
        end,
        await ledger('dues', 780, 30),
      ],
    );
    const { rows: event } = await client.query<{ id: string }>(
      `INSERT INTO events (type, status, organizer_user_id, title, description, starts_at,
                           duration_min, timezone, format, is_paid, currency, published_at)
       VALUES ('fundraising', 'published', $1, $2, 'A fundraiser for the TASK-103d console.',
               now() + interval '20 days', 120, 'Europe/London', 'in_person', false, 'GBP', now())
       RETURNING id`,
      [options.organizerId, `${options.prefix} Roof fund`],
    );
    const { rows: campaign } = await client.query<{ id: string }>(
      `INSERT INTO event_fundraising_campaigns (event_id, status, goal_minor, currency, deadline)
       VALUES ($1, 'active', 100000, 'GBP', now() + interval '10 days')
       RETURNING id`,
      [event[0]!.id],
    );
    const { rows: donation } = await client.query<{ id: string }>(
      `INSERT INTO event_donations (campaign_id, event_id, donor_user_id, payee_user_id, status,
                                    anonymous, currency, amount_minor, fee_minor, total_minor,
                                    transaction_id, paid_at)
       VALUES ($1, $2, $3, $4, 'paid', true, 'GBP', 2500, 100, 2600, $5, now())
       RETURNING id`,
      [
        campaign[0]!.id,
        event[0]!.id,
        options.payerId,
        options.organizerId,
        await ledger('donation', 2600, 100),
      ],
    );
    return {
      groupId: group.id,
      chargeId: charge[0]!.id,
      eventId: event[0]!.id,
      donationId: donation[0]!.id,
    };
  } finally {
    await client.end();
  }
}

/* ------------------------------------------------------- calls (TASK-104c) */

export interface PlantedCalls {
  /** Answered, hung up after 125 s, a quality report from each party, and a `call` case. */
  readonly answeredId: string;
  readonly missedId: string;
  readonly busyId: string;
  readonly caseId: string;
}

/**
 * Three calls between two people, as the calls service would have left them,
 * written directly (no Jitsi deployment exists to place one through) and a
 * Trust & Safety `call` case about the answered one. `caller_country` is `ZZ`
 * so the spec can find its own row in the by-country table.
 */
export async function plantCalls(callerId: string, calleeId: string): Promise<PlantedCalls> {
  const client = await connect();
  try {
    const now = Date.now();
    const at = (seconds: number): Date => new Date(now - 600_000 + seconds * 1_000);
    const insert = async (values: {
      status: string;
      endReason: string;
      answeredAt: Date | null;
      endedAt: Date;
      seconds: number | null;
      media: string;
    }): Promise<string> => {
      const found = await client.query<{ id: string }>(
        `INSERT INTO calls (conversation_id, caller_id, callee_id, media, status, end_reason,
                            provider, caller_country, ring_expires_at, answered_at, ends_by,
                            ended_at, duration_seconds, created_at)
         VALUES (gen_random_uuid(), $1, $2, $3, $4, $5, 'jitsi', 'ZZ', $6, $7, $8, $9, $10, $11)
         RETURNING id`,
        [
          callerId,
          calleeId,
          values.media,
          values.status,
          values.endReason,
          at(45),
          values.answeredAt,
          values.answeredAt === null ? null : new Date(values.answeredAt.getTime() + 3_600_000),
          values.endedAt,
          values.seconds,
          at(0),
        ],
      );
      return found.rows[0]!.id;
    };
    const answeredId = await insert({
      status: 'ended',
      endReason: 'hung_up',
      answeredAt: at(5),
      endedAt: at(130),
      seconds: 125,
      media: 'video',
    });
    const missedId = await insert({
      status: 'ended',
      endReason: 'missed',
      answeredAt: null,
      endedAt: at(45),
      seconds: null,
      media: 'audio',
    });
    const busyId = await insert({
      status: 'ended',
      endReason: 'busy',
      answeredAt: null,
      endedAt: at(0),
      seconds: null,
      media: 'audio',
    });
    // One statement, both parties' reports.
    await client.query(
      `INSERT INTO call_quality_reports (call_id, user_id, setup_ms, relayed)
       VALUES ($1, $2, 1400, true), ($1, $3, 900, true)`,
      [answeredId, callerId, calleeId],
    );
    const kase = await client.query<{ id: string }>(
      `INSERT INTO cases (entity_type, entity_id, reporter_id, reason_id, queue, report_count)
       VALUES ('call', $1, $2, 'other', 'trust_safety', 1) RETURNING id`,
      [answeredId, calleeId],
    );
    return { answeredId, missedId, busyId, caseId: kase.rows[0]!.id };
  } finally {
    await client.end();
  }
}

/** The planted calls, their quality rows (cascade) and their cases. */
export async function cleanUpCalls(callIds: readonly string[]): Promise<void> {
  if (callIds.length === 0) return;
  const client = await connect();
  try {
    await client.query(`DELETE FROM cases WHERE entity_type = 'call' AND entity_id = ANY($1)`, [
      [...callIds],
    ]);
    await client.query(`DELETE FROM calls WHERE id = ANY($1)`, [[...callIds]]);
  } finally {
    await client.end();
  }
}

/* --------------------------------------- product comment cases (TASK-132c) */

export interface PlantedCommentCases {
  readonly commentId: string;
  readonly productId: string;
  /** A `comment` case naming the product comment. */
  readonly caseId: string;
  /** A `comment` case naming an id no product comment has (an event comment's, say). */
  readonly strangerCaseId: string;
  readonly strangerId: string;
}

/**
 * A published product comment and two `comment` cases, as a report through
 * `POST /product-comments/:id/report` leaves them (the report's own route is the
 * web spec's). The product id is made up: `product_comments` has no foreign key
 * into `modules/business`, and the admin read never looks the product up.
 */
export async function plantProductCommentCases(
  authorId: string,
  reporterId: string,
  body: string,
): Promise<PlantedCommentCases> {
  const client = await connect();
  try {
    const productId = randomUUID();
    const strangerId = randomUUID();
    const comment = await client.query<{ id: string }>(
      `INSERT INTO product_comments (product_id, author_id, body, status)
       VALUES ($1, $2, $3, 'published') RETURNING id`,
      [productId, authorId, body],
    );
    const commentId = comment.rows[0]!.id;
    const cases = await client.query<{ id: string; entity_id: string }>(
      `INSERT INTO cases (entity_type, entity_id, reporter_id, reason_id, queue, report_count)
       VALUES ('comment', $1, $3, 'other', 'trust_safety', 1),
              ('comment', $2, $3, 'other', 'trust_safety', 1)
       RETURNING id, entity_id`,
      [commentId, strangerId, reporterId],
    );
    const caseOf = (id: string): string => cases.rows.find((row) => row.entity_id === id)!.id;
    return {
      commentId,
      productId,
      caseId: caseOf(commentId),
      strangerCaseId: caseOf(strangerId),
      strangerId,
    };
  } finally {
    await client.end();
  }
}

export async function cleanUpProductCommentCases(planted: PlantedCommentCases): Promise<void> {
  const client = await connect();
  try {
    await client.query(`DELETE FROM cases WHERE entity_type = 'comment' AND entity_id = ANY($1)`, [
      [planted.commentId, planted.strangerId],
    ]);
    await client.query(`DELETE FROM product_comments WHERE id = $1`, [planted.commentId]);
  } finally {
    await client.end();
  }
}

/* ------------------------------------- experiments and the Bee pilot (P105d) */

/** A flag's state and targeting, so a spec that rewrites both puts back exactly what it found. */
export interface FlagRow {
  readonly state: string;
  readonly targeting: Readonly<Record<string, unknown>>;
}

export async function flagRowOf(key: string): Promise<FlagRow> {
  const client = await connect();
  try {
    const { rows } = await client.query<{ state: string; targeting_json: FlagRow['targeting'] }>(
      `SELECT state, targeting_json FROM feature_flags WHERE key = $1`,
      [key],
    );
    const row = rows[0];
    if (row === undefined) throw new Error(`no feature_flags row for ${key}; run db:seed`);
    return { state: row.state, targeting: row.targeting_json };
  } finally {
    await client.end();
  }
}

/** Write a flag's state and targeting, and bust its cache — the admin route's own invalidation. */
export async function writeFlagRow(key: string, row: FlagRow): Promise<void> {
  const client = await connect();
  try {
    await client.query(
      `UPDATE feature_flags SET state = $2, targeting_json = $3::jsonb WHERE key = $1`,
      [key, row.state, JSON.stringify(row.targeting)],
    );
  } finally {
    await client.end();
  }
  await redisDel([`flags:v1:${key}`]);
}

/** `ExperimentsService`'s cached list of running experiments. */
const RUNNING_EXPERIMENTS_KEY = 'experiments:v1:running';

/** An experiment as stored, or `null` — what the console's writes left. */
export async function experimentRowOf(key: string): Promise<{
  readonly state: string;
  readonly trafficPct: number;
  readonly winner: string | null;
  readonly variants: readonly { key: string; weightBps: number }[];
} | null> {
  const client = await connect();
  try {
    const { rows } = await client.query<{
      state: string;
      traffic_pct: number;
      winner: string | null;
      variants_json: { key: string; weightBps: number }[];
    }>(`SELECT state, traffic_pct, winner, variants_json FROM experiments WHERE key = $1`, [key]);
    const row = rows[0];
    return row === undefined
      ? null
      : {
          state: row.state,
          trafficPct: row.traffic_pct,
          winner: row.winner,
          variants: row.variants_json,
        };
  } finally {
    await client.end();
  }
}

/** Keys of the running or paused experiments on a surface that are not the run's own. */
export async function otherLiveExperiments(surface: string, keyPrefix: string): Promise<string[]> {
  const client = await connect();
  try {
    const { rows } = await client.query<{ key: string }>(
      `SELECT key FROM experiments
        WHERE surface = $1 AND state IN ('running', 'paused') AND key NOT LIKE $2`,
      [surface, `${keyPrefix}%`],
    );
    return rows.map((row) => row.key);
  } finally {
    await client.end();
  }
}

/** Remove a run's experiments (exposures cascade) and the caches that remember them. */
export async function removeExperiments(keyPrefix: string): Promise<void> {
  const client = await connect();
  try {
    await client.query(`DELETE FROM experiments WHERE key LIKE $1`, [`${keyPrefix}%`]);
  } finally {
    await client.end();
  }
  await redisDel([RUNNING_EXPERIMENTS_KEY]);
  await redisDelMatching(`experiments:v1:seen:${keyPrefix}*`);
}

/** A Bee question as stored, or `null`. */
export async function beeQuestionRowOf(key: string): Promise<{
  readonly state: string;
  readonly options: readonly { key: string; labels: Record<string, string> }[];
} | null> {
  const client = await connect();
  try {
    const { rows } = await client.query<{
      state: string;
      options_json: { key: string; labels: Record<string, string> }[];
    }>(`SELECT state, options_json FROM bee_questions WHERE key = $1`, [key]);
    const row = rows[0];
    return row === undefined ? null : { state: row.state, options: row.options_json };
  } finally {
    await client.end();
  }
}

/** Remove a run's Bee questions and any answers to them. */
export async function removeBeeQuestions(keyPrefix: string): Promise<void> {
  const client = await connect();
  try {
    await client.query(`DELETE FROM bee_answers WHERE question_key LIKE $1`, [`${keyPrefix}%`]);
    await client.query(`DELETE FROM bee_questions WHERE key LIKE $1`, [`${keyPrefix}%`]);
  } finally {
    await client.end();
  }
}

/* --------------------------------------- Certified Partner Program (P106f) */

/**
 * A business's application to a program, as `POST /businesses/:id/certifications`
 * would have left it — written directly because the dashboard that applies is
 * TASK-106g's and the spec's business has no listing. `decide` and
 * `recordAudit` never read the business, so a fresh id is enough.
 */
export async function plantCertification(programId: string): Promise<{
  readonly certificationId: string;
  readonly businessId: string;
}> {
  const client = await connect();
  try {
    const businessId = randomUUID();
    const inserted = await client.query<{ id: string }>(
      `INSERT INTO certifications (program_id, business_id) VALUES ($1, $2) RETURNING id`,
      [programId, businessId],
    );
    return { certificationId: inserted.rows[0]!.id, businessId };
  } finally {
    await client.end();
  }
}

export async function certificationRow(id: string): Promise<{
  readonly state: string;
  readonly reason: string | null;
  readonly audits: number;
}> {
  const client = await connect();
  try {
    const found = await client.query<{ state: string; reason: string | null; audits: string }>(
      `SELECT c.state, c.reason,
              (SELECT count(*) FROM certification_audits a WHERE a.certification_id = c.id) AS audits
         FROM certifications c WHERE c.id = $1`,
      [id],
    );
    const row = found.rows[0]!;
    return { state: row.state, reason: row.reason, audits: Number(row.audits) };
  } finally {
    await client.end();
  }
}

export interface PlantedDispute {
  readonly jobId: string;
  readonly statementId: string;
}

/**
 * A referred job a won lead opened, reported at CAD 500.00 under fixed 10 %
 * terms (one 50.00 charge) and then disputed by the member — and the failed
 * September statement carrying that charge. Written directly: a job opens only
 * from a won Request-a-Quote lead on `api-worker`, and a statement only on the
 * hourly billing run. The terms name a made-up fee row (nothing reads it back).
 */
export async function plantDisputedJob(input: {
  readonly programId: string;
  readonly certificationId: string;
  readonly businessId: string;
}): Promise<PlantedDispute> {
  const client = await connect();
  try {
    const terms = {
      feeScheduleId: randomUUID(),
      feeType: 'pct',
      value: 1000,
      tiers: null,
      min: null,
      max: null,
      currency: 'CAD',
    };
    const job = await client.query<{ id: string }>(
      `INSERT INTO referral_jobs (program_id, certification_id, business_id, lead_id, state, region,
                                  value_minor, currency, fee_terms_json, reported_at,
                                  dispute_reason, disputed_at, won_at)
       VALUES ($1, $2, $3, gen_random_uuid(), 'disputed', 'CA', 50000, 'CAD', $4,
               now() - interval '20 days', 'The job was smaller than reported.', now(),
               now() - interval '21 days')
       RETURNING id`,
      [input.programId, input.certificationId, input.businessId, JSON.stringify(terms)],
    );
    const jobId = job.rows[0]!.id;
    const entry = await client.query<{ id: string }>(
      `INSERT INTO referral_commission_entries (job_id, kind, cause, amount_minor, currency,
                                                fee_schedule_id, created_at)
       VALUES ($1, 'charge', 'reported', 5000, 'CAD', $2, now() - interval '20 days')
       RETURNING id`,
      [jobId, terms.feeScheduleId],
    );
    const statement = await client.query<{ id: string }>(
      `INSERT INTO partner_statements (certification_id, program_id, business_id, month, currency,
                                       membership_minor, commission_minor, credit_brought_minor,
                                       amount_minor, credit_carried_minor, status, attempts,
                                       last_error)
       VALUES ($1, $2, $3, '2026-09', 'CAD', 0, 5000, 0, 5000, 0, 'failed', 1, 'no_method')
       RETURNING id`,
      [input.certificationId, input.programId, input.businessId],
    );
    const statementId = statement.rows[0]!.id;
    await client.query(
      `INSERT INTO partner_statement_lines (statement_id, entry_id) VALUES ($1, $2)`,
      [statementId, entry.rows[0]!.id],
    );
    return { jobId, statementId };
  } finally {
    await client.end();
  }
}

export async function referralJobRow(id: string): Promise<{
  readonly state: string;
  readonly valueMinor: number | null;
  readonly entries: readonly {
    readonly kind: string;
    readonly cause: string;
    readonly amountMinor: number;
  }[];
}> {
  const client = await connect();
  try {
    const job = await client.query<{ state: string; value_minor: string | null }>(
      `SELECT state, value_minor FROM referral_jobs WHERE id = $1`,
      [id],
    );
    const entries = await client.query<{ kind: string; cause: string; amount_minor: string }>(
      `SELECT kind, cause, amount_minor FROM referral_commission_entries
        WHERE job_id = $1 ORDER BY created_at, id`,
      [id],
    );
    const row = job.rows[0]!;
    return {
      state: row.state,
      valueMinor: row.value_minor === null ? null : Number(row.value_minor),
      entries: entries.rows.map((entry) => ({
        kind: entry.kind,
        cause: entry.cause,
        amountMinor: Number(entry.amount_minor),
      })),
    };
  } finally {
    await client.end();
  }
}

export async function certifiedProgramRow(categoryId: string): Promise<{
  readonly id: string;
  readonly state: string;
  readonly criteria: readonly { readonly key: string; readonly label: string }[];
  readonly badgeLabel: string;
} | null> {
  const client = await connect();
  try {
    const found = await client.query<{
      id: string;
      state: string;
      criteria_json: { key: string; label: string }[];
      badge_label: string;
    }>(
      `SELECT id, state, criteria_json, badge_label FROM certified_programs WHERE category_id = $1`,
      [categoryId],
    );
    const row = found.rows[0];
    return row === undefined
      ? null
      : { id: row.id, state: row.state, criteria: row.criteria_json, badgeLabel: row.badge_label };
  } finally {
    await client.end();
  }
}

/* ----------------------------------------- Partnerships/Affiliates (P106l) */

/** A published listing a link can point at (a venue link's target). Removed by `cleanUpBusinesses`. */
export async function seedPublishedListing(prefix: string): Promise<string> {
  const client = await connect();
  try {
    const stamp = `${prefix}-${randomUUID().slice(0, 8)}`;
    const inserted = await client.query<{ id: string }>(
      `INSERT INTO businesses (slug, name, status, timezone, description)
       VALUES ($1, $2, 'published', 'America/Toronto', 'Seeded for the affiliate console.')
       RETURNING id`,
      [stamp, `${prefix} Listing ${stamp}`],
    );
    return inserted.rows[0]!.id;
  } finally {
    await client.end();
  }
}

export async function partnerRowByName(name: string): Promise<
  | {
      readonly id: string;
      readonly state: string;
      readonly stateReason: string | null;
      readonly kind: string;
      readonly country: string;
    }
  | undefined
> {
  const client = await connect();
  try {
    const found = await client.query<{
      id: string;
      state: string;
      state_reason: string | null;
      kind: string;
      country: string;
    }>(`SELECT id, state, state_reason, kind, country FROM partners WHERE name = $1`, [name]);
    const row = found.rows[0];
    return row === undefined
      ? undefined
      : {
          id: row.id,
          state: row.state,
          stateReason: row.state_reason,
          kind: row.kind,
          country: row.country,
        };
  } finally {
    await client.end();
  }
}

export async function partnerContractRows(
  partnerId: string,
): Promise<readonly { readonly state: string; readonly cookieWindowDays: number }[]> {
  const client = await connect();
  try {
    const found = await client.query<{ state: string; cookie_window_days: number }>(
      `SELECT state, cookie_window_days FROM partner_contracts
        WHERE partner_id = $1 ORDER BY created_at DESC, id DESC`,
      [partnerId],
    );
    return found.rows.map((row) => ({
      state: row.state,
      cookieWindowDays: row.cookie_window_days,
    }));
  } finally {
    await client.end();
  }
}

export async function partnerLinkRows(partnerId: string): Promise<
  readonly {
    readonly code: string;
    readonly targetKind: string;
    readonly targetId: string;
    readonly disabled: boolean;
  }[]
> {
  const client = await connect();
  try {
    const found = await client.query<{
      code: string;
      target_kind: string;
      target_id: string;
      disabled_at: Date | null;
    }>(
      `SELECT code, target_kind, target_id, disabled_at FROM affiliate_links
        WHERE partner_id = $1 ORDER BY created_at DESC, id DESC`,
      [partnerId],
    );
    return found.rows.map((row) => ({
      code: row.code,
      targetKind: row.target_kind,
      targetId: row.target_id,
      disabled: row.disabled_at !== null,
    }));
  } finally {
    await client.end();
  }
}

/**
 * Two conversions on a planted venue link, as the gift listener on
 * `api-worker` leaves them (ADR-164 §5): a CAD 40.00 gift attributed under
 * made-up 10 % terms (a 4.00 accrual) and then refunded (a 4.00 reversal,
 * `reversed`), its buyer's account since erased; and a CAD 25.00 gift refused
 * as too fast. Written directly — attribution needs a paid gift and the
 * worker. Every row here is append-only and stays, keyed on the run's own
 * partner; the seller id is a fresh uuid (no listing is read).
 */
export async function plantAffiliateConversions(partnerId: string): Promise<{
  readonly reversed: string;
  readonly refused: string;
}> {
  const client = await connect();
  try {
    const sellerId = randomUUID();
    let code = '';
    const alphabet = '23456789ABCDEFGHJKMNPQRSTVWXYZ';
    for (const byte of randomBytes(10)) code += alphabet[byte % alphabet.length];
    const link = await client.query<{ id: string }>(
      `INSERT INTO affiliate_links (partner_id, code, target_kind, target_id, business_id, label)
       VALUES ($1, $2, 'venue', $3, $3, 'planted') RETURNING id`,
      [partnerId, code, sellerId],
    );
    const linkId = link.rows[0]!.id;
    const click = await client.query<{ id: string }>(
      `INSERT INTO affiliate_clicks (link_id, partner_id, surface, clicked_at, expires_at)
       VALUES ($1, $2, 'web', now() - interval '3 days', now() + interval '27 days')
       RETURNING id`,
      [linkId, partnerId],
    );
    const clickId = click.rows[0]!.id;
    const terms = {
      feeScheduleId: randomUUID(),
      feeType: 'pct',
      value: 1000,
      tiers: null,
      min: null,
      max: null,
      currency: 'CAD',
    };
    const reversed = await client.query<{ id: string }>(
      `INSERT INTO affiliate_conversions (source, source_id, click_id, link_id, partner_id,
                                          target_kind, product_id, business_id, region,
                                          amount_minor, currency, clicked_at, occurred_at,
                                          state, fee_terms_json, reversed_at, buyer_user_id)
       VALUES ('gift', gen_random_uuid(), $1, $2, $3, 'venue', NULL, $4, 'CA', 4000, 'CAD',
               now() - interval '3 days', now() - interval '2 days', 'reversed', $5,
               now() - interval '1 day', NULL)
       RETURNING id`,
      [clickId, linkId, partnerId, sellerId, JSON.stringify(terms)],
    );
    const reversedId = reversed.rows[0]!.id;
    await client.query(
      `INSERT INTO affiliate_commission_entries (conversion_id, partner_id, kind, amount_minor,
                                                 currency, created_at)
       VALUES ($1, $2, 'accrual', 400, 'CAD', now() - interval '2 days'),
              ($1, $2, 'reversal', 400, 'CAD', now() - interval '1 day')`,
      [reversedId, partnerId],
    );
    const refused = await client.query<{ id: string }>(
      `INSERT INTO affiliate_conversions (source, source_id, click_id, link_id, partner_id,
                                          target_kind, product_id, business_id, region,
                                          amount_minor, currency, clicked_at, occurred_at,
                                          state, refusal_reason, buyer_user_id)
       VALUES ('gift', gen_random_uuid(), $1, $2, $3, 'venue', NULL, $4, 'CA', 2500, 'CAD',
               now() - interval '3 days', now() - interval '3 days', 'refused', 'too_fast', NULL)
       RETURNING id`,
      [clickId, linkId, partnerId, sellerId],
    );
    return { reversed: reversedId, refused: refused.rows[0]!.id };
  } finally {
    await client.end();
  }
}

/* ---------------------------------- payouts and ordering statements (106u) */

/**
 * A failed payout to a partner, as P106i's hourly run leaves one when the
 * partner has no Connect account (`no_payout_account`): an attributed
 * CAD 60.00 gift on a planted link, its CAD 6.00 accrual, and the payout
 * claiming it. Written directly — the run is `api-worker`'s and is gated on
 * config this machine leaves unset. Append-only rows; they stay under the
 * run's partner.
 */
export async function plantFailedPayout(partnerId: string): Promise<{
  readonly payoutId: string;
  readonly conversionId: string;
}> {
  const client = await connect();
  try {
    await client.query('BEGIN');
    const sellerId = randomUUID();
    let code = '';
    const alphabet = '23456789ABCDEFGHJKMNPQRSTVWXYZ';
    for (const byte of randomBytes(10)) code += alphabet[byte % alphabet.length];
    const link = await client.query<{ id: string }>(
      `INSERT INTO affiliate_links (partner_id, code, target_kind, target_id, business_id, label)
       VALUES ($1, $2, 'venue', $3, $3, 'planted payout') RETURNING id`,
      [partnerId, code, sellerId],
    );
    const click = await client.query<{ id: string }>(
      `INSERT INTO affiliate_clicks (link_id, partner_id, surface, clicked_at, expires_at)
       VALUES ($1, $2, 'web', now() - interval '20 days', now() + interval '10 days')
       RETURNING id`,
      [link.rows[0]!.id, partnerId],
    );
    const terms = {
      feeScheduleId: randomUUID(),
      feeType: 'pct',
      value: 1000,
      tiers: null,
      min: null,
      max: null,
      currency: 'CAD',
    };
    const conversion = await client.query<{ id: string }>(
      `INSERT INTO affiliate_conversions (source, source_id, click_id, link_id, partner_id,
                                          target_kind, product_id, business_id, region,
                                          amount_minor, currency, clicked_at, occurred_at,
                                          state, fee_terms_json, buyer_user_id)
       VALUES ('gift', gen_random_uuid(), $1, $2, $3, 'venue', NULL, $4, 'CA', 6000, 'CAD',
               now() - interval '20 days', now() - interval '19 days', 'attributed', $5, NULL)
       RETURNING id`,
      [click.rows[0]!.id, link.rows[0]!.id, partnerId, sellerId, JSON.stringify(terms)],
    );
    const conversionId = conversion.rows[0]!.id;
    const entry = await client.query<{ id: string }>(
      `INSERT INTO affiliate_commission_entries (conversion_id, partner_id, kind, amount_minor,
                                                 currency, created_at)
       VALUES ($1, $2, 'accrual', 600, 'CAD', now() - interval '19 days') RETURNING id`,
      [conversionId, partnerId],
    );
    const payout = await client.query<{ id: string }>(
      `INSERT INTO affiliate_payouts (partner_id, currency, amount_minor, status, attempts,
                                      last_error, created_at)
       VALUES ($1, 'CAD', 600, 'failed', 1, 'no_payout_account', now() - interval '1 day')
       RETURNING id`,
      [partnerId],
    );
    const payoutId = payout.rows[0]!.id;
    await client.query(
      `INSERT INTO affiliate_payout_lines (payout_id, entry_id, partner_id, kind, amount_minor,
                                           currency)
       VALUES ($1, $2, $3, 'accrual', 600, 'CAD')`,
      [payoutId, entry.rows[0]!.id, partnerId],
    );
    await client.query('COMMIT');
    return { payoutId, conversionId };
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    await client.end();
  }
}

export async function payoutRow(payoutId: string): Promise<{
  readonly status: string;
  readonly attempts: number;
  readonly lastError: string | null;
}> {
  const client = await connect();
  try {
    const found = await client.query<{
      status: string;
      attempts: number;
      last_error: string | null;
    }>(`SELECT status, attempts, last_error FROM affiliate_payouts WHERE id = $1`, [payoutId]);
    const row = found.rows[0];
    if (row === undefined) throw new Error(`No payout ${payoutId}.`);
    return { status: row.status, attempts: row.attempts, lastError: row.last_error };
  } finally {
    await client.end();
  }
}

/**
 * Referred orders a provider reported, as `OrderingService` records them
 * (ADR-132 §4): an ordering link and a referral for a made-up restaurant,
 * and per order a `pending` `order` transaction (`provider: 'internal'`, the
 * commission as `fee_amount`) with its `restaurant_orders` claim,
 * `unreconciled`. Written directly — the provider callback needs a signed
 * adapter none of which is configured here. They stay, like the ledger.
 */
export async function plantOrderingClaims(
  provider: string,
  orders: readonly {
    readonly providerOrderId: string;
    readonly subtotalMinor: number;
    readonly commissionMinor: number;
    readonly currency: string;
  }[],
): Promise<readonly { readonly providerOrderId: string; readonly transactionId: string }[]> {
  const client = await connect();
  try {
    await client.query('BEGIN');
    const businessId = randomUUID();
    const link = await client.query<{ id: string }>(
      `INSERT INTO restaurant_ordering_links (business_id, provider, mode, external_ref)
       VALUES ($1, $2, 'delivery', 'planted') RETURNING id`,
      [businessId, provider],
    );
    const referral = await client.query<{ id: string }>(
      `INSERT INTO restaurant_order_referrals (business_id, link_id, provider, mode, surface)
       VALUES ($1, $2, $3, 'delivery', 'business_page') RETURNING id`,
      [businessId, link.rows[0]!.id, provider],
    );
    const planted: { providerOrderId: string; transactionId: string }[] = [];
    for (const order of orders) {
      // oxlint-disable-next-line no-await-in-loop -- a handful of rows, in order.
      const transaction = await client.query<{ id: string }>(
        `INSERT INTO transactions (type, payee_id, amount, fee_amount, tax_amount, currency, stream,
                                   surface, provider, provider_ref, status, metadata)
         VALUES ('order', $1, $2, $3, 0, $4, 'commission_ordering', 'business_page', 'internal',
                 $5, 'pending', '{}'::jsonb)
         RETURNING id`,
        [
          businessId,
          order.subtotalMinor,
          order.commissionMinor,
          order.currency,
          `ordering:${provider}:${order.providerOrderId}`,
        ],
      );
      const transactionId = transaction.rows[0]!.id;
      // oxlint-disable-next-line no-await-in-loop
      await client.query(
        `INSERT INTO restaurant_orders (business_id, provider, provider_order_id, referral_id, mode,
                                        surface, subtotal_minor, currency, commission_minor,
                                        transaction_id, completed_at)
         VALUES ($1, $2, $3, $4, 'delivery', 'business_page', $5, $6, $7, $8, now() - interval '3 days')`,
        [
          businessId,
          provider,
          order.providerOrderId,
          referral.rows[0]!.id,
          order.subtotalMinor,
          order.currency,
          order.commissionMinor,
          transactionId,
        ],
      );
      planted.push({ providerOrderId: order.providerOrderId, transactionId });
    }
    await client.query('COMMIT');
    return planted;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    await client.end();
  }
}

/** Where each planted claim stands: its order row's reconciliation and its ledger row's status. */
export async function orderingClaimRows(
  provider: string,
): Promise<Readonly<Record<string, { readonly reconciliation: string; readonly status: string }>>> {
  const client = await connect();
  try {
    const found = await client.query<{
      provider_order_id: string;
      reconciliation: string;
      status: string;
    }>(
      `SELECT o.provider_order_id, o.reconciliation, t.status
         FROM restaurant_orders o JOIN transactions t ON t.id = o.transaction_id
        WHERE o.provider = $1`,
      [provider],
    );
    return Object.fromEntries(
      found.rows.map((row) => [
        row.provider_order_id,
        { reconciliation: row.reconciliation, status: row.status },
      ]),
    );
  } finally {
    await client.end();
  }
}

/* ------------------------------------------------- Data Licensing (P106m) */

export async function datasetRowByKey(key: string): Promise<
  | {
      readonly id: string;
      readonly status: string;
      readonly title: string;
      readonly dimensions: readonly string[];
      readonly measures: readonly string[];
      readonly k: number;
    }
  | undefined
> {
  const client = await connect();
  try {
    const found = await client.query<{
      id: string;
      status: string;
      title: string;
      dimensions: string[];
      measures: string[];
      k: number;
    }>(`SELECT id, status, title, dimensions, measures, k FROM datasets WHERE key = $1`, [key]);
    return found.rows[0];
  } finally {
    await client.end();
  }
}

export async function dataLicenceRow(id: string): Promise<{
  readonly status: string;
  readonly priceMinor: number | null;
  readonly currency: string | null;
  readonly delivery: string;
  readonly cadence: string | null;
  readonly decisionNote: string | null;
}> {
  const client = await connect();
  try {
    const found = await client.query<{
      status: string;
      price_minor: string | null;
      currency: string | null;
      delivery: string;
      cadence: string | null;
      decision_note: string | null;
    }>(
      `SELECT status, price_minor, currency, delivery, cadence, decision_note
         FROM data_licences WHERE id = $1`,
      [id],
    );
    const row = found.rows[0]!;
    return {
      status: row.status,
      priceMinor: row.price_minor === null ? null : Number(row.price_minor),
      currency: row.currency,
      delivery: row.delivery,
      cadence: row.cadence,
      decisionNote: row.decision_note,
    };
  } finally {
    await client.end();
  }
}

/**
 * A business's request for a dataset, as `POST /businesses/:id/data-licences`
 * leaves it — written directly, because requesting is TASK-106r's dashboard
 * and needs a business member holding billing; the business id is a fresh
 * uuid (the admin routes never read the listing). The row stays: licences are
 * referenced by releases and kept like `admin_audit`.
 */
export async function plantDataLicenceRequest(datasetId: string): Promise<string> {
  const client = await connect();
  try {
    const inserted = await client.query<{ id: string }>(
      `INSERT INTO data_licences (dataset_id, business_id, purpose, delivery, cadence)
       VALUES ($1, $2, 'Benchmark our ratings against the category, monthly.', 'feed', 'monthly')
       RETURNING id`,
      [datasetId, randomUUID()],
    );
    return inserted.rows[0]!.id;
  } finally {
    await client.end();
  }
}

/**
 * An **active** monthly feed accepted a week ago, with one release of two rows
 * and one JSON download by an account since erased — what the release service
 * and the dashboard's table read leave behind (both need a business member and
 * a configured `k_min`). Every row is append-only or referenced and stays.
 */
export async function plantActiveLicence(datasetId: string): Promise<{
  readonly licenceId: string;
  readonly releaseId: string;
}> {
  const client = await connect();
  try {
    const licence = await client.query<{ id: string }>(
      `INSERT INTO data_licences (dataset_id, business_id, status, purpose, delivery, cadence,
                                  starts_at, ends_at, price_minor, currency, terms,
                                  requested_at, offered_at, accepted_at)
       VALUES ($1, $2, 'active', 'Benchmark our ratings against the category, monthly.',
               'feed', 'monthly', now() - interval '7 days', now() + interval '358 days',
               90000, 'CAD', 'Internal benchmarking only; no resale, no re-identification.',
               now() - interval '9 days', now() - interval '8 days', now() - interval '7 days')
       RETURNING id`,
      [datasetId, randomUUID()],
    );
    const licenceId = licence.rows[0]!.id;
    const columns = [
      { name: 'reviewed', role: 'dimension' },
      { name: 'subjects', role: 'subjects' },
      { name: 'reviews', role: 'measure' },
    ];
    const rows = [
      ['business', 12, 30],
      ['product', 7, 9],
    ];
    const release = await client.query<{ id: string }>(
      `INSERT INTO data_releases (licence_id, dataset_id, period, k, basis, columns_json,
                                  rows_json, row_count, suppressed_cells, checksum)
       VALUES ($1, $2, to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM'), 5, 'opt_in', $3, $4, 2, 1, $5)
       RETURNING id`,
      [
        licenceId,
        datasetId,
        JSON.stringify(columns),
        JSON.stringify(rows),
        createHash('sha256').update(JSON.stringify({ columns, rows })).digest('hex'),
      ],
    );
    const releaseId = release.rows[0]!.id;
    await client.query(
      `INSERT INTO data_release_downloads (release_id, licence_id, user_id, format)
       VALUES ($1, $2, NULL, 'json')`,
      [releaseId, licenceId],
    );
    return { licenceId, releaseId };
  } finally {
    await client.end();
  }
}

/**
 * A licence's invoices as the hourly run leaves them (TASK-106t): last month
 * paid, this month failed on a declined card, the licence `past_due`. Planted
 * because the run is `api-worker`'s and charging needs Stripe; the console only
 * reads them. Invoices are referenced by the ledger's story and stay, like
 * the licence they belong to.
 */
export async function plantLicenceInvoices(licenceId: string): Promise<{
  readonly paidId: string;
  readonly failedId: string;
}> {
  const client = await connect();
  try {
    await client.query('BEGIN');
    const rows = await client.query<{ id: string; status: string }>(
      `INSERT INTO data_licence_invoices (licence_id, business_id, period, currency, price_minor,
                                          amount_minor, status, attempts, last_error, paid_at)
       SELECT l.id, l.business_id, p.period, l.currency, l.price_minor, l.price_minor,
              p.status, 1, p.last_error, p.paid_at
         FROM data_licences l
        CROSS JOIN (VALUES
          (to_char((now() - interval '1 month') AT TIME ZONE 'UTC', 'YYYY-MM'), 'paid', NULL::text,
           now() - interval '1 month'),
          (to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM'), 'failed', 'card_declined', NULL::timestamptz)
        ) AS p (period, status, last_error, paid_at)
        WHERE l.id = $1
       RETURNING id, status`,
      [licenceId],
    );
    await client.query(`UPDATE data_licences SET billing_status = 'past_due' WHERE id = $1`, [
      licenceId,
    ]);
    await client.query('COMMIT');
    const idOf = (status: string): string => {
      const found = rows.rows.find((row) => row.status === status);
      if (found === undefined) throw new Error(`No ${status} invoice was planted.`);
      return found.id;
    };
    return { paidId: idOf('paid'), failedId: idOf('failed') };
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    await client.end();
  }
}

/* --------------------------------- Syndication and email inventory (P106n) */

export async function adNetworkRowByKey(
  key: string,
): Promise<{ readonly id: string; readonly status: string; readonly name: string } | undefined> {
  const client = await connect();
  try {
    const found = await client.query<{ id: string; status: string; name: string }>(
      `SELECT id, status, name FROM ad_networks WHERE key = $1`,
      [key],
    );
    return found.rows[0];
  } finally {
    await client.end();
  }
}

/** The one slot at a template and position, if any (the place is unique). */
export async function emailSlotAt(
  position: 'top' | 'bottom',
): Promise<{ readonly id: string; readonly status: string; readonly name: string } | undefined> {
  const client = await connect();
  try {
    const found = await client.query<{ id: string; status: string; name: string }>(
      `SELECT id, status, name FROM email_ad_slots
        WHERE template_key = 'marketing.campaign' AND position = $1`,
      [position],
    );
    return found.rows[0];
  } finally {
    await client.end();
  }
}

/** Put a slot back to the name and status a spec found it with. */
export async function restoreEmailSlot(
  id: string,
  before: { readonly status: string; readonly name: string },
): Promise<void> {
  const client = await connect();
  try {
    await client.query(`UPDATE email_ad_slots SET status = $2, name = $3 WHERE id = $1`, [
      id,
      before.status,
      before.name,
    ]);
  } finally {
    await client.end();
  }
}

export async function emailBookingRow(id: string): Promise<{
  readonly status: string;
  readonly decisionNote: string | null;
}> {
  const client = await connect();
  try {
    const found = await client.query<{ status: string; decision_note: string | null }>(
      `SELECT status, decision_note FROM email_ad_bookings WHERE id = $1`,
      [id],
    );
    const row = found.rows[0]!;
    return { status: row.status, decisionNote: row.decision_note };
  } finally {
    await client.end();
  }
}

/**
 * A draft auction campaign of a made-up business, and two bookings of it in a
 * slot, `in_review`, priced at GBP 25.00 per thousand under made-up terms —
 * what a business's request leaves (TASK-106q's dashboard, which needs an
 * `ad_email` row and a member). Campaigns and bookings are never deleted (a
 * booking is append-only) and stay, named after the run.
 */
export async function plantEmailBookings(
  slotId: string,
  name: string,
): Promise<{ readonly first: string; readonly second: string; readonly campaignId: string }> {
  const client = await connect();
  try {
    const businessId = randomUUID();
    const campaign = await client.query<{ id: string }>(
      `INSERT INTO ad_campaigns
         (business_id, kind, status, name, objective, subject_type, subject_id, placements,
          targeting, bid_model, bid_minor, daily_budget_minor, currency, timezone, headline, cta)
       VALUES ($1, 'auction', 'draft', $2, 'awareness', 'business', $1, ARRAY['search'],
               '{}'::jsonb, 'cpc', 50, 1000, 'GBP', 'Europe/London', $2, 'learn_more')
       RETURNING id`,
      [businessId, name],
    );
    const campaignId = campaign.rows[0]!.id;
    const terms = JSON.stringify({
      feeScheduleId: randomUUID(),
      feeType: 'fixed',
      value: 2500,
      tiers: null,
      min: null,
      max: null,
      currency: 'GBP',
    });
    const book = async (): Promise<string> => {
      const inserted = await client.query<{ id: string }>(
        `INSERT INTO email_ad_bookings (slot_id, campaign_id, business_id, starts_on, ends_on,
                                        max_sends, currency, fee_schedule_id, fee_terms_json,
                                        price_per_thousand_minor)
         VALUES ($1, $2, $3, current_date, current_date + 6, 5000, 'GBP', $4, $5, 2500)
         RETURNING id`,
        [slotId, campaignId, businessId, randomUUID(), terms],
      );
      return inserted.rows[0]!.id;
    };
    const first = await book();
    const second = await book();
    return { first, second, campaignId };
  } finally {
    await client.end();
  }
}

/**
 * One day's counts for a slot, as the newsletter sender leaves them —
 * written for a day in 2003 that no real send reaches, so the report window
 * holds exactly this row; re-running writes the same numbers.
 */
export async function plantSlotDay(slotId: string, day: string): Promise<void> {
  const client = await connect();
  try {
    await client.query(
      `INSERT INTO email_ad_slot_daily (slot_id, day, considered, filled, suppressed_premium,
                                        capped, unfilled)
       VALUES ($1, $2, 200, 120, 50, 20, 10)
       ON CONFLICT (slot_id, day) DO UPDATE
         SET considered = 200, filled = 120, suppressed_premium = 50, capped = 20, unfilled = 10`,
      [slotId, day],
    );
  } finally {
    await client.end();
  }
}

/**
 * A network's reported day for a campaign, unpriced (no `ad_syndication_share`
 * row was in force: share 0, net = gross) — what the sync job records. Never
 * deleted (the table refuses it); keyed on the run's own network.
 */
export async function plantSyndicatedDay(input: {
  readonly networkId: string;
  readonly campaignId: string;
  readonly day: string;
}): Promise<void> {
  const client = await connect();
  try {
    await client.query(
      `INSERT INTO ad_syndication_daily (network_id, campaign_id, day, impressions, clicks,
                                         currency, gross_minor, network_share_minor, net_minor)
       VALUES ($1, $2, $3, 4000, 37, 'GBP', 1850, 0, 1850)`,
      [input.networkId, input.campaignId, input.day],
    );
  } finally {
    await client.end();
  }
}

/* ----------------------------------------- P107e · White-label Brands, MON-4 */

/** A brand's stored row by slug, as the registry holds it. */
export async function brandRowBySlug(slug: string): Promise<
  | {
      readonly id: string;
      readonly name: string;
      readonly state: string;
      readonly stateReason: string | null;
      readonly defaultCountry: string;
    }
  | undefined
> {
  const client = await connect();
  try {
    const { rows } = await client.query<{
      id: string;
      name: string;
      state: string;
      state_reason: string | null;
      default_country: string;
    }>(`SELECT id, name, state, state_reason, default_country FROM brands WHERE slug = $1`, [slug]);
    const row = rows[0];
    return row === undefined
      ? undefined
      : {
          id: row.id,
          name: row.name,
          state: row.state,
          stateReason: row.state_reason,
          defaultCountry: row.default_country,
        };
  } finally {
    await client.end();
  }
}

/** A brand's claimed domains, oldest first. */
export async function brandDomainRows(
  brandId: string,
): Promise<readonly { readonly hostname: string; readonly state: string }[]> {
  const client = await connect();
  try {
    const { rows } = await client.query<{ hostname: string; state: string }>(
      `SELECT hostname, state FROM brand_domains WHERE brand_id = $1 ORDER BY created_at`,
      [brandId],
    );
    return rows;
  } finally {
    await client.end();
  }
}

/** The value a key holds at a brand's own `brand:<slug>` scope, or `undefined` when it has none. */
export async function brandConfigValue(
  slug: string,
  key: string,
): Promise<{ readonly value: unknown } | undefined> {
  const client = await connect();
  try {
    const { rows } = await client.query<{ value_json: unknown }>(
      `SELECT value_json FROM config WHERE key = $1 AND scope = $2`,
      [key, `brand:${slug}`],
    );
    return rows[0] === undefined ? undefined : { value: rows[0].value_json };
  } finally {
    await client.end();
  }
}

/**
 * One charge on a brand's storefront, the operator's accrued share of its fee
 * and a **failed** payout claiming it (`no_payout_account`) — what the
 * `brand-rev-share` sweep and payout run (`api-worker`) would have written for
 * an operator business without a Connect account. Planted because the sweep
 * is a worker's and a real charge needs Stripe. The ledger row is GBP 26.50
 * gross with a 1.50 fee, so the revenue split shows it under the brand; every
 * row is append-only or a ledger row and is kept, keyed on the run's brand.
 */
export async function plantBrandPayout(input: {
  readonly brandId: string;
  readonly partnerId: string;
}): Promise<{ readonly payoutId: string; readonly transactionId: string }> {
  const client = await connect();
  try {
    await client.query('BEGIN');
    const charge = await client.query<{ id: string }>(
      `INSERT INTO transactions (type, amount, fee_amount, currency, stream, surface, provider,
                                 provider_ref, status, brand_id)
       VALUES ('gift', 2650, 150, 'GBP', 'gift_fee', 'home_masonry', 'stripe', $1, 'succeeded', $2)
       RETURNING id`,
      [`pi_e2e_${randomBytes(8).toString('hex')}`, input.brandId],
    );
    const transactionId = charge.rows[0]!.id;
    const entry = await client.query<{ id: string }>(
      `INSERT INTO brand_rev_share_entries (brand_id, kind, transaction_id, charge_id, basis_minor,
                                            amount_minor, currency, fee_schedule_id, partner_id,
                                            created_at)
       VALUES ($1, 'accrual', $2, $2, 150, 45, 'GBP', NULL, $3, now() - interval '20 days')
       RETURNING id`,
      [input.brandId, transactionId, input.partnerId],
    );
    const payout = await client.query<{ id: string }>(
      `INSERT INTO brand_payouts (brand_id, partner_id, currency, amount_minor, status, attempts,
                                  last_error, created_at)
       VALUES ($1, $2, 'GBP', 45, 'failed', 1, 'no_payout_account', now() - interval '1 day')
       RETURNING id`,
      [input.brandId, input.partnerId],
    );
    const payoutId = payout.rows[0]!.id;
    await client.query(
      `INSERT INTO brand_payout_lines (payout_id, entry_id, brand_id, kind, amount_minor, currency)
       VALUES ($1, $2, $3, 'accrual', 45, 'GBP')`,
      [payoutId, entry.rows[0]!.id, input.brandId],
    );
    await client.query('COMMIT');
    return { payoutId, transactionId };
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    await client.end();
  }
}

/** A brand payout's status and attempts as stored. */
export async function brandPayoutRow(payoutId: string): Promise<{
  readonly status: string;
  readonly attempts: number;
  readonly lastError: string | null;
}> {
  const client = await connect();
  try {
    const { rows } = await client.query<{
      status: string;
      attempts: number;
      last_error: string | null;
    }>(`SELECT status, attempts, last_error FROM brand_payouts WHERE id = $1`, [payoutId]);
    const row = rows[0]!;
    return { status: row.status, attempts: row.attempts, lastError: row.last_error };
  } finally {
    await client.end();
  }
}

/* ------------------------------------------------------- SDK licences (P107j) */

/**
 * A published business for an SDK licensee partner to be — one per partner,
 * because a business holds one live partner. Kept under the run's prefix like
 * the partner and licence rows that reference it.
 */
export async function plantLicenseeBusiness(prefix: string): Promise<string> {
  const client = await connect();
  try {
    const { rows } = await client.query<{ id: string }>(
      `INSERT INTO businesses (slug, name, status, timezone)
       VALUES ($1, $2, 'published', 'Europe/London') RETURNING id`,
      [prefix, `${prefix} Labs`],
    );
    return rows[0]!.id;
  } finally {
    await client.end();
  }
}

/** An SDK licence as stored, by its (run-unique) name. */
export async function sdkLicenceRowByName(name: string): Promise<
  | {
      readonly id: string;
      readonly state: string;
      readonly stateReason: string | null;
      readonly engines: readonly string[];
      readonly rateLimitPerMinute: number;
      readonly startsOn: string;
      readonly endsOn: string | null;
    }
  | undefined
> {
  const client = await connect();
  try {
    const { rows } = await client.query<{
      id: string;
      state: string;
      state_reason: string | null;
      engines: string[];
      rate_limit_per_minute: number;
      starts_on: string;
      ends_on: string | null;
    }>(
      `SELECT id, state, state_reason, engines, rate_limit_per_minute,
              to_char(starts_on, 'YYYY-MM-DD') AS starts_on,
              to_char(ends_on, 'YYYY-MM-DD') AS ends_on
         FROM sdk_licences WHERE name = $1`,
      [name],
    );
    const row = rows[0];
    return row === undefined
      ? undefined
      : {
          id: row.id,
          state: row.state,
          stateReason: row.state_reason,
          engines: row.engines,
          rateLimitPerMinute: row.rate_limit_per_minute,
          startsOn: row.starts_on,
          endsOn: row.ends_on,
        };
  } finally {
    await client.end();
  }
}

/**
 * What a licensee and the workers would have made of an active licence, which
 * no console can make: a key the licensee minted (a hash of random bytes —
 * there is no secret anywhere), last month's served calls on two days and its
 * closed rollup, and that month's licence invoice **failed** on a declined
 * card with the licence `past_due` — what `sdk-billing` writes when a charge
 * is declined. The invoice names a fee row id that is no row (nothing reads
 * it; the column has no foreign key), since pricing is not this console's.
 * Every row is kept with the licence, under the run's prefix.
 */
export async function plantSdkLicenceActivity(input: {
  readonly licenceId: string;
  readonly keyName: string;
}): Promise<{ readonly keyId: string; readonly invoiceId: string; readonly month: string }> {
  const client = await connect();
  try {
    await client.query('BEGIN');
    const key = await client.query<{ id: string }>(
      `INSERT INTO sdk_keys (licence_id, name, key_hash, prefix, allowed_cidrs)
       VALUES ($1, $2, $3, 'jsk_e2eKey', '{203.0.113.0/24}') RETURNING id`,
      [input.licenceId, input.keyName, randomBytes(32).toString('hex')],
    );
    const month = (
      await client.query<{ month: string }>(
        `SELECT to_char(date_trunc('month', now() AT TIME ZONE 'UTC') - interval '1 month',
                        'YYYY-MM') AS month`,
      )
    ).rows[0]!.month;
    await client.query(
      `INSERT INTO sdk_usage_daily (licence_id, day, engine, calls)
       VALUES ($1, ($2 || '-03')::date, 'rps', 1200),
              ($1, ($2 || '-03')::date, 'reviews', 7),
              ($1, ($2 || '-04')::date, 'rps', 34)`,
      [input.licenceId, month],
    );
    await client.query(
      `INSERT INTO sdk_usage_monthly (licence_id, month, engine, calls, status, computed_at, closed_at)
       VALUES ($1, $2, 'rps', 1234, 'closed', now(), now()),
              ($1, $2, 'reviews', 7, 'closed', now(), now())`,
      [input.licenceId, month],
    );
    const invoice = await client.query<{ id: string }>(
      `INSERT INTO sdk_invoices (licence_id, partner_id, business_id, month, kind, base, currency,
                                 fee_schedule_id, amount_minor, status, attempts, last_error)
       SELECT l.id, l.partner_id, p.business_id, $2, 'licence', 1241, 'GBP', gen_random_uuid(),
              4950, 'failed', 1, 'card_declined'
         FROM sdk_licences l JOIN partners p ON p.id = l.partner_id
        WHERE l.id = $1
       RETURNING id`,
      [input.licenceId, month],
    );
    await client.query(`UPDATE sdk_licences SET billing_status = 'past_due' WHERE id = $1`, [
      input.licenceId,
    ]);
    await client.query('COMMIT');
    return { keyId: key.rows[0]!.id, invoiceId: invoice.rows[0]!.id, month };
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    await client.end();
  }
}

/** An SDK key's status as stored. */
export async function sdkKeyRow(
  keyId: string,
): Promise<{ readonly status: string; readonly revoked: boolean }> {
  const client = await connect();
  try {
    const { rows } = await client.query<{ status: string; revoked_at: Date | null }>(
      `SELECT status, revoked_at FROM sdk_keys WHERE id = $1`,
      [keyId],
    );
    return { status: rows[0]!.status, revoked: rows[0]!.revoked_at !== null };
  } finally {
    await client.end();
  }
}

/* ------------------------------------------- session revocations (TASK-199b) */

/**
 * The `revoked_reason` of every session the account holds, oldest first;
 * `null` for a live one. TASK-199b's two-tab spec asserts no
 * `reuse_detected`: two tabs refreshing with one token revoke the family.
 */
export async function sessionRevocations(userId: string): Promise<readonly (string | null)[]> {
  const client = await connect();
  try {
    const result = await client.query<{ revoked_reason: string | null }>(
      `SELECT revoked_reason FROM user_sessions WHERE user_id = $1 ORDER BY created_at`,
      [userId],
    );
    return result.rows.map((row) => row.revoked_reason);
  } finally {
    await client.end();
  }
}

/* ------------------------------------------ TASK-244f · tournaments (TRN-2) */

/** The organizer cells a tournament needs, each the shape of its kind (P51). */
const TOURNAMENT_CELLS: readonly (readonly [string, unknown])[] = [
  ['tournament.create', true],
  ['tournament.max_entrants', { limit: 64 }],
  ['tournament.divisions_max', { limit: 4 }],
  ['tournaments.per_month', { limit: null, period: 'monthly' }],
];

const TOURNAMENT_FLAGS = ['tournaments', 'tournaments_pickleball'] as const;

/** What {@link allowTournamentOrganizer} found, so the restore puts it back. */
export interface TournamentOrganizerRestore {
  readonly flags: Readonly<Record<string, string | undefined>>;
  readonly cells: Readonly<Record<string, unknown>>;
}

/**
 * Everything a fresh database gives nobody, for one organizer (the web suite's
 * `allowTournaments`, TASK-244e): `user_type = 'organizer'` — set **before the
 * account first signs in**, because the audience is a claim on the access
 * token —, the four cells on `organizer_starter` with an admin-store
 * subscription to it, and the `tournaments` and `tournaments_pickleball` flags,
 * which ship off.
 */
export async function allowTournamentOrganizer(
  organizerUserId: string,
): Promise<TournamentOrganizerRestore> {
  const flags: Record<string, string | undefined> = {};
  for (const key of TOURNAMENT_FLAGS) {
    // oxlint-disable-next-line no-await-in-loop -- two flags, in order
    flags[key] = await flagState(key);
  }
  const cells: Record<string, unknown> = {};
  const client = await connect();
  try {
    await client.query(`UPDATE users SET user_type = 'organizer' WHERE id = $1`, [organizerUserId]);
    for (const [featureKey, value] of TOURNAMENT_CELLS) {
      // oxlint-disable-next-line no-await-in-loop -- four cells, in order
      const before = await client.query<{ value_json: unknown }>(
        `SELECT e.value_json FROM entitlements e JOIN plans p ON p.id = e.plan_id
          WHERE p.slug = 'organizer_starter' AND e.feature_key = $1`,
        [featureKey],
      );
      cells[featureKey] = before.rows[0]?.value_json ?? null;
      // oxlint-disable-next-line no-await-in-loop -- four cells, in order
      await client.query(
        `INSERT INTO entitlements (plan_id, feature_key, value_json)
         SELECT id, $1, $2::jsonb FROM plans WHERE slug = 'organizer_starter'
         ON CONFLICT (plan_id, feature_key) DO UPDATE SET value_json = EXCLUDED.value_json`,
        [featureKey, JSON.stringify(value)],
      );
    }
    await client.query(
      `INSERT INTO user_subscriptions (user_id, plan_id, status, store)
       SELECT $1, id, 'active', 'admin' FROM plans WHERE slug = 'organizer_starter'`,
      [organizerUserId],
    );
  } finally {
    await client.end();
  }
  for (const key of TOURNAMENT_FLAGS) {
    // oxlint-disable-next-line no-await-in-loop -- two flags, in order
    await enableFlag(key);
  }
  await redisDel([`entitlement:v1:${organizerUserId}`, `rbac:v1:${organizerUserId}`]);
  return { flags, cells };
}

/** Flags and cells back as {@link allowTournamentOrganizer} found them; the subscription gone. */
export async function restoreTournamentOrganizer(
  restore: TournamentOrganizerRestore,
  organizerUserId: string,
): Promise<void> {
  const client = await connect();
  try {
    for (const [featureKey, value] of Object.entries(restore.cells)) {
      // oxlint-disable-next-line no-await-in-loop -- four cells, in order
      await (value === null
        ? client.query(
            `DELETE FROM entitlements WHERE feature_key = $1
               AND plan_id IN (SELECT id FROM plans WHERE slug = 'organizer_starter')`,
            [featureKey],
          )
        : client.query(
            `UPDATE entitlements SET value_json = $2::jsonb WHERE feature_key = $1
               AND plan_id IN (SELECT id FROM plans WHERE slug = 'organizer_starter')`,
            [featureKey, JSON.stringify(value)],
          ));
    }
    await client.query(`DELETE FROM user_subscriptions WHERE user_id = $1`, [organizerUserId]);
  } finally {
    await client.end();
  }
  for (const [key, state] of Object.entries(restore.flags)) {
    // oxlint-disable-next-line no-await-in-loop -- two flags, in order
    await (state === undefined ? clearFlag(key) : restoreFlagState(key, state));
  }
  await redisDel([`entitlement:v1:${organizerUserId}`]);
}

/** Every version of a ruleset key as stored: what the console's presses wrote. */
export async function rulesetRowsByKey(key: string): Promise<
  readonly {
    readonly id: string;
    readonly version: number;
    readonly status: string;
    readonly settings: Record<string, unknown>;
  }[]
> {
  const client = await connect();
  try {
    const { rows } = await client.query<{
      id: string;
      version: number;
      status: string;
      settings: Record<string, unknown>;
    }>(
      `SELECT id, version, status, settings FROM tournament_rulesets WHERE key = $1
        ORDER BY version`,
      [key],
    );
    return rows;
  } finally {
    await client.end();
  }
}

/** A tournament's status, the ruleset it names and the settings it froze, as stored. */
export async function tournamentSnapshotOf(tournamentId: string): Promise<
  | {
      readonly status: string;
      readonly rulesetId: string;
      readonly snapshot: Record<string, unknown> | null;
    }
  | undefined
> {
  const client = await connect();
  try {
    const { rows } = await client.query<{
      status: string;
      ruleset_id: string;
      ruleset_snapshot: Record<string, unknown> | null;
    }>(`SELECT status, ruleset_id, ruleset_snapshot FROM tournaments WHERE id = $1`, [
      tournamentId,
    ]);
    const row = rows[0];
    return row === undefined
      ? undefined
      : { status: row.status, rulesetId: row.ruleset_id, snapshot: row.ruleset_snapshot };
  } finally {
    await client.end();
  }
}
