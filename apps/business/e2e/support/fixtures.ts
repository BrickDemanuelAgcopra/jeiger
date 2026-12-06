/**
 * What the browser specs need in the database before they start.
 *
 * P31/P32's fixtures adapted for the dashboard. Two rules carry over unchanged
 * and both are CLAUDE.md's:
 *
 * - **Never against a non-local database.** `databaseIsLocal` checks the
 *   hostname *and* opens a connection, and the specs skip with the exact
 *   commands rather than failing when it is not there. A criterion that
 *   silently passed without an API would be worse than one that says it did not
 *   run.
 * - **Through the real routes wherever it matters.** A claim goes through
 *   `POST /businesses/submissions` so the duplicate engine runs at intake, and
 *   the approval goes through `/admin/business-submissions/:id` so the grant and
 *   the `owner_user_id` are written by the code that is supposed to write them.
 *   SQL is used only for the two things a link in an email would otherwise be
 *   needed for — verifying an address and verifying a submission — because
 *   reading `notification_log` is two systems away from what these specs assert.
 *
 * ## The display name is the handle
 *
 * An account's address is encrypted behind a keyed blind index, so a fixture
 * cannot look one up by email. `freshAccount` therefore builds a display name
 * from the **whole** unique suffix — P32 used six characters of a base-36
 * millisecond clock, which changes every 1.3 seconds, and two accounts seeded in
 * one second shared it. `onlyAccountNamed` refuses an ambiguous match rather
 * than taking the first row.
 */

import { createHash, createHmac, createPrivateKey, randomBytes, sign } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { setTimeout as wait } from 'node:timers/promises';
import { Redis } from 'ioredis';
import { Client, type ClientConfig } from 'pg';
import { test, type Cookie } from '@playwright/test';

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '0.0.0.0', 'postgres', 'db']);

const API_URL = process.env['NEXT_PUBLIC_API_URL'] ?? 'http://localhost:3001';
const API_BASE = `${API_URL}/api/v1`;

export const STACK_REQUIRED =
  'These specs need the local stack and a running API. Start them with:\n' +
  '  pnpm infra:up\n' +
  '  pnpm --filter api db:migrate && pnpm --filter api db:seed\n' +
  '  pnpm --filter api start\n' +
  'and set DATABASE_URL (see apps/api/.env.example).';

export interface Account {
  readonly userId: string;
  readonly email: string;
  readonly password: string;
  readonly displayName: string;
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

export function freshAccount(prefix: string): {
  email: string;
  password: string;
  displayName: string;
} {
  const unique = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
  return {
    email: `${prefix}-${unique}@example.test`,
    password: `Jeiger-P33-${unique}-Aa1!`,
    displayName: `${prefix} ${unique}`,
  };
}

/** A registered, verified account with no role anywhere. */
/**
 * A `POST /auth/*` that waits out the `auth` throttle bucket instead of failing.
 *
 * The bucket is twenty a minute per api-core (P83d), and a whole suite run in
 * one go — CI, one job per app (TASK-108g) — registers and signs in more than
 * that. The API answers a 429 with how long the block lasts
 * (`Retry-After`, seconds — unsuffixed, because the one registered throttler
 * is `default` and the `auth` bucket only overrides its numbers), so this waits
 * that long, extends the running
 * test's or hook's timeout by the same amount, and asks again: three attempts
 * at most, after which the 429 reaches the caller as before. The bucket itself
 * is a security control and stays as it is.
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
    await new Promise((resolve) => setTimeout(resolve, waitMs));
  }
}

export async function seedAccount(prefix: string): Promise<Account> {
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
    /*
     * Verified by SQL, because `POST /auth/login` refuses an unverified account
     * and redeeming the link would mean reading it out of `notification_log`.
     */
    await client.query(`UPDATE users SET email_verified_at = now() WHERE id = $1`, [userId]);
  } finally {
    await client.end();
  }

  return { ...account, userId };
}

/** The same, plus one internal role — for the operator who approves a claim. */
export async function seedStaff(prefix: string, role: string): Promise<Account> {
  const account = await seedAccount(prefix);

  const client = await connect();
  try {
    // `roles` is upserted from the catalogue on every deploy, so the row is
    // already there and this only references it.
    await client.query(
      `INSERT INTO user_roles (user_id, role_id, scope_id)
       SELECT $1, id, NULL FROM roles WHERE key = $2`,
      [account.userId, role],
    );
  } finally {
    await client.end();
  }

  await redisDel([`rbac:v1:${account.userId}`]);
  return account;
}

/** Grant a business-scoped role. How the Billing Only spec gets its subject. */
export async function grantBusinessRole(options: {
  readonly userId: string;
  readonly businessId: string;
  readonly role: string;
}): Promise<void> {
  const client = await connect();
  try {
    await client.query(
      `INSERT INTO user_roles (user_id, role_id, scope_id)
       SELECT $1, id, $2 FROM roles WHERE key = $3`,
      [options.userId, options.businessId, options.role],
    );
  } finally {
    await client.end();
  }

  await redisDel([`rbac:v1:${options.userId}`]);
}

/** A business category, so a listing has something to be filed under. */
export async function seedCategory(slug: string): Promise<{ id: string }> {
  const client = await connect();
  try {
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
 * A published, unclaimed listing — the thing the claim spec claims.
 *
 * By SQL rather than through the `add` queue, because the spec is about the
 * *claim* and an `add` would need its own approval first. The pin is a real
 * London coordinate: `validateBusinessCoordinates` refuses `(0, 0)`.
 */
export async function seedUnclaimedBusiness(options: {
  readonly name: string;
  readonly slug: string;
  readonly categoryId: string;
}): Promise<{ id: string }> {
  const client = await connect();
  try {
    const inserted = await client.query<{ id: string }>(
      `INSERT INTO businesses (name, slug, status, address_json, geom, timezone)
       VALUES ($1, $2, 'published',
               '{"line1":"1 High Street","locality":"London","country":"GB"}'::jsonb,
               ST_SetSRID(ST_MakePoint(-0.0785, 51.5265), 4326),
               'Europe/London')
       RETURNING id`,
      [options.name, options.slug],
    );
    const id = inserted.rows[0]?.id;
    if (id === undefined) throw new Error(`Could not seed business ${options.slug}`);

    await client.query(
      `INSERT INTO business_categories (business_id, category_id, is_primary)
       VALUES ($1, $2, true)`,
      [id, options.categoryId],
    );
    return { id };
  } finally {
    await client.end();
  }
}

/**
 * Grant a capability on an audience's **default** plan, and bust the cache.
 *
 * `entitlements` ships empty — `insertPlanDefaults` seeds the fourteen plans
 * and not one cell of the matrix, because feature map §29's mapping is a
 * product decision rather than a default. So on a fresh database *every*
 * `@Requires()` denies with `reason: 'plan'`, which is the pipeline working and
 * is also why the venue half of the first criterion needs this.
 *
 * The default plan is the audience's free tier, held without a subscription —
 * which is what a business that has just claimed a listing has.
 */
export async function grantEntitlementOnDefaultPlan(options: {
  readonly audience: string;
  readonly featureKey: string;
  /** `true` for a boolean key; a number for a `limit`. */
  readonly value: unknown;
  readonly userId: string;
}): Promise<void> {
  const client = await connect();
  try {
    await client.query(
      `INSERT INTO entitlements (plan_id, feature_key, value_json)
       SELECT id, $2, $3::jsonb FROM plans WHERE audience = $1 AND is_default
       ON CONFLICT (plan_id, feature_key) DO UPDATE SET value_json = EXCLUDED.value_json`,
      [options.audience, options.featureKey, JSON.stringify(options.value)],
    );
  } finally {
    await client.end();
  }

  /*
   * `EntitlementMatrixService` caches the whole resolved matrix per account and
   * its own `del` **is** the invalidation. A fixture that wrote rows and walked
   * away would leave the spec's first call answering from a snapshot taken
   * before the grant existed — a failure that passes on a re-run, which is the
   * kind this suite must not have.
   */
  await redisDel([`entitlement:v1:${options.userId}`]);
}

/*
 * There is deliberately no "make this category venue-eligible" fixture.
 *
 * `category_feature_eligibility` ships empty and `evaluateCategoryEligibility`
 * returns **eligible** when no rule names a key — so every category is already
 * venue-capable on a fresh database. Writing an `enabled` row for one category
 * would make the key *governed*, and `evaluateCategoryEligibility`'s third
 * semantic then refuses a caller with no category at all. The first draft of
 * this file did exactly that, and it turned a passing venue write into a
 * `reason: 'mode'` denial — the registry working correctly against a fixture
 * that had misunderstood it.
 */

/** Remove the accounts and listings a run created, by name prefix. */
export async function cleanUp(prefix: string): Promise<void> {
  const client = await connect();
  try {
    await client.query(`DELETE FROM businesses WHERE name LIKE $1`, [`${prefix}%`]);
    /*
     * `ON DELETE CASCADE` carries sessions, tokens, credentials and grants.
     * `admin_audit` rows are **not** removed and must not be: the table is
     * append-only by database trigger, so a fixture that tried would fail — and
     * a suite able to delete audit rows would be the one thing this platform's
     * audit log must not have.
     */
    await client.query(`DELETE FROM users WHERE display_name LIKE $1`, [`${prefix}%`]);
    await client.query(`DELETE FROM categories WHERE slug LIKE $1`, [`${prefix}%`]);
  } finally {
    await client.end();
  }
}

/* ------------------------------------------------------------- API access */

const tokens = new Map<string, string>();

/**
 * Reuse the access token a browser sign-in already holds (the dashboard's
 * `jgb_at` cookie is the API's bearer token), so an account that signed in
 * through the page costs no second `POST /auth/login`. A spec with many
 * accounts otherwise spends two of the auth bucket's twenty a minute on each,
 * and the specs after it fail with 429s (TASK-093d's role sweep did).
 */
export function rememberAccessToken(account: Account, cookies: readonly Cookie[]): void {
  const token = cookies.find((cookie) => cookie.name === 'jgb_at')?.value;
  if (token !== undefined && token.length > 0) tokens.set(account.email, token);
}

/**
 * One access token per account, per run.
 *
 * `POST /auth/login` is in the `auth` throttle bucket — twenty a minute per
 * address — and each attempt costs an Argon2id hash. Signing in inside a poll
 * trips that within seconds and fails the spec with a 429 that looks like a
 * broken login. Caching is safe: an access token carries identity and
 * deliberately nothing that goes stale.
 */
export async function accessTokenFor(account: Account): Promise<string> {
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

/** A call to the API as one account. */
export async function apiAs(
  account: Account,
  path: string,
  init: { method?: string; body?: unknown; idempotencyKey?: string } = {},
): Promise<Response> {
  const token = await accessTokenFor(account);
  const headers: Record<string, string> = { Authorization: `Bearer ${token}` };
  if (init.body !== undefined) headers['Content-Type'] = 'application/json';
  if (init.idempotencyKey !== undefined) headers['Idempotency-Key'] = init.idempotencyKey;

  return fetch(`${API_BASE}${path}`, {
    method: init.method ?? 'GET',
    headers,
    ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
    signal: AbortSignal.timeout(60_000),
  });
}

/**
 * A call with **no** session at all.
 *
 * The half of the first criterion that matters: "it saved" and "a visitor can
 * see it" are different facts, and only an unauthenticated read proves the
 * second.
 */
export async function apiPublic(path: string): Promise<Response> {
  return fetch(`${API_BASE}${path}`, { signal: AbortSignal.timeout(30_000) });
}

/**
 * Drop the masonry's cached ordering.
 *
 * `MasonryService` caches a page's order in Redis under `masonry_order:*` for
 * the life of the seed window, so a product published a moment ago would not
 * appear until the entry expired. That is correct in production — the feed is
 * deliberately stable within a window — and it is exactly what would make the
 * first acceptance criterion fail on a fast machine and pass on a slow one.
 */
export async function bustMasonryOrder(): Promise<void> {
  const url = process.env['REDIS_URL'];
  if (url === undefined || url.length === 0) return;

  const redis = new Redis(url, { maxRetriesPerRequest: 1, lazyConnect: true });
  try {
    await redis.connect();
    /*
     * `SCAN` rather than `KEYS`: this runs against a developer's own Redis and
     * `KEYS` on a large one blocks the server. The loop is sequential by
     * definition — each cursor comes from the previous reply — which is the
     * case `no-await-in-loop` cannot apply to.
     */
    // oxlint-disable-next-line no-await-in-loop -- the cursor is the previous reply
    for (let cursor = '0'; ;) {
      // eslint-disable-next-line no-await-in-loop -- see above
      const [next, keys] = await redis.scan(cursor, 'MATCH', 'masonry_order:*', 'COUNT', 200);
      // eslint-disable-next-line no-await-in-loop -- see above
      if (keys.length > 0) await redis.del(...keys);
      if (next === '0') break;
      cursor = next;
    }
  } catch {
    // The spec polls, so an un-bustable cache means it waits rather than fails.
  } finally {
    redis.disconnect();
  }
}

/**
 * Turn a feature flag on for the run, and put it back afterwards.
 *
 * `feature_flags` rows are seeded **off** — `insertFlagDefaults` does that
 * deliberately, so a new capability ships dark — and `masonry_home_v2` is the
 * one the consumer feed is behind. `GET /feed/masonry` answers
 * `403 { reason: 'flag' }` until an administrator enables it, which is the
 * pipeline working; the first acceptance criterion needs it on, so the fixture
 * does what the Super Admin console's toggle does.
 *
 * `FlagsService` caches per key, and its own `del` is the invalidation.
 */
export async function setFlagState(key: string, state: 'enabled' | 'disabled'): Promise<string> {
  const client = await connect();
  let previous = 'disabled';
  try {
    // The state this spec found, returned so `afterAll` can restore THAT rather
    // than the shipped default.
    //
    // The difference is invisible on a developer's database, where every flag is
    // `disabled` anyway. It is not invisible on an environment where a rollout
    // has been completed: P41b drove `masonry_home_v2` to `enabled` and then ran
    // this suite, which put it back to `disabled` — silently un-rolling-out the
    // home feed, with the release's own evidence still saying it was live.
    // A CTE, because a bare `RETURNING (SELECT … FROM feature_flags …)` re-reads
    // the row the UPDATE just wrote and hands back the NEW state — which would
    // make the restore a no-op that looks correct. The CTE is evaluated against
    // the statement's snapshot, so `prev` holds what was there before.
    const rows = await client.query<{ state: string | null }>(
      `WITH prev AS (SELECT state FROM feature_flags WHERE key = $1)
       UPDATE feature_flags SET state = $2 WHERE key = $1
       RETURNING (SELECT state FROM prev) AS state`,
      [key, state],
    );
    previous = rows.rows[0]?.state ?? 'disabled';
  } finally {
    await client.end();
  }

  await redisDel([`flags:v1:${key}`]);
  return previous;
}

/**
 * One published question about a listing (P83d · `QA-1`).
 *
 * Written straight to the table, because this spec's subject is **answering**
 * one and getting it there through a second registration and the consumer form
 * would be somebody else's criterion. `author_id` is null: an anonymous author
 * is a row the screen must still render, and it is also what an erasure leaves
 * behind.
 */
export async function seedQuestion(
  businessId: string,
  body: string,
): Promise<{ readonly id: string; readonly body: string }> {
  const client = await connect();
  try {
    const { rows } = await client.query<{ id: string }>(
      `INSERT INTO business_questions (business_id, author_id, body, status)
       VALUES ($1, NULL, $2, 'published')
       RETURNING id`,
      [businessId, body],
    );
    return { id: rows[0]?.id ?? '', body };
  } finally {
    await client.end();
  }
}

/**
 * A one-pixel PNG, for a spec that needs a product to have a photo.
 *
 * Real bytes, because the pipeline reads the **magic bytes** rather than the
 * filename — a text file renamed `.png` is refused, which is the point. Driven
 * through the dashboard's own file input with `setInputFiles`, so the upload
 * path under test is the one that ships.
 *
 * A product needs one: the masonry query is `array_length(images, 1) >= 1`, so
 * a product with no photo is a product the feed never shows.
 */
export const ONE_PIXEL_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

/* ------------------------------------------------------------------- claim */

/**
 * A claim, submitted and approved — the first half of the first criterion.
 *
 * Both steps through the real routes: the submission so the duplicate engine
 * runs at intake, the decision so the `business.owner` grant and
 * `owner_user_id` are written in the transaction that is supposed to write
 * them. Only the email verification is SQL, because the token exists in an
 * email and nowhere else by design.
 */
export async function claimAndApprove(options: {
  readonly claimant: Account;
  readonly operator: Account;
  readonly businessId: string;
}): Promise<void> {
  const submitted = await apiAs(options.claimant, '/businesses/submissions', {
    method: 'POST',
    idempotencyKey: `p33-claim-${Date.now().toString(36)}`,
    body: {
      kind: 'claim',
      payload: {
        businessId: options.businessId,
        contactEmail: options.claimant.email,
        evidenceMediaIds: [],
        statement: 'This is our shop.',
      },
    },
  });
  if (!submitted.ok) {
    throw new Error(`Claim refused: ${submitted.status} ${await submitted.text()}`);
  }
  const submission = (await submitted.json()) as { id: string };

  const client = await connect();
  try {
    await client.query(`UPDATE business_submissions SET email_verified_at = now() WHERE id = $1`, [
      submission.id,
    ]);
  } finally {
    await client.end();
  }

  const decided = await apiAs(
    options.operator,
    `/admin/business-submissions/${submission.id}/decision`,
    { method: 'POST', body: { status: 'approved' } },
  );
  if (!decided.ok) {
    throw new Error(`Approval refused: ${decided.status} ${await decided.text()}`);
  }

  // The grant is new, and `RbacService` caches for sixty seconds.
  await redisDel([`rbac:v1:${options.claimant.userId}`]);
}

/* ------------------------------------------------------------- restaurants */

/**
 * Everything a restaurant needs before it can take a booking (P81b; TASK-198b).
 *
 * Written the way an administrator would and all recorded:
 *
 * - **`reservations` and `kiosk` on the business audience's default plan.**
 *   `entitlements` ships empty by design, so on a fresh database every
 *   `@Requires()` denies with `reason: 'plan'` — the pipeline working.
 * - **The `restaurant` flag on.** Every flag ships off (`FLAG-1`), and this one
 *   gates both capabilities, so without it `can()` refuses at step 1 and the
 *   guest's routes answer `disabled`.
 * - **`business_plan_holder` on** (ADR-176). The owner's account stays
 *   `consumer`, as registration made it: on a business route a business key
 *   reads the listing owner's plans with the business audience, so the
 *   business default plan applies with no promotion. Until TASK-198b this
 *   fixture promoted the account to `user_type = 'business'` by hand (PRD §12
 *   q543), which nothing in the product does.
 *
 * Returns both flags' previous states so the spec can put them back with
 * `restoreRestaurant` — a flag left on would silently change what the next
 * suite sees.
 */
export interface RestaurantFlags {
  readonly restaurant: string;
  readonly planHolder: string;
}

export async function openRestaurant(userId: string): Promise<RestaurantFlags> {
  for (const featureKey of ['reservations', 'kiosk']) {
    // oxlint-disable-next-line no-await-in-loop -- two writes, in order.
    await grantEntitlementOnDefaultPlan({
      audience: 'business',
      featureKey,
      value: true,
      userId,
    });
  }
  return {
    restaurant: await setFlagState('restaurant', 'enabled'),
    planHolder: await setFlagState('business_plan_holder', 'enabled'),
  };
}

/** Both flags back where `openRestaurant` found them. */
export async function restoreRestaurant(previous: RestaurantFlags): Promise<void> {
  await setFlagState('restaurant', previous.restaurant === 'enabled' ? 'enabled' : 'disabled');
  await setFlagState(
    'business_plan_holder',
    previous.planHolder === 'enabled' ? 'enabled' : 'disabled',
  );
}

/**
 * A business account whose plan carries §25's page upgrades (P82b).
 *
 * The same three things a fresh database gives nobody, written the way an
 * administrator would and recorded rather than papered over:
 *
 * - **`user_type = 'business'`.** `branding` and `portfolio` are
 *   business-audience cells, and PDD §6 step 4 resolves plans by `userType`, so
 *   an unpromoted owner is refused `plan` whatever the plan says — PRD §12
 *   q543, the account half of q216.
 * - **the entitlement cells**, on the default plan.
 * - **the flags**, which ship off as CLAUDE.md requires. `business_posts` is
 *   the one nothing read until P82b wired `BusinessPostService.flagOn`, so a
 *   spec that forgot it would have passed while proving nothing about the gate.
 *
 * Returns each flag's previous state so `afterAll` can put it back: a flag left
 * on silently changes what the next suite sees.
 */
export async function allowPageUpgrades(
  userId: string,
  featureKeys: readonly string[] = ['branding', 'portfolio'],
): Promise<Readonly<Record<string, string>>> {
  const client = await connect();
  try {
    await client.query(`UPDATE users SET user_type = 'business' WHERE id = $1`, [userId]);
  } finally {
    await client.end();
  }

  for (const featureKey of featureKeys) {
    // oxlint-disable-next-line no-await-in-loop -- a short list, written in order.
    await grantEntitlementOnDefaultPlan({
      audience: 'business',
      featureKey,
      value: true,
      userId,
    });
  }

  const previous: Record<string, string> = {};
  for (const flag of ['page_upgrades', 'business_posts', 'portfolio']) {
    // oxlint-disable-next-line no-await-in-loop -- three writes, in order.
    previous[flag] = await setFlagState(flag, 'enabled');
  }
  return previous;
}

/** Put the flags `allowPageUpgrades` moved back where it found them. */
export async function restorePageUpgrades(
  previous: Readonly<Record<string, string>>,
): Promise<void> {
  for (const [flag, state] of Object.entries(previous)) {
    // oxlint-disable-next-line no-await-in-loop -- three writes, in order.
    await setFlagState(flag, state === 'enabled' ? 'enabled' : 'disabled');
  }
}

/** The ids of a listing's approved photos, for the pickers a page editor draws. */
export async function photoIdsOf(businessId: string): Promise<readonly string[]> {
  const client = await connect();
  try {
    const rows = await client.query<{ id: string }>(
      `SELECT id FROM media
        WHERE owner_type = 'business' AND owner_id = $1 AND kind = 'image'
        ORDER BY position, created_at`,
      [businessId],
    );
    return rows.rows.map((row) => row.id);
  } finally {
    await client.end();
  }
}

/* ------------------------------------------------------------------ groups */

/**
 * An **organizer** account that may create groups (P51).
 *
 * Two things a fresh database will not give anybody, both written the way an
 * administrator would write them, and both recorded rather than papered over:
 *
 * - **`user_type = 'organizer'`.** Registration makes every account a
 *   consumer, and `groups.max` is organizer-audience — PDD §6 step 4 resolves
 *   plans by `userType`, so a consumer is refused with reason `plan` whatever
 *   the matrix says. No self-serve path to an organizer account exists yet
 *   (PRD §12). Set before the first sign-in, so the token and every principal
 *   read after it carry it.
 * - **A subscription to `organizer_starter` granting `groups.max`.** There is no
 *   default organizer plan (q219) and `entitlements` ships empty, so the fixture
 *   grants the key on the Starter tier and gives the account an admin-store
 *   subscription to it — what an operator comping a plan does.
 */
export async function seedOrganizer(prefix: string, groupsMax = 5): Promise<Account> {
  const account = await seedAccount(prefix);

  const client = await connect();
  try {
    await client.query(`UPDATE users SET user_type = 'organizer' WHERE id = $1`, [account.userId]);
    await client.query(
      `INSERT INTO entitlements (plan_id, feature_key, value_json)
       SELECT id, 'groups.max', $1::jsonb FROM plans WHERE slug = 'organizer_starter'
       ON CONFLICT (plan_id, feature_key) DO UPDATE SET value_json = EXCLUDED.value_json`,
      [JSON.stringify({ limit: groupsMax })],
    );
    await client.query(
      `INSERT INTO user_subscriptions (user_id, plan_id, status, store)
       SELECT $1, id, 'active', 'admin' FROM plans WHERE slug = 'organizer_starter'`,
      [account.userId],
    );
  } finally {
    await client.end();
  }

  await redisDel([`entitlement:v1:${account.userId}`, `rbac:v1:${account.userId}`]);
  return account;
}

/** The group a spec created, by the slug it chose. */
export async function groupIdBySlug(slug: string): Promise<string | undefined> {
  const client = await connect();
  try {
    const found = await client.query<{ id: string }>(`SELECT id FROM groups WHERE slug = $1`, [
      slug,
    ]);
    return found.rows[0]?.id;
  } finally {
    await client.end();
  }
}

/**
 * Remove the groups a run created, by name prefix, and the organizer
 * subscriptions of its accounts.
 *
 * The discussion tables carry a group id with no foreign key (erasure deletes
 * PostgreSQL last, ADR-058), so they are cleared by id first; memberships and
 * questions cascade. `admin_audit` keeps its rows, by trigger and by design.
 */
export async function cleanUpGroups(prefix: string): Promise<void> {
  const client = await connect();
  try {
    const groups = await client.query<{ id: string }>(`SELECT id FROM groups WHERE name LIKE $1`, [
      `${prefix}%`,
    ]);
    const ids = groups.rows.map((row) => row.id);
    if (ids.length > 0) {
      for (const table of [
        'group_discussion_reports',
        'group_discussion_replies',
        'group_discussions',
        'group_statistics',
      ]) {
        // oxlint-disable-next-line no-await-in-loop -- four statements, in order
        await client
          .query(`DELETE FROM ${table} WHERE group_id = ANY($1::uuid[])`, [ids])
          .catch(() => undefined);
      }
      await client.query(`DELETE FROM user_roles WHERE scope_id = ANY($1::uuid[])`, [ids]);
      await client.query(`DELETE FROM groups WHERE id = ANY($1::uuid[])`, [ids]);
    }
    await client.query(
      `DELETE FROM user_subscriptions
        WHERE user_id IN (SELECT id FROM users WHERE display_name LIKE $1)`,
      [`${prefix}%`],
    );
  } finally {
    await client.end();
  }
}

/* ---------------------------------------------------- P54 · venue bookings */

/**
 * Make a listing a bookable venue, with a capacity (`BIZ-4`).
 *
 * By SQL rather than through `PUT /businesses/:id/venue`, because that route
 * carries `@Requires('venue.book')` and the spec's subject is what happens
 * *after* a venue exists — the request, the decision and the notification. The
 * plan cell granting `venue.book` is seeded separately, because the venue's
 * **decisions** do go through the gated routes and have to pass them.
 */
export async function makeVenue(businessId: string, capacity: number): Promise<void> {
  const client = await connect();
  try {
    await client.query(
      `UPDATE businesses SET venue_capable = true, venue_capacity = $2 WHERE id = $1`,
      [businessId, capacity],
    );
  } finally {
    await client.end();
  }
}

/**
 * Everything a consumer needs to create, send and confirm a Date Event with a
 * venue on a fresh database.
 *
 * `entitlements` ships empty, so on a fresh database every `@Requires()` denies
 * with `reason: 'plan'` — that is the pipeline working (PRD §12 q219's
 * reasoning, and the P33 fixtures' note). `date_events` ships off, and Date
 * Mode is `profiles.dating_enabled`, whose own precondition (a verified phone)
 * is `AUTH-5`'s subject and not this spec's.
 */
export async function allowDateEvents(userId: string): Promise<string> {
  const client = await connect();
  try {
    for (const [featureKey, value] of [
      ['event.create.date', true],
      ['event.create.meetup', true],
      ['events.per_month', { limit: null, period: 'monthly' }],
    ] as const) {
      // oxlint-disable-next-line no-await-in-loop -- three statements, in order
      await client.query(
        `INSERT INTO entitlements (plan_id, feature_key, value_json)
         SELECT id, $1, $2::jsonb FROM plans WHERE audience = 'consumer' AND is_default
         ON CONFLICT (plan_id, feature_key) DO UPDATE SET value_json = EXCLUDED.value_json`,
        [featureKey, JSON.stringify(value)],
      );
    }
    await client.query(
      `INSERT INTO profiles (user_id, dating_enabled) VALUES ($1, true)
       ON CONFLICT (user_id) DO UPDATE SET dating_enabled = true`,
      [userId],
    );
  } finally {
    await client.end();
  }

  // Returns the state it found, so a caller's `afterAll` can restore *that*.
  const previous = await setFlagState('date_events', 'enabled');
  await redisDel([`entitlement:v1:${userId}`]);
  return previous;
}

/**
 * The invitation link, as receiving the email would give it.
 *
 * The API mints it at send and keeps only its SHA-256, so the plaintext exists
 * in the message and nowhere else. This does what opening that message
 * achieves: a token of the shape `mintInvitationToken` produces (32 random
 * bytes, base64url), its hash on the participant's row, the spent marker
 * cleared. P46 tests the delivery; this spec is about what the venue does after
 * the event is confirmed.
 */
export async function plantInvitationLink(
  eventId: string,
  participantName: string,
): Promise<{ readonly participantId: string; readonly token: string }> {
  const token = randomBytes(32).toString('base64url');
  const hash = createHash('sha256').update(token, 'utf8').digest('hex');
  const client = await connect();
  try {
    const { rows } = await client.query<{ id: string }>(
      `UPDATE event_participants
          SET invite_token_hash = $3, invite_token_used_at = NULL
        WHERE event_id = $1 AND name = $2
        RETURNING id`,
      [eventId, participantName, hash],
    );
    const participantId = rows[0]?.id;
    if (participantId === undefined) {
      throw new Error(`No participant named ${participantName} on ${eventId}`);
    }
    return { participantId, token };
  } finally {
    await client.end();
  }
}

/** The venue booking rows for a business, newest first — what the API read should agree with. */
export async function venueBookingRows(
  businessId: string,
): Promise<{ id: string; status: string; capacity_blocked: boolean }[]> {
  const client = await connect();
  try {
    const { rows } = await client.query<{
      id: string;
      status: string;
      capacity_blocked: boolean;
    }>(
      `SELECT id, status, capacity_blocked FROM venue_bookings
        WHERE business_id = $1 ORDER BY created_at DESC`,
      [businessId],
    );
    return rows;
  } finally {
    await client.end();
  }
}

/** Remove the events, bookings and threads a run created. */
export async function cleanUpVenueBookings(prefix: string): Promise<void> {
  const client = await connect();
  try {
    const { rows } = await client.query<{ id: string }>(
      `SELECT id FROM events WHERE title LIKE $1`,
      [`${prefix}%`],
    );
    const ids = rows.map((row) => row.id);
    if (ids.length > 0) {
      await client.query(`DELETE FROM venue_bookings WHERE event_id = ANY($1::uuid[])`, [ids]);
      await client.query(`DELETE FROM venue_theme_notices WHERE event_id = ANY($1::uuid[])`, [ids]);
      await client
        .query(`DELETE FROM conversations WHERE subject_id = ANY($1::uuid[])`, [ids])
        .catch(() => undefined);
      await client.query(`DELETE FROM events WHERE id = ANY($1::uuid[])`, [ids]);
    }
  } finally {
    await client.end();
  }
}

/* ------------------------------------------------------------------ plumbing */

/* ------------------------------------------------------------------- gifts */

/** Crockford base32, the redeem code's alphabet (`@jeiger/contracts` `REDEEM_CODE_ALPHABET`). */
const CODE_ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

/**
 * An **active** gift for one of this business's products, with a code the spec
 * knows (P76).
 *
 * The purchase is the API's subject (`gifts.integration.test.ts`, against a
 * real signature); this spec is about the counter. So it plants what a paid
 * checkout leaves: a succeeded `gift` charge, and the gift pointing at it with
 * the SHA-256 of a 12-character Crockford code — the only form of a code the
 * database ever holds. The code is random per run, so two runs never collide
 * on `gifts_redeem_code_unique`.
 *
 * Gifts and their transitions are a financial record with an append-only log,
 * so a run's rows are left behind rather than deleted; they belong to a
 * business whose slug carries the run's prefix.
 */
export async function plantGift(options: {
  readonly businessId: string;
  readonly productName: string;
  readonly businessName: string;
}): Promise<{ readonly giftId: string; readonly code: string }> {
  const bytes = randomBytes(12);
  const code = Array.from(bytes, (byte) => CODE_ALPHABET[byte % 32]).join('');
  const hash = createHash('sha256').update(code, 'utf8').digest('hex');
  const client = await connect();
  try {
    const { rows: charge } = await client.query<{ id: string }>(
      `INSERT INTO transactions (type, payee_id, amount, fee_amount, currency, stream, surface,
                                 provider, provider_ref, status)
       VALUES ('gift', $1, 2650, 150, 'GBP', 'gift_fee', 'home_masonry', 'stripe', $2, 'succeeded')
       RETURNING id`,
      [options.businessId, `pi_e2e_${code}`],
    );
    const { rows } = await client.query<{ id: string }>(
      `INSERT INTO gifts (product_id, business_id, product_name, business_name, recipient_kind,
                          recipient_email_encrypted, recipient_email_index, currency, region,
                          price_amount, gift_fee_amount, commission_amount, status,
                          redeem_code_hash, code_issued_at, expires_at, transaction_id, activated_at)
       VALUES (gen_random_uuid(), $1, $2, $3, 'email', decode('00', 'hex'), $4, 'GBP', 'GB',
               2500, 150, 250, 'active', $5, now(), now() + interval '30 days', $6, now())
       RETURNING id`,
      [
        options.businessId,
        options.productName,
        options.businessName,
        `e2e-${code}`,
        hash,
        charge[0]?.id,
      ],
    );
    return { giftId: rows[0]?.id ?? '', code };
  } finally {
    await client.end();
  }
}

/**
 * A cost-share settlement **paid out** to this business (P77) — for Money: one
 * 100% share paid (£60.00), and the payout's ledger row as the transfer leaves
 * it — gross £60.00, £6.00 commission, so £54.00 reached the venue. The event
 * id is random, so the page reads "Untitled event". Left behind after the run:
 * a settlement's history is append-only.
 */
export async function plantPaidOutSettlement(businessId: string): Promise<string> {
  const ref = randomBytes(8).toString('hex');
  const client = await connect();
  try {
    const { rows: charge } = await client.query<{ id: string }>(
      `INSERT INTO transactions (type, payee_id, amount, fee_amount, currency, stream, surface,
                                 provider, provider_ref, status)
       VALUES ('settlement', $1, 6000, 0, 'GBP', 'commission_costshare', 'event', 'stripe', $2,
               'succeeded')
       RETURNING id`,
      [businessId, `pi_e2e_${ref}`],
    );
    const { rows: payout } = await client.query<{ id: string }>(
      `INSERT INTO transactions (type, payee_id, amount, fee_amount, currency, stream, surface,
                                 provider, provider_ref, status)
       VALUES ('payout', $1, 6000, 600, 'GBP', 'commission_venue_booking', 'system', 'stripe', $2,
               'succeeded')
       RETURNING id`,
      [businessId, `tr_e2e_${ref}`],
    );
    const { rows } = await client.query<{ id: string }>(
      `INSERT INTO settlements (event_id, event_type, venue_business_id, region, currency,
                                total_amount, stream, charge_policy, confirmed_at, charge_due_at,
                                payout_due_at, status, payout_status, payout_transaction_id,
                                paid_out_at, closed_at)
       VALUES (gen_random_uuid(), 'meetup', $1, 'GB', 'GBP', 6000, 'commission_costshare',
               'on_confirm', now() - interval '3 days', now() - interval '3 days',
               now() - interval '1 day', 'paid_out', 'paid', $2, now() - interval '1 day',
               now() - interval '1 day')
       RETURNING id`,
      [businessId, payout[0]?.id],
    );
    const id = rows[0]?.id ?? '';
    await client.query(
      `INSERT INTO settlement_charges (settlement_id, party, participant_id, share_pct, amount,
                                       status, transaction_id, paid_at)
       VALUES ($1, 'participant', gen_random_uuid(), 100, 6000, 'paid', $2,
               now() - interval '3 days')`,
      [id, charge[0]?.id],
    );
    return id;
  } finally {
    await client.end();
  }
}

async function connect(): Promise<Client> {
  const url = process.env['DATABASE_URL'] ?? '';
  const client = new Client(clientConfig(url));
  await client.connect();
  return client;
}

/**
 * The local database speaks TLS, and `sslmode=verify-full` needs the CA.
 *
 * `pnpm infra:up` generates one under `infra/local/certs`, and `pg` will not
 * read a `sslmode` from a connection string — it wants an `ssl` object. Taking
 * the URL apart into host/port/user/password (the first version of this file)
 * silently dropped TLS entirely, and the whole suite skipped with
 * `pg_hba.conf rejects connection … no encryption`, which reads as "no local
 * database" rather than "the wrong client options".
 *
 * No CA is a legitimate configuration — a managed database whose CA the system
 * already trusts needs none — so that case falls back to the URL's own mode.
 */
function clientConfig(url: string): ClientConfig {
  const ca = readCa(process.env['DATABASE_SSL_CA_PATH'] ?? DEFAULT_CA_PATH);
  if (ca === undefined) return { connectionString: url };

  const withoutMode = new URL(url);
  withoutMode.searchParams.delete('sslmode');

  return { connectionString: withoutMode.toString(), ssl: { ca, rejectUnauthorized: true } };
}

/** The certificate `pnpm infra:up` generates, relative to this file. */
const DEFAULT_CA_PATH = fileURLToPath(
  new URL('../../../../infra/local/certs/ca.crt', import.meta.url),
);

function readCa(path: string): string | undefined {
  try {
    return readFileSync(path, 'utf8');
  } catch {
    return undefined;
  }
}

async function onlyAccountNamed(client: Client, displayName: string): Promise<string> {
  const found = await client.query<{ id: string }>(`SELECT id FROM users WHERE display_name = $1`, [
    displayName,
  ]);
  /*
   * Not `LIMIT 1`. P31's seeder took the first row and P32 found out why that
   * was wrong: two accounts sharing a display name meant everything downstream
   * was asserted against the wrong person, and the spec failed somewhere else
   * entirely.
   */
  if (found.rows.length !== 1) {
    throw new Error(
      `Expected exactly one account named "${displayName}", found ${found.rows.length}.`,
    );
  }
  return found.rows[0]?.id ?? '';
}

async function redisDel(keys: readonly string[]): Promise<void> {
  const url = process.env['REDIS_URL'];
  if (url === undefined || url.length === 0) return;

  const redis = new Redis(url, { maxRetriesPerRequest: 1, lazyConnect: true });
  try {
    await redis.connect();
    await redis.del(...keys);
  } catch {
    // A cache that could not be busted means a spec waits out the sixty-second
    // TTL rather than failing, which `expect.poll` already allows for.
  } finally {
    redis.disconnect();
  }
}

/* ---------------------------------------------------------- P84e · the AI surfaces */

/**
 * A customer thread in the business inbox, carrying the AI lead summary
 * (P84b · `INB-1`).
 *
 * The **summary** is planted, not generated, for the reason `apps/admin`'s AI
 * spec records: this repository has no vendor credential, so no model can be
 * asked. What the console owes is that a stored summary renders, that it says
 * a machine wrote it, and that `ai_lead_summaries` and `ai.enabled` each
 * withdraw it — all three of which are about the read.
 *
 * The **thread** is planted too, and that is a scope decision rather than a
 * shortcut: the only other thread this suite makes comes from the whole
 * venue-booking journey, and hanging an assertion about one column off it
 * would make this test fail for that journey's reasons.
 *
 * `conversations_business_check` requires `kind = 'user_business'` beside a
 * `business_id`, and `conversations_status_check` requires a status with it —
 * two CHECKs that refuse a row this fixture could otherwise get subtly wrong.
 */
export async function plantInboxThread(options: {
  readonly businessId: string;
  readonly createdBy: string;
  readonly title: string;
  readonly aiSummary: string | null;
}): Promise<string> {
  const client = await connect();
  try {
    const { rows } = await client.query<{ id: string }>(
      `INSERT INTO conversations
         (kind, business_id, title, status, ai_summary, created_by, last_message_at)
       VALUES ('user_business', $1, $2, 'new', $3, $4, now())
       RETURNING id`,
      [options.businessId, options.title, options.aiSummary, options.createdBy],
    );
    const id = rows[0]?.id;
    if (id === undefined) throw new Error('Could not plant an inbox thread');
    return id;
  } finally {
    await client.end();
  }
}

/** Every planted thread for that listing, gone. */
export async function cleanUpInboxThreads(businessId: string): Promise<void> {
  const client = await connect();
  try {
    await client
      .query(`DELETE FROM conversations WHERE business_id = $1`, [businessId])
      .catch(() => undefined);
  } finally {
    await client.end();
  }
}

/**
 * Write a config row at the global scope, and bust its cache.
 *
 * Exported for P84e, which turns `ai.enabled` off to prove the kill switch.
 * Answers what was there before, so a caller's `afterAll` restores **that**
 * rather than guessing the catalogued default — `setFlagState`'s rule, and for
 * the same reason.
 */
export async function setGlobalConfig(key: string, value: unknown): Promise<unknown> {
  const client = await connect();
  let previous: unknown;
  try {
    const before = await client.query<{ value_json: unknown }>(
      `SELECT value_json FROM config WHERE key = $1 AND scope = 'global'`,
      [key],
    );
    previous = before.rows[0]?.value_json;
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
  return previous;
}

/** That config row back to what `setGlobalConfig` found, or gone if there was none. */
export async function restoreGlobalConfig(key: string, previous: unknown): Promise<void> {
  const client = await connect();
  try {
    if (previous === undefined) {
      await client.query(`DELETE FROM config WHERE key = $1 AND scope = 'global'`, [key]);
    } else {
      await client.query(
        `UPDATE config SET value_json = $2::jsonb WHERE key = $1 AND scope = 'global'`,
        [key, JSON.stringify(previous)],
      );
    }
  } finally {
    await client.end();
  }
  await redisDel([`config:v1:global:${key}`]);
}

/* ----------------------------------------------- guest surveys (P85f · REV-3) */

/**
 * A completed visit and the survey it produced.
 *
 * Inserted with SQL rather than driven through the booking flow and the
 * delayed job: `reservations.spec.ts` drives the flow and asserts it, and
 * `survey.delay_minutes` is two hours, so a spec that waited for the real
 * sender would be testing BullMQ's clock. What this stands in for is the job
 * having run — which is exactly what `plantInvitationLink` stands in for on
 * the other side of the house.
 *
 * `answered` gives the dashboard something to count. Left off, the row is a
 * survey that was sent and never answered, which is the other half of the
 * figure a venue needs ("we texted forty people and nine replied").
 */
export async function plantGuestSurvey(options: {
  readonly businessId: string;
  readonly guestName: string;
  readonly partySize?: number;
  readonly answered?: boolean;
  readonly ratings?: Readonly<Record<string, number>>;
  readonly nps?: number | null;
  readonly comment?: string | null;
}): Promise<{ readonly surveyId: string; readonly reservationId: string; readonly code: string }> {
  /*
   * The token is minted and thrown away: this dashboard never reads one, and
   * `guest_surveys.token_hash` is `NOT NULL UNIQUE`, so what the row needs is
   * a hash nothing else has. The *consumer* spec is where a plaintext token
   * matters, and it keeps its own.
   */
  const hash = createHash('sha256')
    .update(randomBytes(32).toString('base64url'), 'utf8')
    .digest('hex');
  const code = randomBytes(4).toString('hex').slice(0, 6).toUpperCase();

  const client = await connect();
  try {
    const visitedAt = new Date(Date.now() - 3 * 60 * 60 * 1_000);
    const { rows: reservation } = await client.query<{ id: string }>(
      `INSERT INTO reservations (business_id, code, status, source, starts_at, ends_at,
                                 party_size, guest_name, policy, closed_at)
       VALUES ($1, $2, 'completed', 'host', $3, $4, $5, $6, $7::jsonb, $4)
       RETURNING id`,
      [
        options.businessId,
        code,
        visitedAt.toISOString(),
        new Date(visitedAt.getTime() + 90 * 60 * 1_000).toISOString(),
        options.partySize ?? 2,
        options.guestName,
        JSON.stringify({
          freeCancelMinutes: 0,
          lateCancelFeeMinorPerPerson: 0,
          noShowFeeMinorPerPerson: 0,
          currency: null,
          cardRequired: 'never',
          cardRequiredFromParty: null,
        }),
      ],
    );
    const reservationId = reservation[0]?.id ?? '';

    const sentAt = new Date(Date.now() - 2 * 60 * 60 * 1_000);
    const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1_000);
    const answered = options.answered === true;

    const { rows: survey } = await client.query<{ id: string }>(
      `INSERT INTO guest_surveys (business_id, reservation_id, status, token_hash, template,
                                  sent_at, expires_at, answered_at, ratings, nps, answers, comment)
       VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7, $8, $9::jsonb, $10, '[]'::jsonb, $11)
       RETURNING id`,
      [
        options.businessId,
        reservationId,
        answered ? 'answered' : 'sent',
        hash,
        JSON.stringify({
          aspects: ['food', 'drinks', 'service', 'staff'],
          askNps: true,
          questions: [],
        }),
        sentAt.toISOString(),
        expiresAt.toISOString(),
        answered ? new Date().toISOString() : null,
        JSON.stringify(answered ? (options.ratings ?? { food: 5, service: 4 }) : {}),
        answered ? (options.nps ?? 9) : null,
        answered ? (options.comment ?? null) : null,
      ],
    );

    return { surveyId: survey[0]?.id ?? '', reservationId, code };
  } finally {
    await client.end();
  }
}

/** Every planted visit and its survey, gone. The survey cascades from the booking. */
export async function cleanUpGuestSurveys(businessId: string): Promise<void> {
  const client = await connect();
  try {
    await client.query(`DELETE FROM guest_surveys WHERE business_id = $1`, [businessId]);
    await client.query(`DELETE FROM reservations WHERE business_id = $1`, [businessId]);
  } finally {
    await client.end();
  }
}

/* ------------------------------------------------ P88d · organizer broadcasts */

/** A group's broadcasts as stored, with how many recipients each fan-out wrote. */
export async function broadcastRowsFor(
  subjectId: string,
): Promise<
  readonly { readonly id: string; readonly audience: string; readonly recipients: number }[]
> {
  const client = await connect();
  try {
    const found = await client.query<{ id: string; audience: string; recipients: string }>(
      `SELECT b.id, b.audience_kind AS audience,
              (SELECT count(*) FROM organizer_broadcast_recipients r WHERE r.broadcast_id = b.id)
                AS recipients
         FROM organizer_broadcasts b
        WHERE b.subject_id = $1
        ORDER BY b.created_at`,
      [subjectId],
    );
    return found.rows.map((row) => ({
      id: row.id,
      audience: row.audience,
      recipients: Number(row.recipients),
    }));
  } finally {
    await client.end();
  }
}

/** Remove a run's broadcasts; the recipients cascade. */
export async function cleanUpBroadcasts(subjectIds: readonly string[]): Promise<void> {
  if (subjectIds.length === 0) return;
  const client = await connect();
  try {
    await client.query(`DELETE FROM organizer_broadcasts WHERE subject_id = ANY($1::uuid[])`, [
      [...subjectIds],
    ]);
  } finally {
    await client.end();
  }
}

/* ------------------------------------------------------------- analytics */

export interface PlantedAnalytics {
  readonly subjectId: string;
  /** The `analytics_rollup_runs` rows this fixture wrote, so only those are removed. */
  readonly runs: readonly { readonly bucketStart: string; readonly source: string }[];
}

/**
 * A business's page views as the rollups would have written them (P89 ·
 * TASK-089b): day totals, a traffic-source slice and one hour bucket per day,
 * plus the `events` source's run row for each day — without which the read
 * model rightly calls the day "not measured" and draws a dash.
 *
 * The rollups are the API integration suite's subject; this plants their
 * output so the screen can be asserted against known numbers. A run row that
 * already exists (a real nightly pass on this machine) is left alone and not
 * removed afterwards.
 */
export async function plantBusinessPageViews(
  businessId: string,
  days: readonly { readonly day: string; readonly views: number; readonly hour: number }[],
): Promise<PlantedAnalytics> {
  const client = await connect();
  const runs: { bucketStart: string; source: string }[] = [];
  try {
    for (const { day, views, hour } of days) {
      const bucket = `${day}T00:00:00Z`;
      // oxlint-disable-next-line no-await-in-loop -- a few days, written in order.
      await client.query(
        `INSERT INTO analytics_facts
           (grain, bucket_start, source, metric, subject_type, subject_id, dim_key, dim_value, currency, value)
         VALUES ('day', $1, 'events', 'business.page_view', 'business', $2, NULL, NULL, NULL, $3),
                ('day', $1, 'events', 'business.page_view', 'business', $2, 'source', 'search', NULL, $3),
                ('hour', $4, 'events', 'business.page_view', 'business', $2, NULL, NULL, NULL, $3)`,
        [bucket, businessId, views, `${day}T${String(hour).padStart(2, '0')}:00:00Z`],
      );
      // oxlint-disable-next-line no-await-in-loop -- as above.
      const inserted = await client.query(
        `INSERT INTO analytics_rollup_runs (grain, bucket_start, source, succeeded_at, facts)
         VALUES ('day', $1, 'events', now(), 3)
         ON CONFLICT (grain, bucket_start, source) DO NOTHING
         RETURNING source`,
        [bucket],
      );
      if (inserted.rowCount === 1) runs.push({ bucketStart: bucket, source: 'events' });
    }
  } finally {
    await client.end();
  }
  return { subjectId: businessId, runs };
}

export async function removePlantedAnalytics(planted: PlantedAnalytics | undefined): Promise<void> {
  if (planted === undefined) return;
  const client = await connect();
  try {
    await client.query(`DELETE FROM analytics_facts WHERE subject_id = $1`, [planted.subjectId]);
    for (const run of planted.runs) {
      // oxlint-disable-next-line no-await-in-loop -- a few rows.
      await client.query(
        `DELETE FROM analytics_rollup_runs WHERE grain = 'day' AND bucket_start = $1 AND source = $2`,
        [run.bucketStart, run.source],
      );
    }
  } finally {
    await client.end();
  }
}

/**
 * The q543 promotion: with `business_plan_holder` off, a business-audience
 * plan cell only answers for an account whose `user_type` is `business`.
 * Before the account's first sign-in, so the principal carries it. The
 * restaurant specs no longer need it (`openRestaurant`, ADR-176).
 */
export async function promoteToBusiness(userId: string): Promise<void> {
  const client = await connect();
  try {
    await client.query(`UPDATE users SET user_type = 'business' WHERE id = $1`, [userId]);
  } finally {
    await client.end();
  }
}

/**
 * The `analytics.pro` cell on the business audience's default plan, as it is.
 * `null` when no cell exists (how a fresh database ships, q714).
 */
export async function analyticsExportCell(): Promise<unknown> {
  const client = await connect();
  try {
    const found = await client.query<{ value_json: unknown }>(
      `SELECT e.value_json FROM entitlements e JOIN plans p ON p.id = e.plan_id
        WHERE p.audience = 'business' AND p.is_default AND e.feature_key = 'analytics.pro'`,
    );
    return found.rows[0]?.value_json ?? null;
  } finally {
    await client.end();
  }
}

/**
 * Write (or, with `null`, remove) that cell — one every account on the default
 * plan holds, so a spec sets it for the test that needs a state and puts the
 * original back after. The entitlement caches of `userIds` are dropped so the
 * next `can()` reads the new matrix.
 */
export async function setAnalyticsExportCell(
  value: unknown,
  userIds: readonly string[],
): Promise<void> {
  const client = await connect();
  try {
    if (value === null) {
      await client.query(
        `DELETE FROM entitlements e USING plans p
          WHERE p.id = e.plan_id AND p.audience = 'business' AND p.is_default
            AND e.feature_key = 'analytics.pro'`,
      );
    } else {
      await client.query(
        `INSERT INTO entitlements (plan_id, feature_key, value_json)
         SELECT id, 'analytics.pro', $1::jsonb FROM plans WHERE audience = 'business' AND is_default
         ON CONFLICT (plan_id, feature_key) DO UPDATE SET value_json = EXCLUDED.value_json`,
        [JSON.stringify(value)],
      );
    }
  } finally {
    await client.end();
  }
  await redisDel(userIds.map((userId) => `entitlement:v1:${userId}`));
}

/* ---------------------------------------------------- advertising (P93a · ADS-1) */

/** What `allowAds` changed, so `restoreAds` can put exactly that back. */
export interface AdsRestore {
  readonly flag: string;
  readonly cell: unknown;
  readonly budgetLimits: unknown;
}

/**
 * Everything an auction campaign needs before it can be submitted, that a
 * fresh database gives nobody (P93a):
 *
 * - **`user_type = 'business'`** for each account that will start one — PRD
 *   §12 q543, the account half of q216; `ads.campaigns` is a business-audience
 *   key and PDD §6 step 4 resolves plans by `userType`;
 * - **`ads.campaigns`** on the business audience's default plan (the matrix
 *   ships empty);
 * - **the `ads` flag**, which gates that key at `can()` step 1 and ships off;
 * - **`ads.budget_limits`** at the global scope, which ships with no default
 *   (q506): without it a submission answers `unconfigured` (503), and it is also
 *   what decides the currency a new draft is priced in.
 *
 * Every one is returned as it was found, for `restoreAds`.
 */
export async function allowAds(
  userIds: readonly string[],
  budgetLimits: unknown,
): Promise<AdsRestore> {
  const client = await connect();
  let cell: unknown;
  try {
    await client.query(`UPDATE users SET user_type = 'business' WHERE id = ANY($1::uuid[])`, [
      userIds,
    ]);
    const before = await client.query<{ value_json: unknown }>(
      `SELECT e.value_json FROM entitlements e JOIN plans p ON p.id = e.plan_id
        WHERE p.audience = 'business' AND p.is_default AND e.feature_key = 'ads.campaigns'`,
    );
    cell = before.rows[0]?.value_json;
  } finally {
    await client.end();
  }

  for (const userId of userIds) {
    // oxlint-disable-next-line no-await-in-loop -- one cell, each account's cache busted in order.
    await grantEntitlementOnDefaultPlan({
      audience: 'business',
      featureKey: 'ads.campaigns',
      value: true,
      userId,
    });
  }
  const previousLimits = await setGlobalConfig('ads.budget_limits', budgetLimits);
  const flag = await setFlagState('ads', 'enabled');
  return { flag, cell, budgetLimits: previousLimits };
}

export async function restoreAds(previous: AdsRestore, userIds: readonly string[]): Promise<void> {
  await setFlagState('ads', previous.flag === 'enabled' ? 'enabled' : 'disabled');
  await restoreGlobalConfig('ads.budget_limits', previous.budgetLimits);
  const client = await connect();
  try {
    if (previous.cell === undefined) {
      await client.query(
        `DELETE FROM entitlements e USING plans p
          WHERE p.id = e.plan_id AND p.audience = 'business' AND p.is_default
            AND e.feature_key = 'ads.campaigns'`,
      );
    } else {
      await client.query(
        `UPDATE entitlements e SET value_json = $1::jsonb FROM plans p
          WHERE p.id = e.plan_id AND p.audience = 'business' AND p.is_default
            AND e.feature_key = 'ads.campaigns'`,
        [JSON.stringify(previous.cell)],
      );
    }
  } finally {
    await client.end();
  }
  await redisDel(userIds.map((userId) => `entitlement:v1:${userId}`));
}

/**
 * A saved card on an account, as `POST /me/billing/sync` would have recorded
 * it after Stripe Elements — which needs a real Stripe account this machine
 * does not have.
 *
 * Only what Stripe answers *about* a card (brand, last four) and a provider id
 * that exists nowhere; no card number is anywhere in this suite. It is what
 * `AdvertiserService.assertBillable` asks ("does the billing member have a
 * saved card?"), and nothing here ever charges it.
 */
export async function plantSavedCard(userId: string): Promise<void> {
  const client = await connect();
  try {
    await client.query(
      `INSERT INTO payment_methods (user_id, stripe_payment_method_id, kind, brand, last4, is_default)
       VALUES ($1, $2, 'card', 'visa', '4242', true)`,
      [userId, `pm_e2e_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`],
    );
  } finally {
    await client.end();
  }
}

/** One campaign as the API stores it, read as its owner — the assertion is the row, not the text. */
export async function adCampaignStatus(
  account: Account,
  businessId: string,
  campaignId: string,
): Promise<{ status: string; dailyBudgetMinor: number | null }> {
  const response = await apiAs(account, `/businesses/${businessId}/ads/campaigns/${campaignId}`);
  if (!response.ok) throw new Error(`Could not read campaign ${campaignId}: ${response.status}`);
  return (await response.json()) as { status: string; dailyBudgetMinor: number | null };
}

/** The cards `plantSavedCard` left — `payment_methods` has no foreign key to cascade from. */
export async function removeSavedCards(userId: string): Promise<void> {
  const client = await connect();
  try {
    await client.query(
      `DELETE FROM payment_methods WHERE user_id = $1 AND stripe_payment_method_id LIKE 'pm_e2e_%'`,
      [userId],
    );
  } finally {
    await client.end();
  }
}

/* ------------------------------------------------ Request a Quote (P93b · SVC-1) */

/** What `allowQuotes` changed, so `restoreQuotes` can put exactly that back. */
export interface QuotesRestore {
  readonly flag: string;
  readonly cell: unknown;
}

/**
 * Everything a lead needs before it can reach a business, that a fresh
 * database gives nobody (P93b):
 *
 * - **`owner_user_id`** on the listing — `ServiceTargetsService` asks
 *   `can('raq')` **on the owner's plan**, and a listing nobody owns is
 *   `not_found` to a consumer (seeded listings are unclaimed);
 * - **`user_type = 'business'`** for the owner, who quotes (`@Requires('raq')`
 *   on the caller) — PRD §12 q543;
 * - **`raq`** on the business audience's default plan (the matrix ships empty);
 * - **the `services` flag**, which gates `raq` and the consumer's routes, and
 *   ships off.
 *
 * The flag and the cell are returned as found, for `restoreQuotes`.
 */
export async function allowQuotes(options: {
  readonly businessId: string;
  readonly ownerUserId: string;
}): Promise<QuotesRestore> {
  const client = await connect();
  let cell: unknown;
  try {
    await client.query(`UPDATE businesses SET owner_user_id = $2 WHERE id = $1`, [
      options.businessId,
      options.ownerUserId,
    ]);
    await client.query(`UPDATE users SET user_type = 'business' WHERE id = $1`, [
      options.ownerUserId,
    ]);
    const before = await client.query<{ value_json: unknown }>(
      `SELECT e.value_json FROM entitlements e JOIN plans p ON p.id = e.plan_id
        WHERE p.audience = 'business' AND p.is_default AND e.feature_key = 'raq'`,
    );
    cell = before.rows[0]?.value_json;
  } finally {
    await client.end();
  }
  await grantEntitlementOnDefaultPlan({
    audience: 'business',
    featureKey: 'raq',
    value: true,
    userId: options.ownerUserId,
  });
  const flag = await setFlagState('services', 'enabled');
  return { flag, cell };
}

export async function restoreQuotes(previous: QuotesRestore, ownerUserId: string): Promise<void> {
  await setFlagState('services', previous.flag === 'enabled' ? 'enabled' : 'disabled');
  const client = await connect();
  try {
    if (previous.cell === undefined) {
      await client.query(
        `DELETE FROM entitlements e USING plans p
          WHERE p.id = e.plan_id AND p.audience = 'business' AND p.is_default
            AND e.feature_key = 'raq'`,
      );
    } else {
      await client.query(
        `UPDATE entitlements e SET value_json = $1::jsonb FROM plans p
          WHERE p.id = e.plan_id AND p.audience = 'business' AND p.is_default
            AND e.feature_key = 'raq'`,
        [JSON.stringify(previous.cell)],
      );
    }
  } finally {
    await client.end();
  }
  await redisDel([`entitlement:v1:${ownerUserId}`]);
}

/**
 * A consumer's project, written and sent to one listing **through the
 * consumer's own routes** — so the lead the console reads is the one
 * `planLeadDistribution` delivered, with its thread and its notice, and not a
 * row planted to look like one. The point is beside the seeded listing
 * (`seedUnclaimedBusiness`' London pin).
 */
export async function sendProject(
  consumer: Account,
  options: { readonly categoryId: string; readonly businessId: string; readonly title: string },
): Promise<{ projectId: string }> {
  const created = await apiAs(consumer, '/me/service-projects', {
    method: 'POST',
    body: {
      categoryId: options.categoryId,
      title: options.title,
      description: 'Two rooms to repaint, walls and ceilings.',
      timing: 'flexible',
      location: { coordinates: { latitude: 51.527, longitude: -0.078 }, label: 'Shoreditch' },
    },
  });
  if (!created.ok) throw new Error(`Project refused: ${created.status} ${await created.text()}`);
  const project = (await created.json()) as { id: string };

  const sent = await apiAs(consumer, `/me/service-projects/${project.id}/send`, {
    method: 'POST',
    body: { businessIds: [options.businessId] },
  });
  if (!sent.ok) throw new Error(`Send refused: ${sent.status} ${await sent.text()}`);
  const result = (await sent.json()) as { delivered: string[]; refused: unknown[] };
  if (!result.delivered.includes(options.businessId)) {
    throw new Error(`The lead was not delivered: ${JSON.stringify(result.refused)}`);
  }
  return { projectId: project.id };
}

/** One lead as the API stores it, read as a member — the assertion is the row, not the text. */
export async function serviceLeadRow(
  account: Account,
  businessId: string,
  leadId: string,
): Promise<{
  status: string;
  declineReason: string | null;
  quote: { priceType: string; amountMinor: number | null; currency: string | null } | null;
}> {
  // The list, not `GET …/leads/:id`, which would mark the lead viewed.
  const response = await apiAs(account, `/businesses/${businessId}/services/leads?limit=100`);
  if (!response.ok) throw new Error(`Could not read leads: ${response.status}`);
  const { items } = (await response.json()) as {
    items: {
      id: string;
      status: string;
      declineReason: string | null;
      quote: { priceType: string; amountMinor: number | null; currency: string | null } | null;
    }[];
  };
  const lead = items.find((item) => item.id === leadId);
  if (lead === undefined) throw new Error(`No lead ${leadId}`);
  return lead;
}

/** Every Request-a-Quote row a run made for this listing and these consumers. */
export async function cleanUpQuotes(
  businessId: string,
  consumerIds: readonly string[],
): Promise<void> {
  const client = await connect();
  try {
    await client.query(`DELETE FROM service_projects WHERE user_id = ANY($1::uuid[])`, [
      consumerIds,
    ]);
    await client.query(`DELETE FROM service_leads WHERE business_id = $1`, [businessId]);
    await client.query(`DELETE FROM service_appointments WHERE business_id = $1`, [businessId]);
    await client.query(`DELETE FROM service_settings WHERE business_id = $1`, [businessId]);
  } finally {
    await client.end();
  }
  await cleanUpInboxThreads(businessId);
}

/* ---------------------------------------- P93c · the developer portal */

export interface DeveloperFixture {
  /** The `outbound_webhooks` flag as it was found, for `restoreDeveloper`. */
  readonly flag: string;
  /** The API tier this spec put on sale. */
  readonly tierId: string;
}

/**
 * Everything a business needs before it may hold API credentials and
 * register a webhook, that a fresh database gives nobody (P93c — the admin
 * suite's `seedApiCaller`, P91d, for a listing this suite already seeded):
 *
 * - **the listing owned** (`owner_user_id`) — `ApiAccessService.decide` asks
 *   `api.access` of the **owner's** plan, and an unowned listing is `plan`;
 * - **`user_type = 'business'`** for the owner — PRD §12 q543;
 * - **a business plan of this spec's own** selling `api.access` (a `quota`
 *   cell is `{ "limit": n }`) and the owner subscribed to it, so the shared
 *   default plan is never touched;
 * - **an API tier on sale** — tiers are an operator's (TASK-091d); none ships;
 * - **`outbound_webhooks`**, which ships off and is asked at the create alone.
 */
export async function allowDeveloper(options: {
  readonly prefix: string;
  readonly businessId: string;
  readonly ownerUserId: string;
}): Promise<DeveloperFixture> {
  const client = await connect();
  let tierId: string;
  try {
    await client.query(
      `UPDATE businesses SET owner_user_id = $2, claimed_at = now() WHERE id = $1`,
      [options.businessId, options.ownerUserId],
    );
    await client.query(`UPDATE users SET user_type = 'business' WHERE id = $1`, [
      options.ownerUserId,
    ]);
    const plan = await client.query<{ id: string }>(
      `INSERT INTO plans (slug, audience, name, interval, price_json, status)
       VALUES ($1, 'business', $1, 'monthly', '{"amount":999,"currency":"GBP"}'::jsonb, 'active')
       RETURNING id`,
      [`${options.prefix}_api_biz`],
    );
    const planId = plan.rows[0]?.id ?? '';
    await client.query(
      `INSERT INTO entitlements (plan_id, feature_key, value_json)
       VALUES ($1, 'api.access', '{"limit": 5, "period": "monthly"}'::jsonb)`,
      [planId],
    );
    await client.query(
      `INSERT INTO user_subscriptions (user_id, plan_id, status, store)
       VALUES ($1, $2, 'active', 'admin')`,
      [options.ownerUserId, planId],
    );
    const tier = await client.query<{ id: string }>(
      `INSERT INTO api_plans (slug, name, description, status, included_calls_per_month,
                              rate_limit_per_minute, scopes, fields_json, price_minor, currency)
       VALUES ($1, $2, 'Listings, read-only.', 'active', 1000, 60, '{places:read}',
               '{"places":["name"]}'::jsonb, 0, 'GBP')
       RETURNING id`,
      [`${options.prefix}_tier`, `${options.prefix} Starter`],
    );
    tierId = tier.rows[0]?.id ?? '';
    if (tierId.length === 0) throw new Error('Could not put an API tier on sale.');
  } finally {
    await client.end();
  }
  await redisDel([`entitlement:v1:${options.ownerUserId}`]);
  const flag = await setFlagState('outbound_webhooks', 'enabled');
  return { flag, tierId };
}

/**
 * Put back what {@link allowDeveloper} changed and remove what the spec made,
 * in the order the foreign keys allow: applications (keys, clients and usage
 * cascade), webhook endpoints (deliveries cascade), the tier, the business
 * plan. `admin_audit` stays — it is append-only.
 */
export async function restoreDeveloper(
  fixture: DeveloperFixture | undefined,
  options: { readonly prefix: string; readonly businessId: string },
): Promise<void> {
  if (fixture !== undefined) {
    await setFlagState('outbound_webhooks', fixture.flag === 'enabled' ? 'enabled' : 'disabled');
  }
  const client = await connect();
  try {
    await client.query(
      `DELETE FROM api_applications
        WHERE business_id = $1 OR api_plan_id IN (SELECT id FROM api_plans WHERE slug LIKE $2)`,
      [options.businessId, `${options.prefix}%`],
    );
    await client.query(`DELETE FROM webhook_endpoints WHERE business_id = $1`, [
      options.businessId,
    ]);
    await client.query(`DELETE FROM api_plans WHERE slug LIKE $1`, [`${options.prefix}%`]);
    await client.query(
      `DELETE FROM user_subscriptions WHERE plan_id IN (SELECT id FROM plans WHERE slug LIKE $1)`,
      [`${options.prefix}%`],
    );
    await client.query(`DELETE FROM plans WHERE slug LIKE $1`, [`${options.prefix}%`]);
  } finally {
    await client.end();
  }
}

/* ------------------------------------------------- the Guest Manager (P97c · RST-2) */

/**
 * One cell on the business audience's default plan, as it is — `null` when no
 * cell exists, which is how a fresh database ships every key. The spec reads it
 * before changing it so `setDefaultPlanCell` can put back exactly that: the
 * default plan is every account's, and a cell left behind silently changes
 * what the next suite sees (the P89b rule).
 */
export async function defaultPlanCell(
  featureKey: string,
  audience: 'business' | 'consumer' = 'business',
): Promise<unknown> {
  const client = await connect();
  try {
    const found = await client.query<{ value_json: unknown }>(
      `SELECT e.value_json FROM entitlements e JOIN plans p ON p.id = e.plan_id
        WHERE p.audience = $2 AND p.is_default AND e.feature_key = $1`,
      [featureKey, audience],
    );
    return found.rows[0]?.value_json ?? null;
  } finally {
    await client.end();
  }
}

/**
 * Write (or, with `null`, remove) that cell, and drop the entitlement caches of
 * `userIds` so the next `can()` reads the new matrix — `EntitlementMatrixService`
 * caches the whole resolved matrix per account, so a revocation nobody busted
 * would still be granted for the cache's lifetime.
 */
export async function setDefaultPlanCell(
  featureKey: string,
  value: unknown,
  userIds: readonly string[],
  audience: 'business' | 'consumer' = 'business',
): Promise<void> {
  const client = await connect();
  try {
    if (value === null) {
      await client.query(
        `DELETE FROM entitlements e USING plans p
          WHERE p.id = e.plan_id AND p.audience = $2 AND p.is_default
            AND e.feature_key = $1`,
        [featureKey, audience],
      );
    } else {
      await client.query(
        `INSERT INTO entitlements (plan_id, feature_key, value_json)
         SELECT id, $1, $2::jsonb FROM plans WHERE audience = $3 AND is_default
         ON CONFLICT (plan_id, feature_key) DO UPDATE SET value_json = EXCLUDED.value_json`,
        [featureKey, JSON.stringify(value), audience],
      );
    }
  } finally {
    await client.end();
  }
  await redisDel(userIds.map((userId) => `entitlement:v1:${userId}`));
}

/**
 * What a kiosk join stored on the party, read from the row rather than from
 * the screen (the P83d rule: assert what the server kept). `locale` is what the
 * API texts the party in; `requests` are the keys the guest tapped.
 */
export async function waitlistPartyRow(
  businessId: string,
  guestName: string,
): Promise<
  | { readonly id: string; readonly locale: string | null; readonly requests: readonly string[] }
  | undefined
> {
  const client = await connect();
  try {
    const found = await client.query<{ id: string; locale: string | null; requests: string[] }>(
      `SELECT id, locale, requests FROM waitlist_parties
        WHERE business_id = $1 AND guest_name = $2
        ORDER BY joined_at DESC LIMIT 1`,
      [businessId, guestName],
    );
    return found.rows[0];
  } finally {
    await client.end();
  }
}

/* ------------------------------------------------------------------ menus */

/**
 * One catalogued dietary mark (P98b). The taxonomy's `dietary` group is seeded
 * and its attributes are not (q885), so a dish can carry no mark on a fresh
 * database; the spec writes the one an administrator would, in the group the
 * service reads, and removes it after.
 */
export async function plantDietaryMark(key: string, label: string): Promise<void> {
  const client = await connect();
  try {
    await client.query(
      `INSERT INTO attributes (group_id, key, label, type)
       SELECT id, $1, $2, 'boolean' FROM attribute_groups WHERE key = 'dietary'
       ON CONFLICT (key) DO UPDATE SET label = EXCLUDED.label, status = 'active'`,
      [key, label],
    );
  } finally {
    await client.end();
  }
}

export async function removeDietaryMark(key: string): Promise<void> {
  const client = await connect();
  try {
    await client.query(`DELETE FROM attributes WHERE key = $1`, [key]);
  } finally {
    await client.end();
  }
}

/**
 * A Menu Vision draft, as `POST …/menu-imports` stores one after the model
 * answered. The read itself is P98a's acceptance (a real photograph through a
 * mocked provider); no provider runs locally — the prompt ships unregistered —
 * so the review flow is driven over a planted row, the way P53's specs plant
 * an invitation token for the mailbox they cannot read.
 */
export async function plantMenuDraft(options: {
  readonly businessId: string;
  readonly mediaId: string;
  readonly currency: string;
  readonly draft: unknown;
  readonly unmatchedDietary: readonly string[];
}): Promise<string> {
  const client = await connect();
  try {
    const rows = await client.query<{ id: string }>(
      `INSERT INTO restaurant_menu_imports (business_id, media_id, currency, draft, unmatched_dietary)
       VALUES ($1, $2, $3, $4::jsonb, $5) RETURNING id`,
      [
        options.businessId,
        options.mediaId,
        options.currency,
        JSON.stringify(options.draft),
        options.unmatchedDietary,
      ],
    );
    return rows.rows[0]?.id ?? '';
  } finally {
    await client.end();
  }
}

export async function menuImportRows(
  businessId: string,
): Promise<readonly { id: string; status: string; applied_menu_id: string | null }[]> {
  const client = await connect();
  try {
    const rows = await client.query<{ id: string; status: string; applied_menu_id: string | null }>(
      `SELECT id, status, applied_menu_id FROM restaurant_menu_imports
        WHERE business_id = $1 ORDER BY created_at`,
      [businessId],
    );
    return rows.rows;
  } finally {
    await client.end();
  }
}

/** Every menu row a listing has — nothing references `businesses` (the module rule), so no cascade. */
export async function cleanUpMenus(businessId: string): Promise<void> {
  const client = await connect();
  try {
    for (const statement of [
      'DELETE FROM restaurant_orders WHERE business_id = $1',
      'DELETE FROM restaurant_order_referrals WHERE business_id = $1',
      'DELETE FROM restaurant_ordering_links WHERE business_id = $1',
      'DELETE FROM restaurant_menu_imports WHERE business_id = $1',
      'DELETE FROM restaurant_menu_items WHERE business_id = $1',
      'DELETE FROM restaurant_menu_sections WHERE business_id = $1',
      'DELETE FROM restaurant_menus WHERE business_id = $1',
    ]) {
      // oxlint-disable-next-line no-await-in-loop -- children before parents.
      await client.query(statement, [businessId]);
    }
  } finally {
    await client.end();
  }
}

/* --------------------------------------------- the AI receptionist (P99c · AIP-1) */

/**
 * The voice webhook this spec rings, and the key it signs with (TASK-111,
 * ADR-175). Both are the **test's own values**: the base is handed to the
 * `api-core` it runs against as `TELNYX_VOICE_WEBHOOK_BASE_URL`, and the
 * signing key is an Ed25519 pair made up for the run — the private half is the
 * PEM file `RECEPTIONIST_E2E_SIGNING_KEY` names, the public half is
 * `TELNYX_PUBLIC_KEY` (with a made-up `TELNYX_API_KEY` and outbound voice
 * profile), so no real provider credential is ever read or used: the signature
 * is checked against a key nobody else holds, and any REST call the API made to
 * Telnyx would fail authentication rather than buy anything. Unset, the
 * call-log tests skip with the commands.
 */
export const VOICE_WEBHOOK_BASE = process.env['RECEPTIONIST_E2E_WEBHOOK_BASE'];
const VOICE_SIGNING_KEY = process.env['RECEPTIONIST_E2E_SIGNING_KEY'];

export const VOICE_WEBHOOK_REQUIRED =
  'The receptionist spec rings the voice webhook, so api-core must run with the test’s own ' +
  'provider values and this shell must know them: make a key pair with ' +
  '`openssl genpkey -algorithm ed25519 -out voice.pem`, start api-core with ' +
  'TELNYX_PUBLIC_KEY=<`openssl pkey -in voice.pem -pubout -outform DER | tail -c 32 | base64 -w0`> ' +
  'TELNYX_API_KEY=e2e_made_up_not_a_telnyx_key TELNYX_OUTBOUND_VOICE_PROFILE_ID=e2e-made-up ' +
  'TELNYX_VOICE_WEBHOOK_BASE_URL=https://voice.e2e.invalid/api/v1/webhooks/voice/telnyx, and ' +
  'export RECEPTIONIST_E2E_WEBHOOK_BASE (that URL) and RECEPTIONIST_E2E_SIGNING_KEY (voice.pem).';

export function voiceWebhookConfigured(): boolean {
  return VOICE_WEBHOOK_BASE !== undefined && VOICE_SIGNING_KEY !== undefined;
}

/**
 * One TeXML callback, signed the way Telnyx signs one: Ed25519 over
 * `` `${telnyx-timestamp}|${raw body}` ``, base64, in `telnyx-signature-ed25519`
 * — the algorithm of the `telnyx` SDK's own `TelnyxWebhook.verify`, which the
 * API reproduces. The body is form-encoded, as TeXML posts it. Answers the TeXML.
 */
export async function ringVoiceWebhook(
  event: 'incoming' | 'turn' | 'status',
  params: Readonly<Record<string, string>>,
  query = '',
): Promise<{ readonly status: number; readonly texml: string }> {
  if (VOICE_WEBHOOK_BASE === undefined || VOICE_SIGNING_KEY === undefined) {
    throw new Error(VOICE_WEBHOOK_REQUIRED);
  }
  const body = new URLSearchParams({ ...params }).toString();
  const timestamp = String(Math.floor(Date.now() / 1000));
  const signature = sign(
    null,
    Buffer.from(`${timestamp}|${body}`, 'utf8'),
    createPrivateKey(readFileSync(VOICE_SIGNING_KEY)),
  ).toString('base64');
  const response = await fetch(`${API_BASE}/webhooks/voice/telnyx/${event}${query}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      'telnyx-signature-ed25519': signature,
      'telnyx-timestamp': timestamp,
    },
    body,
  });
  return { status: response.status, texml: await response.text() };
}

/** The `?call=` query the TeXML's `<Gather action>` sends the next turn to. */
export function nextTurnQuery(texml: string): string {
  const action = /<Gather[^>]*\baction="([^"]+)"/u.exec(texml)?.[1];
  if (action === undefined) throw new Error(`No <Gather> to answer in: ${texml}`);
  const url = new URL(action.replaceAll('&amp;', '&'));
  return url.search;
}

/**
 * A dedicated number already bought for the listing — planted, because buying
 * one is a purchase at a real provider (the console's purchase is asserted
 * refused without the add-on, which is refused before any provider is asked).
 * A random `+1555` number, so two runs never collide on the live-number index.
 */
export async function plantReceptionistNumber(businessId: string): Promise<string> {
  const number = `+1555${String(randomBytes(4).readUInt32BE(0) % 10_000_000).padStart(7, '0')}`;
  const client = await connect();
  try {
    await client.query(
      `INSERT INTO receptionist_numbers (business_id, number, provider, provider_ref)
       VALUES ($1, $2, 'telnyx', $3)`,
      // `<TeXML application id>/<E.164>`, the Telnyx adapter's reference.
      [businessId, number, `${String(randomBytes(6).readUIntBE(0, 6))}/${number}`],
    );
  } finally {
    await client.end();
  }
  return number;
}

/** What the API stored for a listing's calls, read from the rows (the P83d rule). */
export async function receptionistCallRows(businessId: string): Promise<
  readonly {
    readonly id: string;
    readonly status: string;
    readonly outcome: string | null;
    readonly message: string | null;
  }[]
> {
  const client = await connect();
  try {
    const { rows } = await client.query<{
      id: string;
      status: string;
      outcome: string | null;
      message: string | null;
    }>(
      `SELECT id, status, outcome, message FROM receptionist_calls
        WHERE business_id = $1 ORDER BY started_at, id`,
      [businessId],
    );
    return rows;
  } finally {
    await client.end();
  }
}

/** How many live numbers a listing holds. */
export async function receptionistNumberCount(businessId: string): Promise<number> {
  const client = await connect();
  try {
    const { rows } = await client.query<{ count: string }>(
      `SELECT count(*) AS count FROM receptionist_numbers
        WHERE business_id = $1 AND released_at IS NULL`,
      [businessId],
    );
    return Number(rows[0]?.count ?? 0);
  } finally {
    await client.end();
  }
}

/** Every receptionist row a listing has — no foreign key to `businesses` (the module rule). */
export async function cleanUpReceptionist(businessId: string): Promise<void> {
  const client = await connect();
  try {
    for (const statement of [
      'DELETE FROM receptionist_blocked_callers WHERE business_id = $1',
      'DELETE FROM receptionist_calls WHERE business_id = $1',
      'DELETE FROM receptionist_numbers WHERE business_id = $1',
      'DELETE FROM receptionist_settings WHERE business_id = $1',
    ]) {
      // oxlint-disable-next-line no-await-in-loop -- children before parents.
      await client.query(statement, [businessId]);
    }
  } finally {
    await client.end();
  }
}

/* ------------------------------------------------------ P100f · Pro Networks */

/**
 * A cell on the **Starter organizer plan** `seedOrganizer` subscribes its
 * accounts to — `network.create` here, which no seed grants. Read before it is
 * changed so the spec can put back exactly what it found (the P89b rule).
 */
export async function organizerPlanCell(featureKey: string): Promise<unknown> {
  const client = await connect();
  try {
    const found = await client.query<{ value_json: unknown }>(
      `SELECT e.value_json FROM entitlements e JOIN plans p ON p.id = e.plan_id
        WHERE p.slug = 'organizer_starter' AND e.feature_key = $1`,
      [featureKey],
    );
    return found.rows[0]?.value_json ?? null;
  } finally {
    await client.end();
  }
}

/** Write (or, with `null`, remove) that cell, and drop `userIds`' entitlement caches. */
export async function setOrganizerPlanCell(
  featureKey: string,
  value: unknown,
  userIds: readonly string[],
): Promise<void> {
  const client = await connect();
  try {
    if (value === null) {
      await client.query(
        `DELETE FROM entitlements e USING plans p
          WHERE p.id = e.plan_id AND p.slug = 'organizer_starter' AND e.feature_key = $1`,
        [featureKey],
      );
    } else {
      await client.query(
        `INSERT INTO entitlements (plan_id, feature_key, value_json)
         SELECT id, $1, $2::jsonb FROM plans WHERE slug = 'organizer_starter'
         ON CONFLICT (plan_id, feature_key) DO UPDATE SET value_json = EXCLUDED.value_json`,
        [featureKey, JSON.stringify(value)],
      );
    }
  } finally {
    await client.end();
  }
  await redisDel(userIds.map((userId) => `entitlement:v1:${userId}`));
}

/**
 * Remove the networks a run founded, by name prefix: their group rows, their
 * `network.admin` grants and their photos. `admin_audit` keeps its rows, by
 * trigger and by design.
 */
export async function cleanUpNetworks(prefix: string): Promise<void> {
  const client = await connect();
  try {
    const found = await client.query<{ id: string }>(`SELECT id FROM networks WHERE name LIKE $1`, [
      `${prefix}%`,
    ]);
    const ids = found.rows.map((row) => row.id);
    if (ids.length === 0) return;
    for (const statement of [
      'DELETE FROM network_groups WHERE network_id = ANY($1::uuid[])',
      'DELETE FROM user_roles WHERE scope_id = ANY($1::uuid[])',
      `DELETE FROM media WHERE owner_type = 'network' AND owner_id = ANY($1::uuid[])`,
      'DELETE FROM networks WHERE id = ANY($1::uuid[])',
    ]) {
      // oxlint-disable-next-line no-await-in-loop -- children before parents.
      await client.query(statement, [ids]);
    }
  } finally {
    await client.end();
  }
}

/** One network's stored row, as the spec's assertions read it. */
export async function networkRow(slug: string): Promise<
  | {
      readonly id: string;
      readonly status: string;
      readonly description: string | null;
      readonly logoMediaId: string | null;
    }
  | undefined
> {
  const client = await connect();
  try {
    const found = await client.query<{
      id: string;
      status: string;
      description: string | null;
      logo_media_id: string | null;
    }>(`SELECT id, status, description, logo_media_id FROM networks WHERE slug = $1`, [slug]);
    const row = found.rows[0];
    return row === undefined
      ? undefined
      : {
          id: row.id,
          status: row.status,
          description: row.description,
          logoMediaId: row.logo_media_id,
        };
  } finally {
    await client.end();
  }
}

/** The statuses a network's group rows hold, by group id, newest invitation last. */
export async function networkGroupStatuses(
  networkId: string,
): Promise<readonly { readonly groupId: string; readonly status: string }[]> {
  const client = await connect();
  try {
    const found = await client.query<{ group_id: string; status: string }>(
      `SELECT group_id, status FROM network_groups WHERE network_id = $1 ORDER BY invited_at, id`,
      [networkId],
    );
    return found.rows.map((row) => ({ groupId: row.group_id, status: row.status }));
  } finally {
    await client.end();
  }
}

/* ------------------------------------- the network console's sections (P100i · NET-1) */

/**
 * An API tier on sale, which no seed ships (TASK-091d's operators make them):
 * places only, free, so no invoice is ever raised by a run. Removed by
 * {@link cleanUpNetworkSections}.
 */
export async function putApiTierOnSale(prefix: string): Promise<string> {
  const client = await connect();
  try {
    const tier = await client.query<{ id: string }>(
      `INSERT INTO api_plans (slug, name, description, status, included_calls_per_month,
                              rate_limit_per_minute, scopes, fields_json, price_minor, currency)
       VALUES ($1, $2, 'Listings and events, read-only.', 'active', 1000, 60,
               '{places:read,events:read,leads:read}',
               '{"places":["name"],"events":["title"],"leads":["status"]}'::jsonb, 0, 'GBP')
       RETURNING id`,
      [`${prefix}_tier`, `${prefix} Starter`],
    );
    const id = tier.rows[0]?.id;
    if (id === undefined) throw new Error('Could not put an API tier on sale.');
    return id;
  } finally {
    await client.end();
  }
}

/**
 * What a run of the network sections made: the networks' API applications
 * (keys, clients and usage cascade), their billing accounts, the tier, their
 * sponsors and their broadcasts (recipients cascade).
 */
export async function cleanUpNetworkSections(
  prefix: string,
  networkIds: readonly string[],
): Promise<void> {
  const client = await connect();
  try {
    const ids = [...networkIds];
    await client.query(
      `DELETE FROM api_applications
        WHERE network_id = ANY($1::uuid[])
           OR api_plan_id IN (SELECT id FROM api_plans WHERE slug LIKE $2)`,
      [ids, `${prefix}%`],
    );
    await client.query(`DELETE FROM api_billing_accounts WHERE network_id = ANY($1::uuid[])`, [
      ids,
    ]);
    await client.query(`DELETE FROM api_plans WHERE slug LIKE $1`, [`${prefix}%`]);
    await client.query(
      `DELETE FROM sponsors WHERE scope = 'network' AND scope_id = ANY($1::uuid[])`,
      [ids],
    );
    await client.query(`DELETE FROM organizer_broadcasts WHERE subject_id = ANY($1::uuid[])`, [
      ids,
    ]);
  } finally {
    await client.end();
  }
}

/** A network's sponsors as stored, oldest first. */
export async function networkSponsorRows(
  networkId: string,
): Promise<readonly { readonly name: string; readonly status: string }[]> {
  const client = await connect();
  try {
    const found = await client.query<{ name: string; status: string }>(
      `SELECT name, status FROM sponsors WHERE scope = 'network' AND scope_id = $1
        ORDER BY created_at`,
      [networkId],
    );
    return found.rows;
  } finally {
    await client.end();
  }
}

/** A network's API applications as stored, with their keys' scopes. */
export async function networkApiRows(networkId: string): Promise<
  readonly {
    readonly name: string;
    readonly businessId: string | null;
    readonly scopes: readonly string[];
  }[]
> {
  const client = await connect();
  try {
    const found = await client.query<{
      name: string;
      business_id: string | null;
      scopes: string[] | null;
    }>(
      `SELECT a.name, a.business_id, k.scopes
         FROM api_applications a
         LEFT JOIN api_keys k ON k.application_id = a.id
        WHERE a.network_id = $1
        ORDER BY a.created_at`,
      [networkId],
    );
    return found.rows.map((row) => ({
      name: row.name,
      businessId: row.business_id,
      scopes: row.scopes ?? [],
    }));
  } finally {
    await client.end();
  }
}

/* ---------------------------------------------------- P100k · saved segments */

/** A subject's saved segments as stored, oldest first. */
export async function segmentRowsFor(
  subjectId: string,
): Promise<readonly { readonly id: string; readonly name: string; readonly rules: unknown }[]> {
  const client = await connect();
  try {
    const found = await client.query<{ id: string; name: string; rules_json: unknown }>(
      `SELECT id, name, rules_json FROM broadcast_segments
        WHERE subject_id = $1 ORDER BY created_at`,
      [subjectId],
    );
    return found.rows.map((row) => ({ id: row.id, name: row.name, rules: row.rules_json }));
  } finally {
    await client.end();
  }
}

/** A subject's campaigns to a segment as stored: the segment named and the rules frozen at send. */
export async function segmentCampaignRows(
  subjectId: string,
): Promise<readonly { readonly segmentId: string | null; readonly rules: unknown }[]> {
  const client = await connect();
  try {
    const found = await client.query<{ segment_id: string | null; segment_rules: unknown }>(
      `SELECT segment_id, segment_rules FROM organizer_broadcasts
        WHERE subject_id = $1 AND audience_kind = 'segment' ORDER BY created_at`,
      [subjectId],
    );
    return found.rows.map((row) => ({ segmentId: row.segment_id, rules: row.segment_rules }));
  } finally {
    await client.end();
  }
}

/** Remove a run's segments, after its broadcasts (their `segment_id` would be set null anyway). */
export async function cleanUpSegments(subjectIds: readonly string[]): Promise<void> {
  if (subjectIds.length === 0) return;
  const client = await connect();
  try {
    await client.query(`DELETE FROM broadcast_segments WHERE subject_id = ANY($1::uuid[])`, [
      [...subjectIds],
    ]);
  } finally {
    await client.end();
  }
}

/* --------------------------------------------------- P101e · organizations */

/**
 * Remove the organizations a run founded, by name prefix, children first:
 * grants at the organization and its location groups, the groups (members
 * cascade), locations, uploads and any routing rows. `admin_audit` stays.
 */
export async function cleanUpOrganizations(prefix: string): Promise<void> {
  const client = await connect();
  try {
    const found = await client.query<{ id: string }>(
      `SELECT id FROM business_organizations WHERE name LIKE $1`,
      [`${prefix}%`],
    );
    const ids = found.rows.map((row) => row.id);
    if (ids.length === 0) return;
    const groups = await client.query<{ id: string }>(
      `SELECT id FROM organization_location_groups WHERE organization_id = ANY($1::uuid[])`,
      [ids],
    );
    const scopes = [...ids, ...groups.rows.map((row) => row.id)];
    await client.query('DELETE FROM user_roles WHERE scope_id = ANY($1::uuid[])', [scopes]);
    for (const statement of [
      // Its data feeds (P101h); deliveries go with their endpoint.
      'DELETE FROM webhook_endpoints WHERE organization_id = ANY($1::uuid[])',
      // Its advertising (P101i). A campaign's transitions are append-only and RESTRICT, so a
      // campaign — and the contract line it names — can never be deleted: stop them instead.
      'DELETE FROM ad_tracking_numbers WHERE organization_id = ANY($1::uuid[])',
      // P101p · credited conversions name the campaign but nothing names them.
      'DELETE FROM ad_offline_conversions WHERE organization_id = ANY($1::uuid[])',
      'DELETE FROM ad_conversion_keys WHERE organization_id = ANY($1::uuid[])',
      // P101l · variants have no children; an audience is unhooked from its campaigns first.
      'DELETE FROM ad_creative_variants WHERE organization_id = ANY($1::uuid[])',
      'UPDATE ad_campaigns SET audience_id = NULL WHERE organization_id = ANY($1::uuid[])',
      'DELETE FROM ad_audiences WHERE organization_id = ANY($1::uuid[])',
      `UPDATE ad_campaigns SET status = 'cancelled'
        WHERE organization_id = ANY($1::uuid[]) AND status NOT IN ('completed', 'cancelled')`,
      `UPDATE ad_contracts SET status = 'ended', ended_at = now(), end_note = 'e2e clean-up'
        WHERE organization_id = ANY($1::uuid[]) AND status <> 'ended'`,
      `DELETE FROM ad_invoices i WHERE i.organization_id = ANY($1::uuid[])
          AND NOT EXISTS (SELECT 1 FROM ad_contract_fees f WHERE f.invoice_id = i.id)
          AND NOT EXISTS (SELECT 1 FROM ad_daily_stats d WHERE d.invoice_id = i.id)`,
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
  } finally {
    await client.end();
  }
}

/** One organization's stored row, as the spec's assertions read it. */
export async function organizationRow(
  name: string,
): Promise<{ readonly id: string; readonly status: string } | undefined> {
  const client = await connect();
  try {
    const found = await client.query<{ id: string; status: string }>(
      `SELECT id, status FROM business_organizations WHERE name = $1`,
      [name],
    );
    return found.rows[0];
  } finally {
    await client.end();
  }
}

/**
 * A finished, failed delivery on an organization's data feed (P101h) — what a
 * receiver that answered 500 for a day leaves behind, and the only way to have
 * one without a worker and a receiver. No attempt row: the log is append-only
 * and a delivery with none is a legal state (it is the redeliver path's).
 */
export async function plantFailedDelivery(
  endpointId: string,
  topic: string,
  businessId: string,
): Promise<{ readonly id: string }> {
  const client = await connect();
  try {
    // The payload is the document `WebhookPayloadSchema` describes — what api-worker would have
    // signed — with the delivery's own id and event id, so the console's strict read parses it.
    const inserted = await client.query<{ id: string }>(
      `WITH ids AS (SELECT gen_random_uuid() AS id, gen_random_uuid() AS event_id)
       INSERT INTO webhook_deliveries
         (id, endpoint_id, event_id, topic, payload, status, attempts, cycle_attempts,
          next_attempt_at, last_status_code, finished_at)
       SELECT ids.id, $1, ids.event_id, $2,
              jsonb_build_object('id', ids.id, 'eventId', ids.event_id, 'topic', $2::text,
                                 'occurredAt', to_char(now() AT TIME ZONE 'UTC',
                                                       'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
                                 'businessId', $3::uuid, 'data', '{}'::jsonb),
              'failed', 0, 0, NULL, 500, now()
         FROM ids
       RETURNING id`,
      [endpointId, topic, businessId],
    );
    const id = inserted.rows[0]?.id;
    if (id === undefined) throw new Error('Could not plant a delivery');
    return { id };
  } finally {
    await client.end();
  }
}

export async function deliveryStatus(deliveryId: string): Promise<string | undefined> {
  const client = await connect();
  try {
    const found = await client.query<{ status: string }>(
      'SELECT status FROM webhook_deliveries WHERE id = $1',
      [deliveryId],
    );
    return found.rows[0]?.status;
  } finally {
    await client.end();
  }
}

/**
 * One routed lead in an organization's log (P101h). Routing runs in
 * `api-worker` off a delivered lead; the console only reads the log, so the
 * spec plants the row the listener would have written.
 */
export async function plantLeadRoute(options: {
  readonly organizationId: string;
  readonly businessId: string;
  readonly ruleIndex: number | null;
  readonly ruleName: string | null;
  readonly assigneeUserId: string | null;
}): Promise<void> {
  const client = await connect();
  try {
    await client.query(
      `INSERT INTO organization_lead_routes
         (organization_id, source, source_id, business_id, rule_index, rule_name, assignee_user_id)
       VALUES ($1, 'service_lead', gen_random_uuid(), $2, $3, $4, $5)`,
      [
        options.organizationId,
        options.businessId,
        options.ruleIndex,
        options.ruleName,
        options.assigneeUserId,
      ],
    );
  } finally {
    await client.end();
  }
}

/**
 * An offered advertising contract for an organization (P101i) — what an
 * administrator's offer writes (TASK-101j's console), from the first of this
 * month, monthly, net 30, selling a metered Showcase and a flat Spotlight
 * across every active location.
 */
export async function plantOfferedContract(
  organizationId: string,
): Promise<{ readonly id: string }> {
  const client = await connect();
  try {
    const inserted = await client.query<{ id: string }>(
      `INSERT INTO ad_contracts (organization_id, currency, timezone, invoice_period, net_days, starts_on, note)
       VALUES ($1, 'GBP', 'Europe/London', 'monthly', 30,
               date_trunc('month', now() AT TIME ZONE 'Europe/London')::date, 'Autumn brand push')
       RETURNING id`,
      [organizationId],
    );
    const id = inserted.rows[0]?.id;
    if (id === undefined) throw new Error('Could not plant a contract');
    await client.query(
      `INSERT INTO ad_contract_lines (contract_id, product, pricing, price_minor, daily_cap_minor)
       VALUES ($1, 'showcase', 'cpc', 45, 5000), ($1, 'spotlight', 'flat_monthly', 25000, NULL)`,
      [id],
    );
    return { id };
  } finally {
    await client.end();
  }
}

/** A failed invoice under the contract — what a declined net-terms charge leaves (P101i). */
export async function plantFailedAdInvoice(
  organizationId: string,
  contractId: string,
): Promise<{ readonly id: string }> {
  const client = await connect();
  try {
    const inserted = await client.query<{ id: string }>(
      `INSERT INTO ad_invoices
         (organization_id, contract_id, currency, period_start, period_end, amount_minor,
          spend_millis, status, attempts, due_at)
       VALUES ($1, $2, 'GBP', date_trunc('month', now())::date, date_trunc('month', now())::date,
               1234, 1234000, 'failed', 1, now())
       RETURNING id`,
      [organizationId, contractId],
    );
    const id = inserted.rows[0]?.id;
    if (id === undefined) throw new Error('Could not plant an invoice');
    return { id };
  } finally {
    await client.end();
  }
}

/**
 * An organization's running brand Showcase under an accepted contract (P101k) —
 * what P101i's flow leaves once review approves it. By SQL, because review is
 * the Super Admin's console and this spec is about what runs after it. Every
 * row obeys its CHECKs; the campaign is cancelled, never deleted, at clean-up.
 */
export async function plantRunningCampaign(options: {
  readonly organizationId: string;
  readonly ownerId: string;
  readonly name: string;
}): Promise<{ readonly contractId: string; readonly campaignId: string }> {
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
    const campaign = await client.query<{ id: string }>(
      `INSERT INTO ad_campaigns
         (organization_id, kind, status, name, objective, subject_type, subject_id, placements,
          targeting, currency, timezone, headline, cta, contract_line_id, enterprise_product)
       VALUES ($1, 'enterprise', 'active', $2, 'awareness', 'organization', $1, ARRAY['search'],
               '{}'::jsonb, 'GBP', 'Europe/London', $2, 'learn_more', $3, 'showcase')
       RETURNING id`,
      [options.organizationId, options.name, line.rows[0]?.id ?? ''],
    );
    return { contractId, campaignId: campaign.rows[0]?.id ?? '' };
  } finally {
    await client.end();
  }
}

/** A live tracking number on the campaign at one location — what a telephony purchase writes (P101k). */
export async function plantTrackingNumber(options: {
  readonly organizationId: string;
  readonly campaignId: string;
  readonly businessId: string;
}): Promise<{ readonly id: string; readonly number: string }> {
  const client = await connect();
  try {
    const number = `+4470${String(Date.now()).slice(-8)}`;
    const inserted = await client.query<{ id: string }>(
      `INSERT INTO ad_tracking_numbers
         (organization_id, campaign_id, business_id, number, provider, provider_ref)
       VALUES ($1, $2, $3, $4, 'planted', 'planted-e2e') RETURNING id`,
      [options.organizationId, options.campaignId, options.businessId, number],
    );
    return { id: inserted.rows[0]?.id ?? '', number };
  } finally {
    await client.end();
  }
}

/** The counter code's alphabet (`@jeiger/contracts` `AD_COUNTER_CODE_ALPHABET`). */
const COUNTER_CODE_ALPHABET = '23456789ABCDEFGHJKMNPQRSTVWXYZ';

/**
 * A sponsored click on an organization's unit drawn at `businessId`, and the
 * counter code its visitor asked for (q987 · TASK-101p) — what `ClickService`
 * and `POST /ads/counter-codes` write: the unit's memo (`ads:cv:<unit>`) and
 * the code both ways (`ads:cc:<code>`, `ads:ccu:<unit>`), for an hour.
 */
export async function plantCounterCode(options: {
  readonly organizationId: string;
  readonly campaignId: string;
  readonly businessId: string;
}): Promise<{ readonly unitId: string; readonly code: string }> {
  const url = process.env['REDIS_URL'];
  if (url === undefined || url.length === 0) throw new Error('REDIS_URL is required');
  const unitId = randomBytes(16).toString('base64url');
  const code = Array.from(randomBytes(8), (byte) =>
    COUNTER_CODE_ALPHABET.charAt(byte % COUNTER_CODE_ALPHABET.length),
  ).join('');
  const clickedAt = new Date(Date.now() - 60_000);
  // The campaign's own local day (`campaignDayOf` for the planted campaign's Europe/London).
  const day = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/London' }).format(clickedAt);
  const month = day.slice(0, 7);
  const memo = {
    campaignId: options.campaignId,
    organizationId: options.organizationId,
    placement: 'search',
    day,
    month,
    locationId: options.businessId,
    clickedAt: clickedAt.toISOString(),
  };
  const redis = new Redis(url, { maxRetriesPerRequest: 1, lazyConnect: true });
  try {
    await redis.connect();
    await redis.set(`ads:cv:${unitId}`, JSON.stringify(memo), 'EX', 3600);
    await redis.set(`ads:cc:${code}`, unitId, 'EX', 3600);
    await redis.set(`ads:ccu:${unitId}`, code, 'EX', 3600);
  } finally {
    redis.disconnect();
  }
  return { unitId, code };
}

/** The sources a unit's offline conversions were credited from, as stored. */
export async function offlineConversionSources(unitId: string): Promise<string[]> {
  const client = await connect();
  try {
    const found = await client.query<{ source: string }>(
      'SELECT source FROM ad_offline_conversions WHERE impression_id = $1',
      [unitId],
    );
    return found.rows.map((row) => row.source);
  } finally {
    await client.end();
  }
}

/** Whether a tracking number has been released, as stored. */
export async function trackingNumberReleased(numberId: string): Promise<boolean | undefined> {
  const client = await connect();
  try {
    const found = await client.query<{ released: boolean }>(
      'SELECT released_at IS NOT NULL AS released FROM ad_tracking_numbers WHERE id = $1',
      [numberId],
    );
    return found.rows[0]?.released;
  } finally {
    await client.end();
  }
}

/* ----------------------------------------------------- TASK-103d · dues */

/**
 * A Connect account that can be paid, as Stripe's `account.updated` webhook
 * leaves one — the plan write's precondition (`payouts_unavailable` without
 * it). The Stripe id is made up and never sent anywhere: nothing here
 * transfers money. The web giving spec plants the same row.
 */
export async function plantPayoutAccount(userId: string, tag: string): Promise<void> {
  const client = await connect();
  try {
    await client.query(
      `INSERT INTO payout_accounts (owner_type, owner_id, stripe_account_id, country,
                                    default_currency, status, charges_enabled, payouts_enabled,
                                    details_submitted)
       VALUES ('user', $1, $2, 'GB', 'GBP', 'enabled', true, true, true)`,
      [userId, `acct_e2e_${tag}_${randomBytes(6).toString('hex')}`],
    );
  } finally {
    await client.end();
  }
}

/** How many live payout accounts somebody has — what a refused onboarding must not have made. */
/** A listing's live payout accounts — PRD §12 q1051's press must write none locally. */
export async function businessPayoutAccountCount(businessId: string): Promise<number> {
  const client = await connect();
  try {
    const found = await client.query<{ count: string }>(
      `SELECT count(*) AS count FROM payout_accounts
        WHERE owner_type = 'business' AND owner_id = $1 AND disabled_at IS NULL`,
      [businessId],
    );
    return Number(found.rows[0]?.count ?? 0);
  } finally {
    await client.end();
  }
}

export async function payoutAccountCount(userId: string): Promise<number> {
  const client = await connect();
  try {
    const found = await client.query<{ count: string }>(
      `SELECT count(*) AS count FROM payout_accounts
        WHERE owner_type = 'user' AND owner_id = $1 AND disabled_at IS NULL`,
      [userId],
    );
    return Number(found.rows[0]?.count ?? 0);
  } finally {
    await client.end();
  }
}

/**
 * One member's dues in a state the console acts on, as the cycle leaves it:
 *
 * - `owing` — `past_due` with the period open and a retry scheduled, the
 *   `dues_fee` on top (a failed renewal);
 * - `paid` — `active` with the period paid through a succeeded `dues` charge on
 *   the `dues_fee` stream, the organizer the payee, not yet paid out.
 *
 * The provider reference is made up: a refund of it is asked of Stripe first,
 * which this deployment is not configured for, so nothing leaves the machine.
 */
export async function plantMemberDues(options: {
  readonly groupId: string;
  readonly userId: string;
  readonly organizerId: string;
  readonly state: 'owing' | 'paid';
  readonly amountMinor: number;
  readonly feeMinor: number;
  readonly currency: string;
}): Promise<{ duesId: string; chargeId: string }> {
  const total = options.amountMinor + options.feeMinor;
  const start = new Date(Date.now() - 2 * 86_400_000);
  const end = new Date(start.getTime() + 30 * 86_400_000);
  const client = await connect();
  try {
    const owing = options.state === 'owing';
    const { rows: dues } = await client.query<{ id: string }>(
      `INSERT INTO member_dues (group_id, user_id, status, currency, interval, anchor_day,
                                current_period_start, current_period_end, next_charge_at)
       VALUES ($1, $2, $3, $4, 'month', $5, $6, $7, $8)
       RETURNING id`,
      [
        options.groupId,
        options.userId,
        owing ? 'past_due' : 'active',
        options.currency,
        start.getUTCDate(),
        owing ? new Date(start.getTime() - 30 * 86_400_000) : start,
        owing ? start : end,
        owing ? new Date(Date.now() + 86_400_000) : end,
      ],
    );
    const duesId = dues[0]!.id;
    let paidTransactionId: string | null = null;
    if (!owing) {
      const { rows: charge } = await client.query<{ id: string }>(
        `INSERT INTO transactions (type, payer_id, payee_id, amount, fee_amount, currency, stream,
                                   surface, provider, provider_ref, status)
         VALUES ('dues', $1, $2, $3, $4, $5, 'dues_fee', 'checkout', 'stripe', $6, 'succeeded')
         RETURNING id`,
        [
          options.userId,
          options.organizerId,
          total,
          options.feeMinor,
          options.currency,
          `pi_e2e_${randomBytes(8).toString('hex')}`,
        ],
      );
      paidTransactionId = charge[0]!.id;
    }
    const { rows } = await client.query<{ id: string }>(
      `INSERT INTO member_dues_charges (dues_id, group_id, payer_user_id, payee_user_id, status,
                                        period_start, period_end, currency, amount_minor,
                                        fee_minor, total_minor, attempts, next_retry_at,
                                        paid_transaction_id, paid_at, payout_due_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, 1, $12, $13, $14, $15)
       RETURNING id`,
      [
        duesId,
        options.groupId,
        options.userId,
        options.organizerId,
        owing ? 'open' : 'paid',
        start,
        end,
        options.currency,
        options.amountMinor,
        options.feeMinor,
        total,
        owing ? new Date(Date.now() + 86_400_000) : null,
        paidTransactionId,
        owing ? null : new Date(),
        owing ? null : new Date(Date.now() + 72 * 3_600_000),
      ],
    );
    return { duesId, chargeId: rows[0]!.id };
  } finally {
    await client.end();
  }
}

/** What the server stored about a group's dues: the plan, each member's dues and each charge. */
export async function duesRowsOf(groupId: string): Promise<{
  plan: {
    status: string;
    amountMinor: number;
    currency: string;
    interval: string;
    trialDays: number;
  } | null;
  dues: Record<string, string>;
  charges: Record<string, string>;
}> {
  const client = await connect();
  try {
    const plan = await client.query<{
      status: string;
      amount_minor: string;
      currency: string;
      interval: string;
      trial_days: number;
    }>(
      `SELECT status, amount_minor, currency, interval, trial_days
         FROM group_dues_plans WHERE group_id = $1`,
      [groupId],
    );
    const dues = await client.query<{ id: string; status: string }>(
      `SELECT id, status FROM member_dues WHERE group_id = $1`,
      [groupId],
    );
    const charges = await client.query<{ id: string; status: string }>(
      `SELECT id, status FROM member_dues_charges WHERE group_id = $1`,
      [groupId],
    );
    const row = plan.rows[0];
    return {
      plan:
        row === undefined
          ? null
          : {
              status: row.status,
              amountMinor: Number(row.amount_minor),
              currency: row.currency,
              interval: row.interval,
              trialDays: row.trial_days,
            },
      dues: Object.fromEntries(dues.rows.map((entry) => [entry.id, entry.status])),
      charges: Object.fromEntries(charges.rows.map((entry) => [entry.id, entry.status])),
    };
  } finally {
    await client.end();
  }
}

/**
 * Retire the made-up Connect accounts a run planted. Dues rows stay: each keeps
 * an append-only transition log the database refuses to delete from, and every
 * planted name carries the spec's prefix (the web giving spec's rule).
 */
export async function cleanUpDuesFixtures(tag: string): Promise<void> {
  const client = await connect();
  try {
    await client.query(
      `UPDATE payout_accounts SET disabled_at = now(), payouts_enabled = false, status = 'disabled'
        WHERE stripe_account_id LIKE $1 AND disabled_at IS NULL`,
      [`acct_e2e_${tag}_%`],
    );
  } finally {
    await client.end();
  }
}

/* ------------------------------------- Certified Partner Program (TASK-106g) */

/**
 * An open program for a category, as the Super Admin console's builder
 * (TASK-106f) would have left it after Open — written directly because this
 * spec is the business's half. Two criteria, no fair-price ranges.
 */
export async function plantOpenProgram(options: {
  readonly categoryId: string;
  readonly name: string;
}): Promise<string> {
  const client = await connect();
  try {
    const inserted = await client.query<{ id: string }>(
      `INSERT INTO certified_programs (category_id, name, badge_label, criteria_json, state)
       VALUES ($1, $2, 'Certified', $3, 'open') RETURNING id`,
      [
        options.categoryId,
        options.name,
        JSON.stringify([
          { key: 'licensed', label: 'Holds a trade licence' },
          { key: 'insured', label: 'Carries liability insurance' },
        ]),
      ],
    );
    return inserted.rows[0]!.id;
  } finally {
    await client.end();
  }
}

/**
 * The program's `referral_commission` row: 10 % (1 000 basis points), keyed on
 * the program as `partner_id` (ADR-162) and tagged by `note` for cleanup.
 */
export async function plantReferralCommission(programId: string, note: string): Promise<void> {
  const client = await connect();
  try {
    await client.query(
      `INSERT INTO fee_schedule (stream, region, partner_id, effective_date, fee_type, value,
                                 currency, note)
       VALUES ('referral_commission', NULL, $1, '2026-01-01', 'pct', 1000, 'GBP', $2)`,
      [programId, note],
    );
  } finally {
    await client.end();
  }
}

export async function removeFeeRows(notePrefix: string): Promise<void> {
  const client = await connect();
  try {
    await client.query(`DELETE FROM fee_schedule WHERE note LIKE $1`, [`${notePrefix}%`]);
  } finally {
    await client.end();
  }
}

/** The business's live certification in a program, or `undefined`. */
export async function liveCertification(
  businessId: string,
  programId: string,
): Promise<
  { readonly id: string; readonly state: string; readonly billingStatus: string } | undefined
> {
  const client = await connect();
  try {
    const found = await client.query<{ id: string; state: string; billing_status: string }>(
      `SELECT id, state, billing_status FROM certifications
        WHERE business_id = $1 AND program_id = $2
          AND state IN ('applied', 'under_review', 'certified', 'suspended')`,
      [businessId, programId],
    );
    const row = found.rows[0];
    return row === undefined
      ? undefined
      : { id: row.id, state: row.state, billingStatus: row.billing_status };
  } finally {
    await client.end();
  }
}

/**
 * The business certified in the program — what an administrator's review,
 * passing audit and Certify leave (TASK-106f's console proves those). Moves a
 * live application, or plants a certified row when there is none, so every
 * test can stand alone (`workers: 1` re-runs `beforeAll` after a failure).
 */
export async function certifyBusiness(businessId: string, programId: string): Promise<string> {
  const live = await liveCertification(businessId, programId);
  const client = await connect();
  try {
    if (live !== undefined) {
      await client.query(
        `UPDATE certifications SET state = 'certified', certified_at = now(), decided_at = now(),
                                   updated_at = now()
          WHERE id = $1`,
        [live.id],
      );
      return live.id;
    }
    const inserted = await client.query<{ id: string }>(
      `INSERT INTO certifications (program_id, business_id, state, certified_at, decided_at)
       VALUES ($1, $2, 'certified', now(), now()) RETURNING id`,
      [programId, businessId],
    );
    return inserted.rows[0]!.id;
  } finally {
    await client.end();
  }
}

/**
 * A referred job waiting for its value, as the won-lead listener opens it on
 * `api-worker`. Written directly: the listener needs the worker and a whole
 * Request-a-Quote round, which `quotes.spec.ts` already drives.
 */
export async function plantAwaitingJob(input: {
  readonly programId: string;
  readonly certificationId: string;
  readonly businessId: string;
}): Promise<string> {
  const client = await connect();
  try {
    const job = await client.query<{ id: string }>(
      `INSERT INTO referral_jobs (program_id, certification_id, business_id, lead_id, region, won_at)
       VALUES ($1, $2, $3, gen_random_uuid(), 'GB', now() - interval '3 days')
       RETURNING id`,
      [input.programId, input.certificationId, input.businessId],
    );
    return job.rows[0]!.id;
  } finally {
    await client.end();
  }
}

export async function referralJobState(id: string): Promise<{
  readonly state: string;
  readonly valueMinor: number | null;
  readonly currency: string | null;
  readonly entries: readonly { readonly kind: string; readonly amountMinor: number }[];
}> {
  const client = await connect();
  try {
    const job = await client.query<{
      state: string;
      value_minor: string | null;
      currency: string | null;
    }>(`SELECT state, value_minor, currency FROM referral_jobs WHERE id = $1`, [id]);
    const entries = await client.query<{ kind: string; amount_minor: string }>(
      `SELECT kind, amount_minor FROM referral_commission_entries
        WHERE job_id = $1 ORDER BY created_at, id`,
      [id],
    );
    const row = job.rows[0]!;
    return {
      state: row.state,
      valueMinor: row.value_minor === null ? null : Number(row.value_minor),
      currency: row.currency === null ? null : row.currency.trim(),
      entries: entries.rows.map((entry) => ({
        kind: entry.kind,
        amountMinor: Number(entry.amount_minor),
      })),
    };
  } finally {
    await client.end();
  }
}

/**
 * A failed membership-only statement and the certification `past_due` — what
 * the hourly billing run leaves when nobody pays (ADR-163). Written directly:
 * the run is a worker job. The membership cites a made-up fee row (the CHECK
 * wants one; nothing reads it back).
 */
export async function plantFailedStatement(input: {
  readonly programId: string;
  readonly certificationId: string;
  readonly businessId: string;
  readonly month: string;
}): Promise<string> {
  const client = await connect();
  try {
    const statement = await client.query<{ id: string }>(
      `INSERT INTO partner_statements (certification_id, program_id, business_id, month, currency,
                                       membership_minor, membership_fee_schedule_id,
                                       commission_minor, credit_brought_minor, amount_minor,
                                       credit_carried_minor, status, attempts, last_error)
       VALUES ($1, $2, $3, $4, 'GBP', 2500, gen_random_uuid(), 0, 0, 2500, 0, 'failed', 1,
               'no_billing_member')
       RETURNING id`,
      [input.certificationId, input.programId, input.businessId, input.month],
    );
    await client.query(`UPDATE certifications SET billing_status = 'past_due' WHERE id = $1`, [
      input.certificationId,
    ]);
    return statement.rows[0]!.id;
  } finally {
    await client.end();
  }
}

/** Who pays the business's partner statements, as stored. */
export async function partnerBillingUser(businessId: string): Promise<string | null> {
  const client = await connect();
  try {
    const found = await client.query<{ billing_user_id: string | null }>(
      `SELECT billing_user_id FROM partner_billing_accounts WHERE business_id = $1`,
      [businessId],
    );
    return found.rows[0]?.billing_user_id ?? null;
  } finally {
    await client.end();
  }
}

/* ------------------------------------------------ Affiliate links (TASK-106p) */

/** A live product on a listing — what a visitor can buy and a partner can link. */
export async function plantLiveProduct(options: {
  readonly businessId: string;
  readonly slug: string;
  readonly name: string;
}): Promise<string> {
  const client = await connect();
  try {
    const inserted = await client.query<{ id: string }>(
      `INSERT INTO products (business_id, slug, name, currency, price_minor, status, featured,
                             images, description)
       VALUES ($1, $2, $3, 'GBP', 2000, 'active', false, '{}'::uuid[], 'A thing you can buy.')
       RETURNING id`,
      [options.businessId, options.slug, options.name],
    );
    return inserted.rows[0]!.id;
  } finally {
    await client.end();
  }
}

/** The business's live (not terminated) affiliate partner, or `undefined`. */
export async function livePartnerOf(
  businessId: string,
): Promise<{ readonly id: string; readonly state: string; readonly country: string } | undefined> {
  const client = await connect();
  try {
    const found = await client.query<{ id: string; state: string; country: string }>(
      `SELECT id, state, country FROM partners WHERE business_id = $1 AND state <> 'terminated'`,
      [businessId],
    );
    return found.rows[0];
  } finally {
    await client.end();
  }
}

/**
 * The business an active affiliate partner with a contract in force — what an
 * administrator's Activate and a contract's Activate leave (TASK-106l's
 * console proves those). Moves a live application, or plants an active
 * partner when there is none, so every test can stand alone (`workers: 1`
 * re-runs `beforeAll` after a failure).
 */
export async function activateAffiliatePartner(
  businessId: string,
  cookieWindowDays = 30,
): Promise<string> {
  const live = await livePartnerOf(businessId);
  const client = await connect();
  try {
    let partnerId = live?.id;
    if (partnerId === undefined) {
      const inserted = await client.query<{ id: string }>(
        `INSERT INTO partners (kind, name, country, business_id, state)
         VALUES ('affiliate', 'p106p partner', 'GB', $1, 'active') RETURNING id`,
        [businessId],
      );
      partnerId = inserted.rows[0]!.id;
    } else {
      await client.query(
        `UPDATE partners SET state = 'active', state_reason = NULL, updated_at = now() WHERE id = $1`,
        [partnerId],
      );
    }
    const contract = await client.query(
      `SELECT 1 FROM partner_contracts WHERE partner_id = $1 AND state = 'active'`,
      [partnerId],
    );
    if (contract.rowCount === 0) {
      await client.query(
        `INSERT INTO partner_contracts (partner_id, state, starts_at, cookie_window_days,
                                        attribution_model, activated_at)
         VALUES ($1, 'active', now() - interval '1 day', $2, 'last_click', now())`,
        [partnerId, cookieWindowDays],
      );
    }
    return partnerId;
  } finally {
    await client.end();
  }
}

export interface AffiliateLinkRow {
  readonly id: string;
  readonly code: string;
  readonly targetKind: string;
  readonly targetId: string;
  readonly label: string | null;
  readonly disabled: boolean;
}

/** A partner's links, newest first. */
export async function affiliateLinkRows(partnerId: string): Promise<readonly AffiliateLinkRow[]> {
  const client = await connect();
  try {
    const found = await client.query<{
      id: string;
      code: string;
      target_kind: string;
      target_id: string;
      label: string | null;
      disabled_at: Date | null;
    }>(
      `SELECT id, code, target_kind, target_id, label, disabled_at FROM affiliate_links
        WHERE partner_id = $1 ORDER BY created_at DESC, id DESC`,
      [partnerId],
    );
    return found.rows.map((row) => ({
      id: row.id,
      code: row.code,
      targetKind: row.target_kind,
      targetId: row.target_id,
      label: row.label,
      disabled: row.disabled_at !== null,
    }));
  } finally {
    await client.end();
  }
}

/**
 * Two conversions on a planted link, as the gift listener on `api-worker`
 * leaves them (ADR-164 §5): a £20.00 gift **credited** with a £2.00 accrual
 * under made-up 10 % terms, and a £15.00 gift **refused** as a self-referral.
 * Written directly: attribution needs a paid gift and the worker. The
 * conversions and the accrual are append-only and stay (the run's own partner
 * and business carry them).
 */
export async function plantAffiliateConversions(input: {
  readonly partnerId: string;
  readonly productId: string;
  readonly sellerBusinessId: string;
  readonly code: string;
}): Promise<{ readonly credited: string; readonly refused: string }> {
  const client = await connect();
  try {
    const link = await client.query<{ id: string }>(
      `INSERT INTO affiliate_links (partner_id, code, target_kind, target_id, business_id, label)
       VALUES ($1, $2, 'product', $3, $4, 'planted') RETURNING id`,
      [input.partnerId, input.code, input.productId, input.sellerBusinessId],
    );
    const linkId = link.rows[0]!.id;
    const click = await client.query<{ id: string }>(
      `INSERT INTO affiliate_clicks (link_id, partner_id, surface, clicked_at, expires_at)
       VALUES ($1, $2, 'web', now() - interval '2 days', now() + interval '28 days')
       RETURNING id`,
      [linkId, input.partnerId],
    );
    const clickId = click.rows[0]!.id;
    const terms = {
      feeScheduleId: '00000000-0000-4000-8000-0000000106a0',
      feeType: 'pct',
      value: 1000,
      tiers: null,
      min: null,
      max: null,
      currency: 'GBP',
    };
    const credited = await client.query<{ id: string }>(
      `INSERT INTO affiliate_conversions (source, source_id, click_id, link_id, partner_id,
                                          target_kind, product_id, business_id, region,
                                          amount_minor, currency, clicked_at, occurred_at,
                                          state, fee_terms_json)
       VALUES ('gift', gen_random_uuid(), $1, $2, $3, 'product', $4, $5, 'GB', 2000, 'GBP',
               now() - interval '2 days', now() - interval '1 day', 'attributed', $6)
       RETURNING id`,
      [
        clickId,
        linkId,
        input.partnerId,
        input.productId,
        input.sellerBusinessId,
        JSON.stringify(terms),
      ],
    );
    const creditedId = credited.rows[0]!.id;
    await client.query(
      `INSERT INTO affiliate_commission_entries (conversion_id, partner_id, kind, amount_minor,
                                                 currency)
       VALUES ($1, $2, 'accrual', 200, 'GBP')`,
      [creditedId, input.partnerId],
    );
    const refused = await client.query<{ id: string }>(
      `INSERT INTO affiliate_conversions (source, source_id, click_id, link_id, partner_id,
                                          target_kind, product_id, business_id, region,
                                          amount_minor, currency, clicked_at, occurred_at,
                                          state, refusal_reason)
       VALUES ('gift', gen_random_uuid(), $1, $2, $3, 'product', $4, $5, 'GB', 1500, 'GBP',
               now() - interval '2 days', now() - interval '12 hours', 'refused', 'self_referral')
       RETURNING id`,
      [clickId, linkId, input.partnerId, input.productId, input.sellerBusinessId],
    );
    return { credited: creditedId, refused: refused.rows[0]!.id };
  } finally {
    await client.end();
  }
}

/* ------------------------- network reach and email placements (P106q · MON-3) */

/**
 * A draft auction campaign of the listing's own, in GBP — what a booking and
 * an opt-in name. Drafts can still run, so both accept it; the wizard that
 * would make one is `ads.spec.ts`'s criterion, not this spec's.
 */
export async function plantAuctionCampaign(options: {
  readonly businessId: string;
  readonly name: string;
}): Promise<string> {
  const client = await connect();
  try {
    const inserted = await client.query<{ id: string }>(
      `INSERT INTO ad_campaigns
         (business_id, kind, status, name, objective, subject_type, subject_id, placements,
          targeting, bid_model, bid_minor, daily_budget_minor, currency, timezone, headline, cta)
       VALUES ($1, 'auction', 'draft', $2, 'awareness', 'business', $1, ARRAY['search'],
               '{}'::jsonb, 'cpc', 50, 1000, 'GBP', 'Europe/London', $2, 'learn_more')
       RETURNING id`,
      [options.businessId, options.name],
    );
    return inserted.rows[0]!.id;
  } finally {
    await client.end();
  }
}

/** What `openEmailSlot` found, so `restoreEmailSlot` can put exactly that back. */
export interface EmailSlotRestore {
  readonly slotId: string;
  /** `null` when this run created the slot. */
  readonly previousStatus: string | null;
  readonly previousName: string;
}

/**
 * The newsletter's top slot, open under a run name. There is one slot per
 * template and position (a unique index), so an existing one is reused and
 * restored; a slot this run created is left **closed** afterwards, because
 * bookings — never deleted — reference it.
 */
export async function openEmailSlot(name: string): Promise<EmailSlotRestore> {
  const client = await connect();
  try {
    const before = await client.query<{ id: string; status: string; name: string }>(
      `SELECT id, status, name FROM email_ad_slots
        WHERE template_key = 'marketing.campaign' AND position = 'top'`,
    );
    const found = before.rows[0];
    if (found !== undefined) {
      await client.query(`UPDATE email_ad_slots SET status = 'open', name = $2 WHERE id = $1`, [
        found.id,
        name,
      ]);
      return { slotId: found.id, previousStatus: found.status, previousName: found.name };
    }
    const created = await client.query<{ id: string }>(
      `INSERT INTO email_ad_slots (template_key, position, name, status)
       VALUES ('marketing.campaign', 'top', $1, 'open') RETURNING id`,
      [name],
    );
    return { slotId: created.rows[0]!.id, previousStatus: null, previousName: name };
  } finally {
    await client.end();
  }
}

export async function restoreEmailSlot(previous: EmailSlotRestore): Promise<void> {
  const client = await connect();
  try {
    await client.query(`UPDATE email_ad_slots SET status = $2, name = $3 WHERE id = $1`, [
      previous.slotId,
      previous.previousStatus ?? 'closed',
      previous.previousName,
    ]);
  } finally {
    await client.end();
  }
}

/**
 * The global `ad_email` row: £4.00 per thousand sends, `fixed`, tagged by
 * `note` for `removeFeeRows` (a booking keeps its own copy of the terms).
 */
export async function plantAdEmailPrice(note: string): Promise<void> {
  const client = await connect();
  try {
    await client.query(
      `INSERT INTO fee_schedule (stream, region, effective_date, fee_type, value, currency, note)
       VALUES ('ad_email', NULL, '2026-01-01', 'fixed', 400, 'GBP', $1)`,
      [note],
    );
  } finally {
    await client.end();
  }
}

/** The campaign's opt-in row, or `undefined` — the assertion is the row. */
export async function networkOptIn(
  campaignId: string,
): Promise<{ withdrawn: boolean } | undefined> {
  const client = await connect();
  try {
    const rows = await client.query<{ withdrawn: boolean }>(
      `SELECT withdrawn_at IS NOT NULL AS withdrawn FROM ad_syndication_optins
        WHERE campaign_id = $1`,
      [campaignId],
    );
    return rows.rows[0];
  } finally {
    await client.end();
  }
}

/**
 * An active network the campaign runs at, and one reported day there — what
 * the sweep and the daily ingest would write once an adapter exists (none
 * ships, PRD §12 q1125). Unpriced, so the share is 0 and nothing about the
 * network's terms is planted. The day is never deleted (a trigger), so the
 * network stays too; `retirePlantedNetworks` retires it.
 */
export async function plantNetworkDelivery(options: {
  readonly campaignId: string;
  readonly key: string;
  readonly name: string;
}): Promise<string> {
  const client = await connect();
  try {
    const network = await client.query<{ id: string }>(
      `INSERT INTO ad_networks (key, name, adapter, status, activated_at)
       VALUES ($1, $2, $1, 'active', now()) RETURNING id`,
      [options.key, options.name],
    );
    const networkId = network.rows[0]!.id;
    await client.query(
      `INSERT INTO ad_syndications (campaign_id, network_id, status, external_ref, synced_at)
       VALUES ($1, $2, 'synced', $3, now())`,
      [options.campaignId, networkId, `ext-${options.key}`],
    );
    await client.query(
      `INSERT INTO ad_syndication_daily (network_id, campaign_id, day, impressions, clicks,
                                         currency, gross_minor, network_share_minor, net_minor)
       VALUES ($1, $2, (now() AT TIME ZONE 'UTC')::date - 1, 1200, 34, 'GBP', 123, 0, 123)`,
      [networkId, options.campaignId],
    );
    return networkId;
  } finally {
    await client.end();
  }
}

export async function retirePlantedNetworks(keyPrefix: string): Promise<void> {
  const client = await connect();
  try {
    await client.query(
      `UPDATE ad_networks SET status = 'retired', retired_at = now()
        WHERE key LIKE $1 AND status <> 'retired'`,
      [`${keyPrefix}%`],
    );
  } finally {
    await client.end();
  }
}

/** A listing's email bookings as stored, newest first. */
export async function emailBookingRows(businessId: string): Promise<
  readonly {
    readonly id: string;
    readonly status: string;
    readonly maxSends: number;
    readonly pricePerThousandMinor: number;
  }[]
> {
  const client = await connect();
  try {
    const rows = await client.query<{
      id: string;
      status: string;
      max_sends: number;
      price: string;
    }>(
      `SELECT id, status, max_sends, price_per_thousand_minor AS price FROM email_ad_bookings
        WHERE business_id = $1 ORDER BY created_at DESC`,
      [businessId],
    );
    return rows.rows.map((row) => ({
      id: row.id,
      status: row.status,
      maxSends: row.max_sends,
      pricePerThousandMinor: Number(row.price),
    }));
  } finally {
    await client.end();
  }
}

/** An administrator's rejection, as the console would record it (TASK-106n draws that console). */
export async function rejectEmailBooking(bookingId: string, note: string): Promise<void> {
  const client = await connect();
  try {
    await client.query(
      `UPDATE email_ad_bookings SET status = 'rejected', decided_at = now(), decision_note = $2
        WHERE id = $1`,
      [bookingId, note],
    );
  } finally {
    await client.end();
  }
}

/* ------------------------------------------- data licensing (TASK-106r · MON-3) */

/**
 * A published dataset over `content.reviews`, as the console would publish it
 * (TASK-106m draws that console). Licences and releases reference it and are
 * append-only, so it is retired rather than deleted (`retirePlantedDatasets`).
 */
export async function plantPublishedDataset(options: {
  readonly key: string;
  readonly title: string;
  readonly dimensions: readonly string[];
  readonly k: number;
}): Promise<string> {
  const client = await connect();
  try {
    const rows = await client.query<{ id: string }>(
      `INSERT INTO datasets (key, title, description, source, dimensions, measures, k, status, published_at)
       VALUES ($1, $2, 'Published reviews, counted by kind and rating.', 'content.reviews',
               $3::text[], ARRAY['reviews'], $4, 'published', now())
       RETURNING id`,
      [options.key, options.title, options.dimensions, options.k],
    );
    const id = rows.rows[0]?.id;
    if (id === undefined) throw new Error('No dataset was planted.');
    return id;
  } finally {
    await client.end();
  }
}

export async function retirePlantedDatasets(keyPrefix: string): Promise<void> {
  const client = await connect();
  try {
    await client.query(
      `UPDATE datasets SET status = 'retired', retired_at = now(), updated_at = now()
        WHERE key LIKE $1 AND status <> 'retired'`,
      [`${keyPrefix}%`],
    );
  } finally {
    await client.end();
  }
}

/**
 * Published reviews by people who are not accounts, each with a consent answer
 * (`null`: never answered). Reviews and consents name no account by foreign
 * key, so made-up subjects keep the release's counts this run's own.
 */
export async function plantConsentedReviews(
  reviews: readonly {
    readonly userId: string;
    readonly entityType: 'business' | 'product' | 'event' | 'group';
    readonly entityId: string;
    readonly rating: number;
    readonly granted: boolean | null;
  }[],
): Promise<void> {
  const client = await connect();
  try {
    for (const review of reviews) {
      // oxlint-disable-next-line no-await-in-loop -- a handful of rows, in order.
      await client.query(
        `INSERT INTO reviews (entity_type, entity_id, user_id, rating, status)
         VALUES ($1, $2, $3, $4, 'published')`,
        [review.entityType, review.entityId, review.userId, review.rating],
      );
      if (review.granted !== null) {
        // oxlint-disable-next-line no-await-in-loop -- a handful of rows, in order.
        await client.query(
          `INSERT INTO data_licensing_consents (user_id, granted) VALUES ($1, $2)
           ON CONFLICT (user_id) DO UPDATE SET granted = EXCLUDED.granted, decided_at = now()`,
          [review.userId, review.granted],
        );
      }
    }
  } finally {
    await client.end();
  }
}

export async function cleanUpConsentedReviews(userIds: readonly string[]): Promise<void> {
  if (userIds.length === 0) return;
  const client = await connect();
  try {
    await client.query(`DELETE FROM reviews WHERE user_id = ANY($1::uuid[])`, [userIds]);
    await client.query(`DELETE FROM data_licensing_consents WHERE user_id = ANY($1::uuid[])`, [
      userIds,
    ]);
  } finally {
    await client.end();
  }
}

/**
 * An administrator's offer on a requested licence, as the console would make it (TASK-106m).
 *
 * It starts a day ago, but never before this UTC month: on the 1st a day ago is
 * last month, the licence then owes two periods, and the spec's one free
 * invoice is two (CI red all of 2026-11-01).
 */
export async function offerDataLicence(
  licenceId: string,
  terms: { readonly priceMinor: number; readonly currency: string; readonly text: string },
): Promise<void> {
  const client = await connect();
  try {
    await client.query(
      `UPDATE data_licences
          SET status = 'offered', starts_at = GREATEST(now() - interval '1 day', date_trunc('month', now(), 'UTC')),
              ends_at = now() + interval '90 days', price_minor = $2, currency = $3, terms = $4,
              offered_at = now(), updated_at = now()
        WHERE id = $1`,
      [licenceId, terms.priceMinor, terms.currency, terms.text],
    );
  } finally {
    await client.end();
  }
}

/** A business's licences as stored, newest first. */
export async function dataLicenceRows(businessId: string): Promise<
  readonly {
    readonly id: string;
    readonly datasetId: string;
    readonly status: string;
    readonly purpose: string;
    readonly delivery: string;
    readonly cadence: string | null;
    readonly requestedBy: string | null;
    readonly acceptedBy: string | null;
  }[]
> {
  const client = await connect();
  try {
    const rows = await client.query<{
      id: string;
      dataset_id: string;
      status: string;
      purpose: string;
      delivery: string;
      cadence: string | null;
      requested_by: string | null;
      accepted_by: string | null;
    }>(
      `SELECT id, dataset_id, status, purpose, delivery, cadence, requested_by, accepted_by
         FROM data_licences WHERE business_id = $1 ORDER BY requested_at DESC, id DESC`,
      [businessId],
    );
    return rows.rows.map((row) => ({
      id: row.id,
      datasetId: row.dataset_id,
      status: row.status,
      purpose: row.purpose,
      delivery: row.delivery,
      cadence: row.cadence,
      requestedBy: row.requested_by,
      acceptedBy: row.accepted_by,
    }));
  } finally {
    await client.end();
  }
}

/** A licence's releases as stored, and every recorded read of them. */
export async function dataReleaseRows(licenceId: string): Promise<{
  readonly releases: readonly {
    readonly id: string;
    readonly period: string;
    readonly rowCount: number;
    readonly suppressedCells: number;
    readonly checksum: string;
    readonly rows: unknown;
  }[];
  readonly downloads: readonly { readonly userId: string | null; readonly format: string }[];
}> {
  const client = await connect();
  try {
    const releases = await client.query<{
      id: string;
      period: string;
      row_count: number;
      suppressed_cells: number;
      checksum: string;
      rows_json: unknown;
    }>(
      `SELECT id, period, row_count, suppressed_cells, checksum, rows_json
         FROM data_releases WHERE licence_id = $1 ORDER BY created_at DESC`,
      [licenceId],
    );
    const downloads = await client.query<{ user_id: string | null; format: string }>(
      `SELECT user_id, format FROM data_release_downloads WHERE licence_id = $1
        ORDER BY downloaded_at ASC, id ASC`,
      [licenceId],
    );
    return {
      releases: releases.rows.map((row) => ({
        id: row.id,
        period: row.period,
        rowCount: row.row_count,
        suppressedCells: row.suppressed_cells,
        checksum: row.checksum,
        rows: row.rows_json,
      })),
      downloads: downloads.rows.map((row) => ({ userId: row.user_id, format: row.format })),
    };
  } finally {
    await client.end();
  }
}

/* --------------------------------- data licence invoices (TASK-106t · MON-3) */

/**
 * An active, priced monthly feed whose payer is gone (`payer_user_id` null —
 * what erasure leaves, ADR-168 §4) and this month's invoice failed for it
 * (`no_billing_member`), so the licence is `past_due`: the state the hourly
 * run reaches on its own, planted because that run is `api-worker`'s and
 * charging needs Stripe. The term starts at this UTC month's first instant,
 * so the run owes no other period whatever day the spec runs.
 */
export async function plantPastDueLicence(options: {
  readonly businessId: string;
  readonly datasetId: string;
  readonly acceptedBy: string;
  readonly priceMinor: number;
  readonly currency: string;
}): Promise<{ readonly licenceId: string; readonly invoiceId: string; readonly period: string }> {
  const client = await connect();
  try {
    await client.query('BEGIN');
    const licence = await client.query<{ id: string; period: string }>(
      `INSERT INTO data_licences (dataset_id, business_id, status, purpose, delivery, cadence,
                                  starts_at, ends_at, price_minor, currency, terms,
                                  requested_by, accepted_by, requested_at, offered_at, accepted_at,
                                  billing_status, payer_user_id)
       VALUES ($1, $2, 'active', 'Monthly demand benchmarking for the business.',
               'feed', 'monthly', date_trunc('month', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC',
               now() + interval '120 days', $3, $4, 'Internal benchmarking only; no resale.',
               $5, $5, now() - interval '2 days', now() - interval '2 days', now() - interval '1 day',
               'past_due', NULL)
       RETURNING id, to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM') AS period`,
      [
        options.datasetId,
        options.businessId,
        options.priceMinor,
        options.currency,
        options.acceptedBy,
      ],
    );
    const { id: licenceId, period } = licence.rows[0]!;
    const invoice = await client.query<{ id: string }>(
      `INSERT INTO data_licence_invoices (licence_id, business_id, period, currency, price_minor,
                                          amount_minor, payer_user_id, status, attempts, last_error)
       VALUES ($1, $2, $3, $4, $5, $5, NULL, 'failed', 1, 'no_billing_member')
       RETURNING id`,
      [licenceId, options.businessId, period, options.currency, options.priceMinor],
    );
    await client.query('COMMIT');
    return { licenceId, invoiceId: invoice.rows[0]!.id, period };
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    await client.end();
  }
}

/** A licence's billing as stored: its standing and payer, and each invoice. */
export async function dataLicenceBilling(licenceId: string): Promise<{
  readonly billingStatus: string;
  readonly payerUserId: string | null;
  readonly invoices: readonly {
    readonly id: string;
    readonly period: string;
    readonly status: string;
    readonly attempts: number;
    readonly transactionId: string | null;
  }[];
}> {
  const client = await connect();
  try {
    const licence = await client.query<{ billing_status: string; payer_user_id: string | null }>(
      `SELECT billing_status, payer_user_id FROM data_licences WHERE id = $1`,
      [licenceId],
    );
    const invoices = await client.query<{
      id: string;
      period: string;
      status: string;
      attempts: number;
      transaction_id: string | null;
    }>(
      `SELECT id, period, status, attempts, transaction_id
         FROM data_licence_invoices WHERE licence_id = $1 ORDER BY created_at, id`,
      [licenceId],
    );
    return {
      billingStatus: licence.rows[0]?.billing_status ?? 'missing',
      payerUserId: licence.rows[0]?.payer_user_id ?? null,
      invoices: invoices.rows.map((row) => ({
        id: row.id,
        period: row.period,
        status: row.status,
        attempts: row.attempts,
        transactionId: row.transaction_id,
      })),
    };
  } finally {
    await client.end();
  }
}

/**
 * The by-hand attempt `DataLicenceInvoicesService.payByHand` records before
 * Stripe answers — the claimed attempt and its `pending` `data_licence`
 * ledger row on the intent — planted because creating the intent needs a
 * Stripe account this machine does not have. The intent id exists nowhere;
 * only the signed webhook below ever names it.
 */
export async function plantByHandAttempt(options: {
  readonly invoiceId: string;
  readonly payerUserId: string;
}): Promise<{ readonly transactionId: string; readonly intentId: string }> {
  const intentId = `pi_e2e_${randomBytes(9).toString('hex')}`;
  const client = await connect();
  try {
    await client.query('BEGIN');
    const invoice = await client.query<{
      licence_id: string;
      business_id: string;
      period: string;
      currency: string;
      amount_minor: string;
    }>(
      `SELECT licence_id, business_id, period, currency, amount_minor
         FROM data_licence_invoices WHERE id = $1 AND status = 'failed' FOR UPDATE`,
      [options.invoiceId],
    );
    const row = invoice.rows[0];
    if (row === undefined) throw new Error('The invoice is not failed: nothing to pay by hand.');
    const transaction = await client.query<{ id: string }>(
      `INSERT INTO transactions (type, payer_id, amount, fee_amount, tax_amount, currency, stream,
                                 surface, provider, provider_ref, status, metadata)
       VALUES ('data_licence', $1, $2, $2, 0, $3, 'data_licence', 'dashboard', 'stripe', $4,
               'pending', $5)
       RETURNING id`,
      [
        options.payerUserId,
        row.amount_minor,
        row.currency,
        intentId,
        JSON.stringify({
          licence_id: row.licence_id,
          period: row.period,
          data_licence_invoice: options.invoiceId,
          business_id: row.business_id,
          confirm: 'on_session',
        }),
      ],
    );
    const transactionId = transaction.rows[0]!.id;
    await client.query(
      `UPDATE data_licence_invoices
          SET attempts = attempts + 1, transaction_id = $2, updated_at = now()
        WHERE id = $1`,
      [options.invoiceId, transactionId],
    );
    await client.query('COMMIT');
    return { transactionId, intentId };
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    await client.end();
  }
}

/**
 * Where the spec delivers Stripe's `payment_intent.succeeded`, and the secret
 * it signs with. Both are the test's own: a **second** api-core started for
 * the run with `STRIPE_WEBHOOK_SECRET` set to a value generated for it (the
 * receptionist's rule — no real secret is read), on its own port, so the
 * dashboard's :3001 is left alone. Unset, the paying half skips.
 */
export const STRIPE_E2E_WEBHOOK_URL = process.env['STRIPE_E2E_WEBHOOK_URL'];
const STRIPE_E2E_WEBHOOK_SECRET = process.env['STRIPE_E2E_WEBHOOK_SECRET'];

export const STRIPE_WEBHOOK_REQUIRED =
  'The paying half signs a Stripe webhook, so start a second api-core with PORT=3011 and ' +
  'STRIPE_WEBHOOK_SECRET=whsec_<random, made up for the run>, and export ' +
  'STRIPE_E2E_WEBHOOK_URL=http://127.0.0.1:3011/api/v1/webhooks/stripe and ' +
  'STRIPE_E2E_WEBHOOK_SECRET to the same secret.';

export function stripeWebhookConfigured(): boolean {
  return STRIPE_E2E_WEBHOOK_URL !== undefined && STRIPE_E2E_WEBHOOK_SECRET !== undefined;
}

/**
 * Deliver `payment_intent.succeeded` for an intent, signed as Stripe signs
 * (`t=<unix>,v1=HMAC-SHA256(secret, "<t>.<body>")`), carrying the metadata key
 * the data licence announcer reads the invoice back from.
 */
export async function deliverIntentSucceeded(options: {
  readonly intentId: string;
  readonly amountMinor: number;
  readonly currency: string;
  readonly metadata: Readonly<Record<string, string>>;
}): Promise<{ readonly status: number; readonly body: string }> {
  if (STRIPE_E2E_WEBHOOK_URL === undefined || STRIPE_E2E_WEBHOOK_SECRET === undefined) {
    throw new Error(STRIPE_WEBHOOK_REQUIRED);
  }
  const body = JSON.stringify({
    id: `evt_e2e_${randomBytes(9).toString('hex')}`,
    object: 'event',
    type: 'payment_intent.succeeded',
    created: Math.floor(Date.now() / 1000),
    livemode: false,
    data: {
      object: {
        id: options.intentId,
        object: 'payment_intent',
        amount: options.amountMinor,
        currency: options.currency.toLowerCase(),
        status: 'succeeded',
        metadata: options.metadata,
      },
    },
  });
  const timestamp = Math.floor(Date.now() / 1000);
  const signature = createHmac('sha256', STRIPE_E2E_WEBHOOK_SECRET)
    .update(`${timestamp}.${body}`, 'utf8')
    .digest('hex');
  const response = await fetch(STRIPE_E2E_WEBHOOK_URL, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'stripe-signature': `t=${timestamp},v1=${signature}`,
    },
    body,
  });
  return { status: response.status, body: await response.text() };
}

/* ----------------------------------------- affiliate payouts (TASK-106u · MON-4) */

/**
 * A payout P106i's hourly run made and could not transfer — the business has
 * no Connect account (`no_payout_account`). Planted: the run is
 * `api-worker`'s, gated on config this machine leaves unset, and transfers
 * need Stripe. It claims no entry, so the earnings stay in the balance.
 * Append-only; it stays under the run's partner.
 */
export async function plantFailedAffiliatePayout(input: {
  readonly partnerId: string;
  readonly amountMinor: number;
  readonly currency: string;
}): Promise<string> {
  const client = await connect();
  try {
    const payout = await client.query<{ id: string }>(
      `INSERT INTO affiliate_payouts (partner_id, currency, amount_minor, status, attempts, last_error)
       VALUES ($1, $2, $3, 'failed', 1, 'no_payout_account') RETURNING id`,
      [input.partnerId, input.currency, input.amountMinor],
    );
    return payout.rows[0]!.id;
  } finally {
    await client.end();
  }
}

/* --------------------------------------- TASK-107f · White-label brands, MON-4 */

/**
 * A `brand`-kind partner that **is** this business, active, and a brand it
 * operates in the given state — an administrator's acts (TASK-107e's console:
 * `/admin/partners`, `/admin/brands`), planted because this dashboard has no
 * staff session to make them with. Partners and brands are kept like
 * `admin_audit` rows (a retired brand is immutable), under the run's slug.
 */
export async function plantBrandOperator(input: {
  readonly businessId: string;
  readonly name: string;
}): Promise<{ readonly partnerId: string }> {
  const client = await connect();
  try {
    const { rows } = await client.query<{ id: string }>(
      `INSERT INTO partners (kind, name, country, business_id, state)
       VALUES ('brand', $1, 'GB', $2, 'active') RETURNING id`,
      [input.name, input.businessId],
    );
    return { partnerId: rows[0]!.id };
  } finally {
    await client.end();
  }
}

export async function plantBrand(input: {
  readonly partnerId: string;
  readonly slug: string;
  readonly name: string;
  readonly state: 'draft' | 'active' | 'suspended' | 'retired';
}): Promise<{ readonly brandId: string }> {
  const client = await connect();
  try {
    const { rows } = await client.query<{ id: string }>(
      `INSERT INTO brands (slug, name, state, state_reason, operator_partner_id, default_country)
       VALUES ($1, $2, $3, $4, $5, 'GB') RETURNING id`,
      [
        input.slug,
        input.name,
        input.state,
        input.state === 'suspended' || input.state === 'retired'
          ? 'Closed after the pilot ended.'
          : null,
        input.partnerId,
      ],
    );
    return { brandId: rows[0]!.id };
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
 * an operator business without a Connect account (TASK-107e's plant). The
 * ledger row is GBP 26.50 gross with a 1.50 fee; every row is append-only or
 * a ledger row and is kept, keyed on the run's brand.
 */
export async function plantBrandPayout(input: {
  readonly brandId: string;
  readonly partnerId: string;
}): Promise<{ readonly payoutId: string }> {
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
    return { payoutId };
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    await client.end();
  }
}

/* ------------------------------------------------------- SDK licences (TASK-107k) */

/** A business's live `integration` partner — what makes it an SDK licensee (q1187). */
export async function plantSdkLicensee(input: {
  readonly businessId: string;
  readonly name: string;
}): Promise<{ readonly partnerId: string }> {
  const client = await connect();
  try {
    const { rows } = await client.query<{ id: string }>(
      `INSERT INTO partners (kind, name, country, business_id, state)
       VALUES ('integration', $1, 'GB', $2, 'active') RETURNING id`,
      [input.name, input.businessId],
    );
    return { partnerId: rows[0]!.id };
  } finally {
    await client.end();
  }
}

/**
 * An SDK licence as JEIGER's console would leave it (TASK-107j): its terms,
 * its state with JEIGER's reason, and — for one that was activated — the
 * activation the bills count from. Kept under the run's name like
 * `admin_audit` rows: its keys, usage and bills reference it `RESTRICT`.
 */
export async function plantSdkLicence(input: {
  readonly partnerId: string;
  readonly name: string;
  readonly state: 'draft' | 'active' | 'suspended' | 'ended';
  readonly engines: readonly string[];
  /** Months before this one that the term starts on its first day. */
  readonly startsMonthsAgo: number;
}): Promise<{ readonly licenceId: string }> {
  const client = await connect();
  try {
    const { rows } = await client.query<{ id: string }>(
      `INSERT INTO sdk_licences (partner_id, name, engines, rate_limit_per_minute, starts_on, ends_on,
                                 state, state_reason, activated_at, ended_at)
       SELECT $1, $2, $3::text[], 600, s.starts_on, NULL, $4,
              CASE WHEN $4 IN ('suspended', 'ended') THEN 'Closed after the pilot ended.' END,
              CASE WHEN $4 = 'draft' THEN NULL ELSE s.starts_on::timestamptz END,
              CASE WHEN $4 = 'ended' THEN now() END
         FROM (SELECT (date_trunc('month', now() AT TIME ZONE 'UTC')
                       - make_interval(months => $5))::date AS starts_on) s
       RETURNING id`,
      [input.partnerId, input.name, input.engines, input.state, input.startsMonthsAgo],
    );
    return { licenceId: rows[0]!.id };
  } finally {
    await client.end();
  }
}

/**
 * What the workers would have made of an active licence, which no dashboard
 * can make: last month's served calls on two days and their closed rollup,
 * and that month's licence invoice **failed** on a declined card with the
 * licence `past_due` — what `sdk-billing` writes when a charge is declined
 * (the admin console's P107j fixture). The fee row id names no row (pricing
 * is not this console's; the column has no foreign key).
 */
export async function plantSdkActivity(
  licenceId: string,
): Promise<{ readonly invoiceId: string; readonly month: string }> {
  const client = await connect();
  try {
    await client.query('BEGIN');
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
      [licenceId, month],
    );
    await client.query(
      `INSERT INTO sdk_usage_monthly (licence_id, month, engine, calls, status, computed_at, closed_at)
       VALUES ($1, $2, 'rps', 1234, 'closed', now(), now()),
              ($1, $2, 'reviews', 7, 'closed', now(), now())`,
      [licenceId, month],
    );
    const invoice = await client.query<{ id: string }>(
      `INSERT INTO sdk_invoices (licence_id, partner_id, business_id, month, kind, base, currency,
                                 fee_schedule_id, amount_minor, status, attempts, last_error)
       SELECT l.id, l.partner_id, p.business_id, $2, 'licence', 1241, 'GBP', gen_random_uuid(),
              4950, 'failed', 1, 'card_declined'
         FROM sdk_licences l JOIN partners p ON p.id = l.partner_id
        WHERE l.id = $1
       RETURNING id`,
      [licenceId, month],
    );
    await client.query(`UPDATE sdk_licences SET billing_status = 'past_due' WHERE id = $1`, [
      licenceId,
    ]);
    await client.query('COMMIT');
    return { invoiceId: invoice.rows[0]!.id, month };
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    await client.end();
  }
}

/** A licence's keys as stored, oldest first. */
export async function sdkKeyRows(licenceId: string): Promise<
  readonly {
    readonly id: string;
    readonly name: string;
    readonly keyHash: string;
    readonly allowedCidrs: readonly string[];
    readonly revoked: boolean;
  }[]
> {
  const client = await connect();
  try {
    const { rows } = await client.query<{
      id: string;
      name: string;
      key_hash: string;
      allowed_cidrs: string[];
      revoked_at: Date | null;
    }>(
      `SELECT id, name, key_hash, allowed_cidrs::text[] AS allowed_cidrs, revoked_at
         FROM sdk_keys WHERE licence_id = $1 ORDER BY created_at, id`,
      [licenceId],
    );
    return rows.map((row) => ({
      id: row.id,
      name: row.name,
      keyHash: row.key_hash,
      allowedCidrs: row.allowed_cidrs,
      revoked: row.revoked_at !== null,
    }));
  } finally {
    await client.end();
  }
}

/** How a minted secret is kept: its SHA-256, never the secret (`hashBearerToken`). */
export function sdkKeyHashOf(secret: string): string {
  return createHash('sha256').update(secret, 'utf8').digest('hex');
}

/** A licence's rev-share statements as stored. */
export async function sdkStatementRows(
  licenceId: string,
): Promise<
  readonly { readonly month: string; readonly base: number; readonly currency: string }[]
> {
  const client = await connect();
  try {
    const { rows } = await client.query<{ month: string; base: string; currency: string }>(
      `SELECT month, base::text AS base, currency FROM sdk_invoices
        WHERE licence_id = $1 AND kind = 'rev_share' ORDER BY month`,
      [licenceId],
    );
    return rows.map((row) => ({
      month: row.month,
      base: Number(row.base),
      currency: row.currency,
    }));
  } finally {
    await client.end();
  }
}

/** Who a licence's next bills are charged to. */
export async function sdkLicencePayer(licenceId: string): Promise<string | null> {
  const client = await connect();
  try {
    const { rows } = await client.query<{ payer_user_id: string | null }>(
      `SELECT payer_user_id FROM sdk_licences WHERE id = $1`,
      [licenceId],
    );
    return rows[0]?.payer_user_id ?? null;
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

/* ------------------------------------------------ business sign-up (TASK-198) */

/**
 * The account a display name registered, its email marked verified as
 * `seedAccount` does: `POST /auth/login` refuses an unverified account, and the
 * link itself is only in the email. Looked up by display name because the
 * email column is an encrypted blind index.
 */
export async function verifiedAccountNamed(displayName: string): Promise<string> {
  const client = await connect();
  try {
    const userId = await onlyAccountNamed(client, displayName);
    await client.query(`UPDATE users SET email_verified_at = now() WHERE id = $1`, [userId]);
    return userId;
  } finally {
    await client.end();
  }
}

/* ------------------------------------------------- add-a-business (TASK-195b) */

export interface StoredAddSubmission {
  readonly status: string;
  readonly payload: {
    readonly name: string;
    readonly phone?: string;
    readonly website?: string;
    readonly categoryIds: readonly string[];
    readonly coordinates: { readonly latitude: number; readonly longitude: number };
    readonly address: { readonly country: string };
  };
  /** TASK-266: the listing the add created at intake, and its state. */
  readonly businessId: string | null;
  readonly businessStatus: string | null;
  readonly ownerUserId: string | null;
}

/** What `POST /businesses/submissions` stored for this account's adds, oldest first. */
export async function addSubmissionsBy(userId: string): Promise<readonly StoredAddSubmission[]> {
  const client = await connect();
  try {
    const { rows } = await client.query<{
      status: string;
      payload_json: StoredAddSubmission['payload'];
      business_id: string | null;
      business_status: string | null;
      owner_user_id: string | null;
    }>(
      `SELECT s.status, s.payload_json, s.business_id,
              b.status AS business_status, b.owner_user_id
         FROM business_submissions s LEFT JOIN businesses b ON b.id = s.business_id
        WHERE s.submitted_by = $1 AND s.kind = 'add' ORDER BY s.created_at`,
      [userId],
    );
    return rows.map((row) => ({
      status: row.status,
      payload: row.payload_json,
      businessId: row.business_id,
      businessStatus: row.business_status,
      ownerUserId: row.owner_user_id,
    }));
  } finally {
    await client.end();
  }
}

/** `submitted_by` is `ON DELETE SET NULL`, so `cleanUp` alone would leave these behind. */
export async function cleanUpAddSubmissions(userId: string): Promise<void> {
  const client = await connect();
  try {
    await client.query(`DELETE FROM business_submissions WHERE submitted_by = $1`, [userId]);
  } finally {
    await client.end();
  }
}

/** A migrated category's id by its root and own slug (`1789012790000`). */
export async function categoryIdBySlug(rootSlug: string, slug: string): Promise<string> {
  const client = await connect();
  try {
    const { rows } = await client.query<{ id: string }>(
      `SELECT c.id FROM categories c JOIN categories root ON root.id = c.parent_id
        WHERE c.kind = 'business' AND root.parent_id IS NULL AND root.slug = $1 AND c.slug = $2`,
      [rootSlug, slug],
    );
    const id = rows[0]?.id;
    if (id === undefined) throw new Error(`No category ${rootSlug}/${slug}`);
    return id;
  } finally {
    await client.end();
  }
}

/* --------------------------------- TASK-248b · a course answers a tournament */

/** The organizer cells a tournament needs, each the shape of its kind (the web suite's list). */
const TOURNAMENT_ORGANIZER_CELLS: readonly (readonly [string, unknown])[] = [
  ['tournament.create', true],
  ['tournament.max_entrants', { limit: 64 }],
  ['tournament.divisions_max', { limit: 4 }],
  ['tournaments.per_month', { limit: null, period: 'monthly' }],
];

/**
 * An account that may run a tournament on a fresh database (the web suite's
 * `allowTournaments`, TASK-244e): `user_type = 'organizer'` — set **before the
 * first sign-in**, the audience is a token claim — the four cells on
 * `organizer_starter` and an admin-store subscription to it. Answers the cells
 * as found, for `restoreTournamentOrganizer`.
 */
export async function allowTournamentOrganizer(
  userId: string,
): Promise<Readonly<Record<string, unknown>>> {
  const cells: Record<string, unknown> = {};
  for (const [featureKey, value] of TOURNAMENT_ORGANIZER_CELLS) {
    // oxlint-disable-next-line no-await-in-loop -- four cells, in order
    cells[featureKey] = await organizerPlanCell(featureKey);
    // oxlint-disable-next-line no-await-in-loop -- four cells, in order
    await setOrganizerPlanCell(featureKey, value, [userId]);
  }
  const client = await connect();
  try {
    await client.query(`UPDATE users SET user_type = 'organizer' WHERE id = $1`, [userId]);
    await client.query(
      `INSERT INTO user_subscriptions (user_id, plan_id, status, store)
       SELECT $1, id, 'active', 'admin' FROM plans WHERE slug = 'organizer_starter'`,
      [userId],
    );
  } finally {
    await client.end();
  }
  await redisDel([`entitlement:v1:${userId}`, `rbac:v1:${userId}`]);
  return cells;
}

/** The cells back as `allowTournamentOrganizer` found them; the account's subscriptions gone. */
export async function restoreTournamentOrganizer(
  cells: Readonly<Record<string, unknown>>,
  userId: string,
): Promise<void> {
  for (const [featureKey, value] of Object.entries(cells)) {
    // oxlint-disable-next-line no-await-in-loop -- four cells, in order
    await setOrganizerPlanCell(featureKey, value, [userId]);
  }
  const client = await connect();
  try {
    await client.query(`DELETE FROM user_subscriptions WHERE user_id = $1`, [userId]);
  } finally {
    await client.end();
  }
}

/**
 * The profile row registration does not write (q678) — a tournament entry is
 * named from it. The web suite's `seedProfileRow`.
 */
export async function seedProfileRow(userId: string): Promise<void> {
  const client = await connect();
  try {
    await client.query(
      `INSERT INTO profiles (user_id, display_name)
       SELECT id, display_name FROM users WHERE id = $1
       ON CONFLICT (user_id) DO UPDATE
          SET display_name = COALESCE(profiles.display_name, EXCLUDED.display_name)`,
      [userId],
    );
  } finally {
    await client.end();
  }
}

/**
 * The listing offers the seeded golf venue type (`golf-course`, sold by player
 * place, migration 1789013080000) — by SQL like `makeVenue`, because the venue
 * type write carries `@Requires('venue.book')` and this spec's subject is the
 * answer to a tournament, not the offer. Answers the type's id; the tee sheet
 * itself goes through the owner's route.
 */
export async function offerGolfCourse(businessId: string): Promise<string> {
  const client = await connect();
  try {
    const { rows } = await client.query<{ id: string }>(
      `SELECT id FROM venue_types WHERE key = 'golf-course'`,
    );
    const typeId = rows[0]?.id;
    if (typeId === undefined) throw new Error('the golf-course venue type is not seeded');
    await client.query(
      `INSERT INTO business_venue_types (business_id, venue_type_id, units) VALUES ($1, $2, 1)
       ON CONFLICT (business_id, venue_type_id) DO NOTHING`,
      [businessId, typeId],
    );
    return typeId;
  } finally {
    await client.end();
  }
}

/** The tee-sheet blocks a booking closed (`tournament` when a course accepted a hold). */
export async function teeBlocksOfBooking(bookingId: string): Promise<{ reason: string }[]> {
  const client = await connect();
  try {
    const { rows } = await client.query<{ reason: string }>(
      `SELECT reason FROM venue_tee_blocks WHERE booking_id = $1 ORDER BY starts_at`,
      [bookingId],
    );
    return rows;
  } finally {
    await client.end();
  }
}

/**
 * Remove a course's tournament requests, their inbox threads, its tee blocks and
 * sheets, before `cleanUp` deletes the listing (`venue_bookings.business_id`
 * carries no foreign key, so nothing would cascade). The tournament itself stays:
 * `tournament_audit` is append-only.
 */
export async function cleanUpTournamentHolds(businessId: string): Promise<void> {
  const client = await connect();
  try {
    const { rows } = await client.query<{ id: string }>(
      `SELECT id FROM venue_bookings WHERE business_id = $1`,
      [businessId],
    );
    const ids = rows.map((row) => row.id);
    if (ids.length > 0) {
      await client
        .query(`DELETE FROM conversations WHERE subject_id = ANY($1::uuid[])`, [ids])
        .catch(() => undefined);
    }
    await client.query(`DELETE FROM venue_tee_blocks WHERE business_id = $1`, [businessId]);
    await client.query(`DELETE FROM venue_tee_sheets WHERE business_id = $1`, [businessId]);
    await client.query(`DELETE FROM venue_bookings WHERE business_id = $1`, [businessId]);
  } finally {
    await client.end();
  }
}
