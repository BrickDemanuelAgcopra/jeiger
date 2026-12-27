/**
 * Seeded rows for the browser specs — a published listing, its hours, its
 * photos and its products.
 *
 * ## Why this talks to PostgreSQL directly
 *
 * `pnpm --filter api db:seed` creates reference data and no content: the
 * seeder's own header says so, and deliberately — "no design document names a
 * single prompt, interest or report reason and seeding one would be shipping
 * product copy as behaviour". So there is no business to browse.
 *
 * Building one through the API per run means a submission, a verification link
 * redeemed out of a notification log, an administrator promoted to approve it,
 * and a product catalogue added through the business dashboard that P33 has not
 * built. That is four systems away from what these specs are about, and each
 * one is a new way for the suite to fail for a reason that is not a defect.
 *
 * `apps/api`'s own integration suites insert rows with SQL for exactly this
 * reason. This does the same, against the same local database.
 *
 * ## It refuses a database that is not local
 *
 * CLAUDE.md: "Never run e2e/migrations against non-local DBs." `db:migrate`
 * enforces that itself and so does this — the check is the host, not an
 * environment name, because a `DATABASE_URL` pointing at staging looks exactly
 * like one pointing at a container until you read the host.
 *
 * ## Everything it inserts, it removes
 *
 * One prefix per run, and the teardown deletes by it. A suite that left rows
 * behind would make the *second* run on a machine different from the first,
 * which is the worst kind of flake.
 */

/* oxlint-disable no-await-in-loop -- the inserts are sequential because they
   depend on each other: a product's media is owned by the product, and its
   `images` array names the media. `Promise.all` would start the second before
   the first had an id. */

import { execFileSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { expect } from '@playwright/test';
import { Redis } from 'ioredis';
import { Client, type ClientConfig } from 'pg';

/** Hosts that are unambiguously a developer's own machine. */
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '0.0.0.0', 'postgres', 'db']);

export const DATABASE_REQUIRED =
  'These specs need the local stack. Start it with:\n' +
  '  pnpm infra:up\n' +
  '  pnpm --filter api db:migrate && pnpm --filter api db:seed\n' +
  '  pnpm --filter api start\n' +
  'and set DATABASE_URL (see apps/api/.env.example).';

export interface SeededListing {
  readonly businessId: string;
  readonly slug: string;
  readonly name: string;
  /** The product whose card the feed shows. */
  readonly productId: string;
  readonly productSlug: string;
  readonly productName: string;
  readonly cityId: string;
  readonly categoryId: string;
}

/** London, so the default `search.default_radius_km` covers a near-me search. */
const LONDON = { latitude: 51.5074, longitude: -0.1278 };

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
    // A CA path that is set and unreadable. Reported as "not available" rather
    // than thrown, so the spec skips with its own instructions.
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
 * Insert a published listing with hours, a photo and two products.
 *
 * `open` decides the schedule, and it is the whole point of the listing fixture:
 * P29's acceptance criterion is "business page SSR with correct open/closed",
 * and a listing whose hours happen to straddle the moment the suite runs would
 * assert nothing. So the week is either open all day, every day, or closed all
 * day, every day.
 */
export async function seedListing(options: {
  readonly prefix: string;
  readonly open: boolean;
}): Promise<SeededListing> {
  const client = await connect();

  try {
    const countryId = await upsertLocation(client, {
      id: idFor(options.prefix, 'country'),
      kind: 'country',
      name: 'United Kingdom',
      slug: `${options.prefix}-united-kingdom`,
      code: 'GB',
      parentId: null,
    });

    const cityId = await upsertLocation(client, {
      id: idFor(options.prefix, 'city'),
      kind: 'city',
      name: 'London',
      slug: `${options.prefix}-london`,
      code: null,
      parentId: countryId,
    });

    const categoryId = idFor(options.prefix, 'category');
    await client.query(
      `INSERT INTO categories (id, kind, name, slug)
       VALUES ($1, 'business', 'Izakaya', $2)
       ON CONFLICT (id) DO NOTHING`,
      [categoryId, `${options.prefix}-izakaya`],
    );

    /*
     * The names carry the prefix, not just the slugs.
     *
     * Two specs seed at once against one database, and a locator like
     * `filter({ hasText: 'Cedar hand plane' })` matched both suites' products —
     * a strict-mode violation that reads as "the feed did not render" and is
     * not. A run's rows are distinguishable by name as well as by key.
     */
    const slug = `${options.prefix}-koya`;
    const name = `Kōya Izakaya ${options.prefix}`;

    /*
     * The weekly hours live in `businesses.hours_json`, not in a table of their
     * own — `business.entity.ts` states it: "`hours_json` holds only the weekly
     * hours", with the special dates, the holiday template and the closures
     * beside it in their own tables.
     *
     * `00:00`–`23:59` every day, or nothing at all. A real schedule would make
     * "is it open?" depend on the minute the suite runs, and the criterion is
     * about the *page* rendering the state, not about the hours engine — which
     * `apps/api` already proves against real PostGIS.
     */
    const hours = options.open
      ? Object.fromEntries(
          Array.from({ length: 7 }, (_, weekday) => [
            String(weekday),
            [{ opens: '00:00', closes: '23:59' }],
          ]),
        )
      : {};

    const { rows: businessRows } = await client.query<{ id: string }>(
      `INSERT INTO businesses (slug, name, status, location_id, timezone, phone_e164, website,
                               price_level, description, hours_json, geom)
       VALUES ($1, $2, 'published', $3, 'Europe/London', '+442079460000',
               'https://example.test', 2, 'Charcoal grill and a short sake list.', $4::jsonb,
               ST_SetSRID(ST_MakePoint($5, $6), 4326))
       RETURNING id`,
      [slug, name, cityId, JSON.stringify(hours), LONDON.longitude, LONDON.latitude],
    );

    const businessId = businessRows[0]?.id ?? '';

    await client.query(
      `INSERT INTO business_categories (business_id, category_id, is_primary)
       VALUES ($1, $2, true)`,
      [businessId, categoryId],
    );

    await insertMedia(client, {
      ownerType: 'business',
      ownerId: businessId,
      key: `${options.prefix}-cover`,
      position: 0,
    });

    const products: { id: string; slug: string; name: string }[] = [];

    for (const [index, base] of ['Cedar hand plane', 'Sake flight'].entries()) {
      const productSlug = `${options.prefix}-product-${index}`;
      const productName = `${base} ${options.prefix}`;

      const { rows } = await client.query<{ id: string }>(
        `INSERT INTO products (business_id, slug, name, currency, price_minor, status, featured,
                               images, category_id, description)
         VALUES ($1, $2, $3, 'GBP', $4, 'active', $5, '{}'::uuid[], $6, 'A thing you can buy.')
         RETURNING id`,
        [businessId, productSlug, productName, 1_250 * (index + 1), index === 0, categoryId],
      );

      const productId = rows[0]?.id ?? '';

      // The card image. Owned by the *product*, because `media` is unique on
      // `(owner_type, owner_id, position)` — hanging every product's photo off
      // the business would collide on position 0 the moment a shop had two.
      const mediaId = await insertMedia(client, {
        ownerType: 'product',
        ownerId: productId,
        key: `${options.prefix}-product-${index}`,
        position: 0,
      });

      await client.query(`UPDATE products SET images = ARRAY[$1::uuid] WHERE id = $2`, [
        mediaId,
        productId,
      ]);

      products.push({ id: productId, slug: productSlug, name: productName });
    }

    const first = products[0];
    if (first === undefined) throw new Error('No product was seeded.');

    return {
      businessId,
      slug,
      name,
      productId: first.id,
      productSlug: first.slug,
      productName: first.name,
      cityId,
      categoryId,
    };
  } finally {
    await client.end();
  }
}

/**
 * The id of an account registered through the form, found by its display name.
 *
 * ## Why not by email
 *
 * `users.email_encrypted` is AES-256-GCM and the only way to look an account up
 * is `users.email_index`, a keyed blind index — computing one needs the HKDF
 * subkey, which lives in a file this fixture has no business reading. The
 * display name is a plain column and `freshAccount()` makes it unique per run,
 * so it is both findable and unambiguous.
 *
 * ## What it is for
 *
 * `SOC-1`'s DM round trip needs one account to name another, and nothing in the
 * consumer app searches for people by name — `PROF-6`'s "recommend a profile"
 * is P2 and there is no people-search surface. So the test does what a real
 * user would do through a link somebody sent them: arrive at `/messages?to=<id>`
 * with an id it was given.
 */
export async function userIdByDisplayName(displayName: string): Promise<string> {
  const client = await connect();
  try {
    const result = await client.query<{ id: string }>(
      `SELECT id FROM users WHERE display_name = $1 LIMIT 1`,
      [displayName],
    );
    const id = result.rows[0]?.id;
    if (id === undefined) throw new Error(`No account with display name ${displayName}`);
    return id;
  } finally {
    await client.end();
  }
}

/**
 * Remove the accounts a run created, by display-name prefix.
 *
 * `ON DELETE CASCADE` carries the sessions, tokens, credentials and profile
 * with them. Conversations and messages are *not* cascaded — `conversations`
 * has no user foreign key and messages live in Cassandra — so they are left
 * behind deliberately rather than half-deleted: a fixture that reached into a
 * second store to tidy up would be a fixture with a second way to go wrong.
 */
export async function cleanUpAccounts(prefix: string): Promise<void> {
  const client = await connect();
  try {
    await client.query(`DELETE FROM users WHERE display_name LIKE $1`, [`${prefix}%`]);
  } finally {
    await client.end();
  }
}

/**
 * Turn a feature flag on for everybody.
 *
 * `masonry_home_v2` ships **off**, like every flag, so the home feed answers
 * 403 `reason: 'flag'` until an administrator turns it on. The alternative —
 * driving `/admin/flags` — needs an internal role this suite has no business
 * granting itself.
 *
 * ## The row is not enough: the record is cached in Redis
 *
 * `FlagsService` caches each flag's record for `FLAGS_CACHE_TTL_SECONDS`, and
 * its own header says the `DEL` **is** the cross-pod invalidation. Writing the
 * row and walking away means the change lands up to a minute later — which in a
 * test suite is a failure that passes on a re-run, the worst kind.
 *
 * So this does what the admin route does: write, then delete the cache key.
 */
export async function enableFlag(key: string): Promise<void> {
  await setFlagState(key, 'enabled');
}

/** Put a flag back where the seeder left it. */
export async function disableFlag(key: string): Promise<void> {
  await setFlagState(key, 'disabled');
}

async function setFlagState(key: string, state: 'enabled' | 'disabled'): Promise<void> {
  const client = await connect();
  try {
    await client.query(`UPDATE feature_flags SET state = $2 WHERE key = $1`, [key, state]);
  } finally {
    await client.end();
  }

  // `flag-cache.ts`'s `flagCacheKey`. Named here rather than imported because
  // `apps/web` does not depend on `apps/api`, and a shared constant for one
  // string would be a package boundary crossed for a test fixture.
  await redisDel([`flags:v1:${key}`]);
}

/**
 * Drop the masonry's cached arrangement.
 *
 * `MasonryService` caches the *whole ranked and arranged order* per seed,
 * region, anchor and category for `orderCacheSeconds`. That is the right thing
 * in production — the pure functions make a rebuild deterministic, so the cache
 * costs nothing in correctness — and it is exactly wrong for a fixture: an
 * order built before the products existed is an empty feed that survives the
 * seeding.
 *
 * Called after seeding rather than before, for the obvious reason.
 */
export async function clearFeedOrderCache(): Promise<void> {
  await redisDelMatching('masonry_order:*');
}

/* --------------------------------------------------------- promotions (P87e) */

/**
 * A promotion package on sale, so `/events/:id/boost` has something to offer
 * (`EVT-10`; P87e).
 *
 * `ad_packages` ships **empty** on purpose — what a boost costs is a
 * commercial decision — so a spec that wants the Boost form has to put one on
 * sale, exactly as an operator would on Advertising ▸ Boosts/Spotlights.
 *
 * Two prices, deliberately: a global one and a country one. A package priced
 * once cannot catch PRD §12 q681, where the read deduplicated the rows and
 * answered with exactly one of them — which is what a single-priced fixture
 * hid for two prompts.
 */
export async function plantAdPackage(options: {
  readonly code: string;
  readonly durationDays?: number;
  /** TASK-094a · a Featured-masonry package, for a promotion of a product. */
  readonly kind?: 'event_boost' | 'featured_masonry';
}): Promise<string> {
  const client = await connect();
  try {
    const { rows } = await client.query<{ id: string }>(
      `INSERT INTO ad_packages (code, kind, name, description, duration_days, active)
       VALUES ($1, $4, $2, 'Seen first in search.', $3, true)
       ON CONFLICT (code) DO UPDATE SET active = true
       RETURNING id`,
      [
        options.code,
        `Boost · ${options.code}`,
        options.durationDays ?? 7,
        options.kind ?? 'event_boost',
      ],
    );
    const id = rows[0]?.id ?? '';
    await client.query(
      `INSERT INTO ad_package_prices (package_id, country, currency, amount_minor)
       VALUES ($1, NULL, 'USD', 2500), ($1, 'GB', 'GBP', 1999)
       ON CONFLICT (package_id, country) DO UPDATE SET amount_minor = EXCLUDED.amount_minor`,
      [id],
    );
    return id;
  } finally {
    await client.end();
  }
}

/** Take a seeded package and everything bought from it away again. */
export async function cleanUpAdPackages(codePrefix: string): Promise<void> {
  const client = await connect();
  try {
    // The rollup's rows for the run's campaigns: with api-worker running (CI
    // starts it) a served unit is counted, and the campaign cannot go first.
    await client.query(
      `DELETE FROM ad_daily_stats
        WHERE campaign_id IN (
          SELECT id FROM ad_campaigns WHERE package_id IN (SELECT id FROM ad_packages WHERE code LIKE $1)
        )`,
      [`${codePrefix}%`],
    );
    await client.query(
      `DELETE FROM ad_campaign_transitions
        WHERE campaign_id IN (
          SELECT id FROM ad_campaigns WHERE package_id IN (SELECT id FROM ad_packages WHERE code LIKE $1)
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

/**
 * Give an account a `profiles` row (P87e).
 *
 * **`GET /profiles/:userId` answers 404 for an account that has never edited
 * its profile**, because `profiles` rows are created lazily and
 * `ProfileService.preview` treats a missing row as "no such profile, or it is
 * not visible to you" — the same answer it gives for a block and for an id
 * that is not an account at all (PRD §12 q684). So `/u/:userId` is the app's
 * not-found page for every fresh account, and any spec whose subject is a
 * person has to seed what registration does not write.
 *
 * `seedDaters`' own insert, minus the dating half: the display name is copied
 * off `users` because registration writes it there and `PROFILE_NAMES` reads
 * it here (q678).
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

/** The recommendation links one account has sent, so a spec can assert on the row. */
export async function recommendationsFrom(
  senderUserId: string,
): Promise<{ id: string; acceptedAt: Date | null; revokedAt: Date | null }[]> {
  const client = await connect();
  try {
    const { rows } = await client.query<{
      id: string;
      accepted_at: Date | null;
      revoked_at: Date | null;
    }>(
      `SELECT id, accepted_at, revoked_at FROM profile_recommendations
        WHERE sender_user_id = $1 ORDER BY created_at ASC`,
      [senderUserId],
    );
    return rows.map((row) => ({
      id: row.id,
      acceptedAt: row.accepted_at,
      revokedAt: row.revoked_at,
    }));
  } finally {
    await client.end();
  }
}

/* ------------------------------------------------------------------ events */

/**
 * Make a seeded listing a bookable venue (P52 · `EVT-4`), and put it in
 * `business_index`.
 *
 * `venue_capable` with a capacity, as the dashboard's venue form writes it.
 * Category eligibility needs nothing: `category_feature_eligibility` ships
 * empty and an unnamed key is eligible (the business fixture records why).
 *
 * **The index is the venue search's source**, and a row inserted by SQL emits
 * no `business.updated` for the CDC consumer to index, so the search would
 * answer `[]`. The fixture runs the operator's own rebuild —
 * `pnpm --filter api search:reindex business`, the same `ReindexService` the
 * indexer runs — rather than writing a document shape by hand.
 */
export async function makeVenue(
  businessId: string,
  capacity = 40,
  /** P77: a `VenuePricing` for the cost estimate — without one the venue line is unpriced. */
  pricing: { readonly currency: string; readonly perPerson: number } | null = null,
): Promise<void> {
  const client = await connect();
  try {
    await client.query(
      `UPDATE businesses SET venue_capable = true, venue_capacity = $2,
                             venue_pricing_json = COALESCE($3::jsonb, venue_pricing_json)
        WHERE id = $1`,
      [businessId, capacity, pricing === null ? null : JSON.stringify(pricing)],
    );
  } finally {
    await client.end();
  }

  reindexBusinesses();
}

/**
 * The operator's own rebuild of `business_index`.
 *
 * A row inserted by SQL emits no `business.updated` for the CDC consumer, so
 * anything a spec seeds that way is invisible to search until this runs. It is
 * `pnpm --filter api search:reindex business`, the same `ReindexService` the
 * indexer runs, and it needs `pnpm --filter api build` to have happened.
 *
 * Factored out of `makeVenue` by P84e, which needs a listing in the index
 * without making it a venue.
 */
export function reindexBusinesses(): void {
  execFileSync(process.execPath, ['--env-file-if-exists=.env', REINDEX_SCRIPT, 'business'], {
    cwd: API_DIR,
    stdio: 'pipe',
    timeout: 180_000,
  });
}

/** The product index, the same way (TASK-132: a product search result's link). */
export function reindexProducts(): void {
  execFileSync(process.execPath, ['--env-file-if-exists=.env', REINDEX_SCRIPT, 'product'], {
    cwd: API_DIR,
    stdio: 'pipe',
    timeout: 180_000,
  });
}

const API_DIR = fileURLToPath(new URL('../../../api/', import.meta.url));
const REINDEX_SCRIPT = 'dist/modules/search/scripts/reindex.js';

/**
 * Everything a consumer needs to create and send a Meetup and a Date Event on a
 * fresh database, written the way an operator would (P52).
 *
 * - **The capabilities on the consumer's default plan** — `event.create.meetup`,
 *   `event.create.date`, `rps.challenge` and an unmetered `events.per_month`
 *   (a quota cell is `{ "limit": null, "period": "monthly" }`; see the P51
 *   record about bare numbers). `entitlements` ships empty.
 * - **The two rollout flags** — `date_events` gates `event.create.date`,
 *   `rps_challenge` gates `rps.challenge`. Both ship off.
 * - **Date Mode on** for the account — `profiles.dating_enabled`, which PDD §6
 *   step 3 asks for both Date keys. The toggle itself needs a verified phone,
 *   which is `AUTH-5`'s subject and not this spec's.
 * - **`date_event.require_match` off** (P61). The rule ships on and fails closed
 *   until P67 registers a match check, so with the default no Date Event
 *   invitee can be added at all — the posture an administrator changes with one
 *   config write, which is what this is. `restoreDateEventMatchRule` puts it back.
 */
export async function allowEventCreation(
  userId: string,
  options: { dateMode: boolean },
): Promise<void> {
  const client = await connect();
  try {
    for (const [featureKey, value] of [
      ['event.create.meetup', true],
      ['event.create.date', true],
      /*
       * P86c · the kind with no cost share and no flag, which is the one an
       * RSVP spec needs: `meetup` and `date` are cost-share kinds and
       * `eventTypeTakesRsvps` excludes both, so neither ever shows an RSVP
       * control, a queue or a door.
       */
      ['event.create.standard', true],
      /*
       * A draft from a product card carries that product's business as its
       * venue, and binding a venue asks `venue.book` (P44). A fresh database
       * grants it to no plan; a long-lived one had it from the business
       * suite's fixtures, which is why only CI refused (TASK-108g).
       */
      ['venue.book', true],
      ['attendees.max', { limit: 500 }],
      ['rps.challenge', true],
      ['events.per_month', { limit: null, period: 'monthly' }],
    ] as const) {
      await client.query(
        `INSERT INTO entitlements (plan_id, feature_key, value_json)
         SELECT id, $1, $2::jsonb FROM plans WHERE audience = 'consumer' AND is_default
         ON CONFLICT (plan_id, feature_key) DO UPDATE SET value_json = EXCLUDED.value_json`,
        [featureKey, JSON.stringify(value)],
      );
    }
    if (options.dateMode) {
      await client.query(
        `INSERT INTO profiles (user_id, dating_enabled) VALUES ($1, true)
         ON CONFLICT (user_id) DO UPDATE SET dating_enabled = true`,
        [userId],
      );
    }
  } finally {
    await client.end();
  }

  await setFlagState('date_events', 'enabled');
  await setFlagState('rps_challenge', 'enabled');
  await writeConfig('date_event.require_match', false);
  await redisDel([`entitlement:v1:${userId}`]);
}

/** Return `date_event.require_match` to its catalogued default (P61). */
export async function restoreDateEventMatchRule(): Promise<void> {
  await removeConfig('date_event.require_match');
}

/**
 * Write a config row at the global scope, and bust its cache.
 *
 * `config-store.service.ts`'s `config:v1:<scope>:<key>`, named here for the
 * reason `setFlagState` gives. `apps/admin`'s fixtures carry the same pair.
 */
async function writeConfig(key: string, value: unknown): Promise<void> {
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

async function removeConfig(key: string): Promise<void> {
  const client = await connect();
  try {
    await client.query(`DELETE FROM config WHERE key = $1 AND scope = 'global'`, [key]);
  } finally {
    await client.end();
  }
  await redisDel([`config:v1:global:${key}`]);
}

/**
 * The game an accepted challenge became (P62).
 *
 * `RpsChallengeListener` creates it from a domain event after the answer
 * commits (PRD §12 q349), so the row appears a moment after the accept — or,
 * when the first delivery is reclaimed, after the bus's pending-claim interval
 * (about thirty seconds locally). This polls rather than assuming it is there,
 * with a budget that covers one reclaim.
 */
export async function gameIdByEvent(eventId: string, timeoutMs = 90_000): Promise<string> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const client = await connect();
    try {
      const { rows } = await client.query<{ id: string }>(
        `SELECT id FROM rps_games WHERE event_id = $1`,
        [eventId],
      );
      const [row] = rows;
      if (row !== undefined) return row.id;
    } finally {
      await client.end();
    }
    if (Date.now() > deadline) throw new Error(`no game was created for event ${eventId}`);
    // oxlint-disable-next-line no-await-in-loop -- polling is the point
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
}

/** The id of the participant named `name` on this event (P61). */
export async function participantIdByName(eventId: string, name: string): Promise<string> {
  const client = await connect();
  try {
    const { rows } = await client.query<{ id: string }>(
      `SELECT id FROM event_participants WHERE event_id = $1 AND name = $2`,
      [eventId, name],
    );
    const [row] = rows;
    if (row === undefined) throw new Error(`no participant named ${name} on ${eventId}`);
    return row.id;
  } finally {
    await client.end();
  }
}

/**
 * Remove the events and drafts a run created: every event made from one of the
 * run's products or carrying its prefix in the title, and the tables that point
 * at an event without a foreign key. `event_state_transitions` is append-only
 * by trigger (CLAUDE.md), so its rows stay, keyed by an id nothing else uses.
 */
export async function cleanUpEvents(prefix: string): Promise<void> {
  const client = await connect();
  try {
    const { rows } = await client.query<{ id: string }>(
      `SELECT id FROM events
        WHERE title LIKE $1
           OR created_from_product_id IN (SELECT id FROM products WHERE slug LIKE $1)`,
      [`${prefix}%`],
    );
    const ids = rows.map((row) => row.id);
    if (ids.length > 0) {
      // One literal statement per table: no SQL is assembled from strings here.
      for (const statement of [
        'DELETE FROM venue_bookings WHERE event_id = ANY($1::uuid[])',
        'DELETE FROM venue_theme_notices WHERE event_id = ANY($1::uuid[])',
        'DELETE FROM event_cost_shares WHERE event_id = ANY($1::uuid[])',
        'DELETE FROM event_rsvp_settings WHERE event_id = ANY($1::uuid[])',
        'DELETE FROM rsvps WHERE event_id = ANY($1::uuid[])',
        'DELETE FROM event_chats WHERE event_id = ANY($1::uuid[])',
        'DELETE FROM event_comment_reports WHERE event_id = ANY($1::uuid[])',
        'DELETE FROM event_comments WHERE event_id = ANY($1::uuid[])',
        'DELETE FROM calendar_sync_items WHERE event_id = ANY($1::uuid[])',
        // P62: a played game; its cycles cascade, its Cassandra log stays.
        'DELETE FROM rps_games WHERE event_id = ANY($1::uuid[])',
      ]) {
        await client.query(statement, [ids]);
      }
      await client.query(
        `DELETE FROM media WHERE owner_type = 'event' AND owner_id = ANY($1::uuid[])`,
        [ids],
      );
      await client.query(`DELETE FROM events WHERE id = ANY($1::uuid[])`, [ids]);
    }
    await client.query(
      `DELETE FROM event_drafts WHERE from_product_id IN (SELECT id FROM products WHERE slug LIKE $1)`,
      [`${prefix}%`],
    );
  } finally {
    await client.end();
  }
}

/* ------------------------------------------------------------ invitations */

/**
 * A link the participant can open, standing in for the mailbox (P53).
 *
 * The real link is minted by the API at send (and at re-send, and at a new
 * round) and exists in plaintext only in the email and SMS it is rendered
 * into; the database holds its SHA-256. This spec is about the form and the
 * console, not the delivery, which P46 tests — so it does what receiving the
 * email achieves: it mints a token the way `mintInvitationToken` does (32
 * random bytes, base64url), stores its hash on the participant's row, clears
 * the spent marker, and hands the plaintext back. The previous link stops
 * working, exactly as it does when the API issues a new one.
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

/**
 * Link a participant added by address to the account that address belongs to.
 *
 * PRD §12 q247: the platform does not yet link an address-matched participant
 * to an account (no identity port answers "which account has this blind
 * index"), so the in-app form finds a participant by `user_id` only. This is
 * the link that port would make, so the spec can answer a round in-app.
 */
export async function linkParticipantToAccount(
  participantId: string,
  userId: string,
): Promise<void> {
  const client = await connect();
  try {
    await client.query(`UPDATE event_participants SET user_id = $2 WHERE id = $1`, [
      participantId,
      userId,
    ]);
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
    // the TTL heals every key within a minute. Failing here would turn a cache
    // that is merely unavailable into a suite that cannot run.
  } finally {
    redis.disconnect();
  }
}

/** The flags a Date Event's availability is decided from (P75's pilot). */
const DATE_ACCESS_FLAGS = [
  'date_events',
  'rps_challenge',
  'photo_verification',
  'photo_verification_required',
] as const;

/**
 * Run `attempt` until the viewer's Date access is decided afresh (TASK-180).
 *
 * The grants (`allowEventCreation`, `enableDateEventPilot`,
 * `grantPhotoVerified`) write PostgreSQL and then delete the cached decision,
 * `entitlement:v1:<user>` and `flags:v1:<key>` — the admin console's save path
 * does exactly that and leaves the rest to `entitlement.cache_ttl_seconds`
 * (≤ 60 s). It is not enough on its own: a request still in flight from the
 * page the viewer was on (the home page after sign-up asks `/me/can`) can read
 * PostgreSQL *before* the write and fill the cache *after* the delete, and that
 * stale "no Date" decision is then served until the TTL runs out. WebKit's
 * slower page made the window wide enough to lose `date-journey.spec.ts:612`
 * 3/3 at 30 s (ci.yml run 40203106969). So each attempt deletes the decisions
 * again — whatever a racing fill left — and then looks; it waits for the entry,
 * not for a fixed time.
 */
export async function untilDecided(attempt: () => Promise<void>): Promise<void> {
  await expect(async () => {
    await redisDelMatching('entitlement:v1:*');
    await redisDel(DATE_ACCESS_FLAGS.map((key) => `flags:v1:${key}`));
    await attempt();
  }).toPass({ timeout: 90_000, intervals: [500, 1_000, 2_000, 5_000] });
}

async function redisDelMatching(pattern: string): Promise<void> {
  const redis = new Redis(redisUrl(), { maxRetriesPerRequest: 1, lazyConnect: true });
  try {
    await redis.connect();
    // `KEYS` rather than `SCAN`: this is a local database with a few dozen keys
    // and one caller, which is the one situation the warning against `KEYS` does
    // not apply to.
    const keys = await redis.keys(pattern);
    if (keys.length > 0) await redis.del(...keys);
  } catch {
    // See `redisDel`.
  } finally {
    redis.disconnect();
  }
}

/**
 * Remove everything one run inserted.
 *
 * By slug prefix rather than by id, so a run that crashed before returning its
 * ids is still cleaned up by the next one that uses the same prefix. The order
 * is child-first, because the foreign keys are real.
 */
export async function cleanUp(prefix: string): Promise<void> {
  const client = await connect();

  try {
    await client.query(
      `DELETE FROM media
        WHERE owner_type = 'product'
          AND owner_id IN (SELECT id FROM products WHERE slug LIKE $1)`,
      [`${prefix}%`],
    );
    await client.query(
      `DELETE FROM media
        WHERE owner_type = 'business'
          AND owner_id IN (SELECT id FROM businesses WHERE slug LIKE $1)`,
      [`${prefix}%`],
    );
    await client.query(`DELETE FROM products WHERE slug LIKE $1`, [`${prefix}%`]);
    await client.query(`DELETE FROM businesses WHERE slug LIKE $1`, [`${prefix}%`]);
    await client.query(`DELETE FROM categories WHERE slug LIKE $1`, [`${prefix}%`]);
    await client.query(`DELETE FROM locations WHERE slug LIKE $1`, [`${prefix}%`]);
  } finally {
    await client.end();
  }
}

/* ------------------------------------------------------------------ groups */

/**
 * An **approved** group, by SQL (P51).
 *
 * The approval workflow is the business spec's subject (`groups-flow.spec.ts`);
 * these specs are about what a visitor is shown, so they start from a group a
 * reviewer has already decided on. `privacy_locked` follows visibility the way
 * the service writes it — a private group is locked, and the database refuses a
 * locked public one.
 */
export async function seedGroup(options: {
  readonly name: string;
  readonly slug: string;
  readonly visibility: 'public' | 'private';
  readonly hidden?: readonly string[];
}): Promise<{ id: string }> {
  const client = await connect();
  try {
    const inserted = await client.query<{ id: string }>(
      `INSERT INTO groups (name, slug, description, currency, status, visibility, hidden_sections,
                           privacy_locked, membership_policy, member_count)
       VALUES ($1, $2, 'A group for the P51 privacy spec.', 'GBP', 'approved', $3, $4::text[],
               $3 = 'private', 'approval', 3)
       RETURNING id`,
      [options.name, options.slug, options.visibility, [...(options.hidden ?? [])]],
    );
    const id = inserted.rows[0]?.id;
    if (id === undefined) throw new Error(`Could not seed group ${options.slug}`);
    return { id };
  } finally {
    await client.end();
  }
}

/**
 * An event in a group's calendar (TASK-117j), as `GET /groups/:groupId/events`
 * lists it: a start ten days out, no organizer. `events.group_id` has no foreign
 * key, so the spec that plants one removes it with `deleteEvents`.
 */
export async function plantGroupEvent(options: {
  readonly groupId: string;
  readonly title: string;
  readonly type: 'meetup' | 'standard';
  readonly status: 'published' | 'cancelled';
  readonly format: 'in_person' | 'online';
  readonly isPaid: boolean;
}): Promise<string> {
  const client = await connect();
  try {
    const { rows } = await client.query<{ id: string }>(
      `INSERT INTO events (type, status, group_id, title, description, starts_at, duration_min,
                           timezone, format, is_paid, currency, published_at)
       VALUES ($1, $2, $3, $4, 'A group event for the card spec.', now() + interval '10 days',
               120, 'Europe/London', $5, $6, 'GBP', now())
       RETURNING id`,
      [
        options.type,
        options.status,
        options.groupId,
        options.title,
        options.format,
        options.isPaid,
      ],
    );
    return rows[0]!.id;
  } finally {
    await client.end();
  }
}

/** Remove events a spec planted, by id. */
export async function deleteEvents(ids: readonly string[]): Promise<void> {
  if (ids.length === 0) return;
  const client = await connect();
  try {
    await client.query(`DELETE FROM events WHERE id = ANY($1::uuid[])`, [[...ids]]);
  } finally {
    await client.end();
  }
}

/** Remove the groups a run created, by slug prefix. Memberships and questions cascade. */
export async function cleanUpGroups(prefix: string): Promise<void> {
  const client = await connect();
  try {
    await client.query(`DELETE FROM groups WHERE slug LIKE $1`, [`${prefix}%`]);
  } finally {
    await client.end();
  }
}

/* ------------------------------------------------------------------ helpers */

/* ------------------------------------------------------------------- gifts */

/**
 * An **active** gift sent to an account (P76).
 *
 * The purchase is the API's integration subject (a real webhook signature);
 * the recipient's page is this suite's. So it plants what a paid checkout
 * leaves: a succeeded `gift` charge, and the gift pointing at it with the
 * SHA-256 of a random code — the only form of a code the database holds, which
 * is also why the recipient's "Show code" issues a new one rather than showing
 * this. Left behind after the run: a gift's log is append-only.
 */
export async function plantGift(options: {
  readonly recipientUserId: string;
  readonly businessId: string;
  readonly productId: string;
  readonly productName: string;
  readonly businessName: string;
}): Promise<string> {
  const hash = createHash('sha256').update(randomBytes(16)).digest('hex');
  const client = await connect();
  try {
    const { rows: charge } = await client.query<{ id: string }>(
      `INSERT INTO transactions (type, payee_id, amount, fee_amount, currency, stream, surface,
                                 provider, provider_ref, status)
       VALUES ('gift', $1, 2650, 150, 'GBP', 'gift_fee', 'home_masonry', 'stripe', $2, 'succeeded')
       RETURNING id`,
      [options.businessId, `pi_e2e_${hash.slice(0, 16)}`],
    );
    const { rows } = await client.query<{ id: string }>(
      `INSERT INTO gifts (product_id, business_id, product_name, business_name, recipient_kind,
                          recipient_user_id, currency, region, price_amount, gift_fee_amount,
                          commission_amount, status, redeem_code_hash, code_issued_at, expires_at,
                          transaction_id, activated_at)
       VALUES ($1, $2, $3, $4, 'user', $5, 'GBP', 'GB', 2500, 150, 250, 'active', $6, now(),
               now() + interval '30 days', $7, now())
       RETURNING id`,
      [
        options.productId,
        options.businessId,
        options.productName,
        options.businessName,
        options.recipientUserId,
        hash,
        charge[0]?.id,
      ],
    );
    return rows[0]?.id ?? '';
  } finally {
    await client.end();
  }
}

function sha256Hex(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

/**
 * A cost-share settlement as `event.confirmed` would have opened it and its
 * charge job moved it (P77 · TASK-077b): collecting, with a 60% share asked
 * for through a pay link — its token planted as the API mints it, only the
 * SHA-256 stored — and a 40% share already paid. The event id is invented, so
 * the page reads "Untitled event"; the venue is a real listing, so its name
 * shows. The web spec stands in for the mailbox with the returned token.
 */
export async function plantSettlement(options: {
  readonly venueBusinessId: string;
  /** The account the 60% share belongs to, or `null` for somebody invited by address. */
  readonly payerUserId: string | null;
}): Promise<{
  readonly settlementId: string;
  readonly chargeId: string;
  readonly token: string;
  readonly paidChargeId: string;
  readonly paidToken: string;
}> {
  const token = randomBytes(32).toString('base64url');
  const paidToken = randomBytes(32).toString('base64url');
  const client = await connect();
  try {
    const { rows: settlement } = await client.query<{ id: string }>(
      `INSERT INTO settlements (event_id, event_type, venue_business_id, region, currency,
                                total_amount, stream, charge_policy, confirmed_at, charge_due_at,
                                payout_due_at, status)
       VALUES (gen_random_uuid(), 'meetup', $1, 'GB', 'GBP', 5000, 'commission_costshare',
               'on_confirm', now() - interval '1 hour', now() - interval '1 hour',
               now() + interval '3 days', 'collecting')
       RETURNING id`,
      [options.venueBusinessId],
    );
    const settlementId = settlement[0]?.id ?? '';
    const { rows: asked } = await client.query<{ id: string }>(
      `INSERT INTO settlement_charges (settlement_id, party, participant_id, payer_user_id,
                                       share_pct, amount, status, asked_at, pay_by, pay_token_hash)
       VALUES ($1, 'participant', gen_random_uuid(), $2, 60, 3000, 'action_required', now(),
               now() + interval '72 hours', $3)
       RETURNING id`,
      [settlementId, options.payerUserId, sha256Hex(token)],
    );
    const { rows: tx } = await client.query<{ id: string }>(
      `INSERT INTO transactions (type, payee_id, amount, fee_amount, currency, stream, surface,
                                 provider, provider_ref, status)
       VALUES ('settlement', $1, 2000, 0, 'GBP', 'commission_costshare', 'event', 'stripe', $2,
               'succeeded')
       RETURNING id`,
      [options.venueBusinessId, `pi_e2e_${sha256Hex(paidToken).slice(0, 16)}`],
    );
    const { rows: paid } = await client.query<{ id: string }>(
      `INSERT INTO settlement_charges (settlement_id, party, participant_id, share_pct, amount,
                                       status, transaction_id, paid_at, pay_token_hash)
       VALUES ($1, 'participant', gen_random_uuid(), 40, 2000, 'paid', $2, now(), $3)
       RETURNING id`,
      [settlementId, tx[0]?.id, sha256Hex(paidToken)],
    );
    return {
      settlementId,
      chargeId: asked[0]?.id ?? '',
      token,
      paidChargeId: paid[0]?.id ?? '',
      paidToken,
    };
  } finally {
    await client.end();
  }
}

/** The settlement `event.confirmed` opened for an event, with its shares (P77), or `null`. */
export async function settlementOf(eventId: string): Promise<{
  readonly status: string;
  readonly totalAmount: number;
  readonly chargePolicy: string;
  readonly decidedByRps: boolean;
  readonly charges: {
    readonly payerUserId: string | null;
    readonly pct: number;
    readonly amount: number;
    readonly status: string;
  }[];
} | null> {
  const client = await connect();
  try {
    const { rows } = await client.query<{
      id: string;
      status: string;
      total_amount: string;
      charge_policy: string;
      decided_by_rps: boolean;
    }>(
      `SELECT id, status, total_amount, charge_policy, decided_by_rps FROM settlements
        WHERE event_id = $1`,
      [eventId],
    );
    const [row] = rows;
    if (row === undefined) return null;
    const charges = await client.query<{
      payer_user_id: string | null;
      share_pct: number;
      amount: string;
      status: string;
    }>(
      `SELECT payer_user_id, share_pct, amount, status FROM settlement_charges
        WHERE settlement_id = $1 ORDER BY share_pct DESC`,
      [row.id],
    );
    return {
      status: row.status,
      totalAmount: Number(row.total_amount),
      chargePolicy: row.charge_policy,
      decidedByRps: row.decided_by_rps,
      charges: charges.rows.map((charge) => ({
        payerUserId: charge.payer_user_id,
        pct: charge.share_pct,
        amount: Number(charge.amount),
        status: charge.status,
      })),
    };
  } finally {
    await client.end();
  }
}

async function connect(): Promise<Client> {
  const url = process.env['DATABASE_URL'];
  if (url === undefined) throw new Error(DATABASE_REQUIRED);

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
 * verify the first certificate", because the CA is not in the system trust
 * store — and the failure looks exactly like "the database is down".
 *
 * `apps/api`'s `data-source.options.ts` already records the fix and the trap:
 * `pg` parses `sslmode` out of the connection string and the result *replaces*
 * the `ssl` option rather than merging with it, so the mode has to be stripped
 * for `{ ca }` to take effect. This is the same two lines, for the same reason.
 */
function clientConfig(url: string): ClientConfig {
  const caPath = process.env['DATABASE_SSL_CA_PATH'] ?? DEFAULT_CA_PATH;
  const ca = readCa(caPath);

  if (ca === undefined) return { connectionString: url };

  const withoutMode = new URL(url);
  withoutMode.searchParams.delete('sslmode');

  return {
    connectionString: withoutMode.toString(),
    // `rejectUnauthorized: true` with our own CA: the connection verifies the
    // server rather than merely encrypting to it, which is what `verify-full`
    // was asking for in the first place.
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
    // already trusted needs none — so this falls back to the URL's own mode
    // rather than failing.
    return undefined;
  }
}

/** A stable uuid derived from a prefix, so a re-run reuses its own rows. */
function idFor(prefix: string, kind: string): string {
  const hash = [...`${prefix}:${kind}`].reduce(
    (sum, char) => (sum * 31 + char.codePointAt(0)!) >>> 0,
    7,
  );
  const hex = hash.toString(16).padStart(8, '0');
  return `${hex}-0000-4000-8000-${hex.repeat(2).slice(0, 12)}`;
}

async function upsertLocation(
  client: Client,
  row: {
    id: string;
    kind: string;
    name: string;
    slug: string;
    code: string | null;
    parentId: string | null;
  },
): Promise<string> {
  await client.query(
    `INSERT INTO locations (id, kind, parent_id, name, slug, code)
     VALUES ($1, $2, $3, $4, $5, $6)
     ON CONFLICT (id) DO NOTHING`,
    [row.id, row.kind, row.parentId, row.name, row.slug, row.code],
  );
  return row.id;
}

/**
 * One approved, published image with a real variant ladder.
 *
 * Three things have to be true together or the item produces no card, and each
 * of them is a rule stated somewhere else in the codebase:
 *
 * 1. **`published = true`** is what makes `MediaPublicationService` hand out a
 *    CDN URL rather than a signed one, and `feed.presenter.ts` drops a variant
 *    with no public URL — "a short-TTL signed URL served into a feed a client
 *    may cache for minutes would be a broken image".
 * 2. **`media_published_check`** enforces that only an `approved` item may be
 *    published, so both columns have to agree.
 * 3. **the variant names are `IMAGE_VARIANT_NAMES`** — `thumb`, `small`,
 *    `medium`, `large`, ascending. A name outside that list is skipped by every
 *    reader, and the failure is a silently empty feed.
 */
async function insertMedia(
  client: Client,
  options: { ownerType: string; ownerId: string; key: string; position: number },
): Promise<string> {
  const variants = Object.fromEntries(
    (
      [
        ['thumb', 160],
        ['small', 320],
        ['medium', 640],
        ['large', 1280],
      ] as const
    ).map(([name, width]) => [
      name,
      {
        name,
        key: `${options.key}-${name}.webp`,
        contentType: 'image/webp',
        bytes: width * 30,
        width,
        // 4:5, the portrait ratio a masonry tile is built around.
        height: Math.round(width * 1.25),
      },
    ]),
  );

  const { rows } = await client.query<{ id: string }>(
    `INSERT INTO media (owner_type, owner_id, kind, status, published, variants_json,
                        original_key, original_mime, content_hash, byte_size, width, height,
                        position, uploaded_by, caption)
     VALUES ($1, $2, 'image', 'approved', true, $3::jsonb, $4, 'image/webp', $5, 24000, 800, 1000,
             $6, '00000000-0000-4000-8000-000000000001', 'A photograph')
     RETURNING id`,
    [
      options.ownerType,
      options.ownerId,
      JSON.stringify(variants),
      `${options.key}-original.webp`,
      `hash-${options.key}`,
      options.position,
    ],
  );

  return rows[0]?.id ?? '';
}

/* ------------------------------------------------------------------ dating */

/**
 * Two daters the People deck can show each other (P72 · `DATE-1`, `DATE-4`).
 *
 * What the candidate engine needs, written the way the P65 integration suite
 * writes it: **Date Mode on**, a **home location with a centroid** (the engine
 * reads `ST_Y/ST_X(locations.centroid)`, and a city with none is "no location"),
 * a **birthdate** (the geo step carries age, so a dater with none is refused),
 * and a **gender** — read at match creation by `match.first_move_rules`. No
 * `who_i_want_to_date` answer: with none, the query filters on nothing, so the
 * gender option lists that ship empty (q41) do not decide the run.
 *
 * Then the operator's own rebuild of `people_index` (`search:reindex people`):
 * rows written by SQL emit no `user.mode_changed` for the indexer to hear.
 */
export async function seedDaters(
  prefix: string,
  daters: readonly { readonly userId: string; readonly gender: string }[],
): Promise<void> {
  const client = await connect();
  try {
    const countryId = await upsertLocation(client, {
      id: idFor(prefix, 'country'),
      kind: 'country',
      name: 'United Kingdom',
      slug: `${prefix}-united-kingdom`,
      code: 'GB',
      parentId: null,
    });
    const cityId = idFor(prefix, 'city');
    await client.query(
      `INSERT INTO locations (id, kind, parent_id, name, slug, code, centroid)
       VALUES ($1, 'city', $2, 'London', $3, NULL, ST_SetSRID(ST_MakePoint($4, $5), 4326))
       ON CONFLICT (id) DO NOTHING`,
      [cityId, countryId, `${prefix}-london`, LONDON.longitude, LONDON.latitude],
    );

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

    for (const dater of daters) {
      // The registration form names the account (`users.display_name`); the
      // profile's own name is what a card shows, and a profile row made here
      // would otherwise be nameless ("Someone").
      await client.query(
        `INSERT INTO profiles (user_id, display_name, dating_enabled, home_location_id)
         SELECT id, display_name, true, $2 FROM users WHERE id = $1
         ON CONFLICT (user_id) DO UPDATE
            SET dating_enabled = true,
                home_location_id = $2,
                display_name = COALESCE(profiles.display_name, EXCLUDED.display_name)`,
        [dater.userId, cityId],
      );
      for (const [field, value] of [
        [birthdate, '1995-03-01'],
        [gender, dater.gender],
      ] as const) {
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
  execFileSync(process.execPath, ['--env-file-if-exists=.env', REINDEX_SCRIPT, 'people'], {
    cwd: API_DIR,
    stdio: 'pipe',
    timeout: 120_000,
  });
}

/**
 * The three rules a fresh database ships without, each written the way an
 * administrator would (P72):
 *
 * - `dating.daily_like_quota` ships with **no default** and a like is refused
 *   503 `unconfigured` until one is set (P66, q378) — 25 at the global scope;
 * - `match.first_move_rules` ships empty (either may move first, q370) — here
 *   the rule "a woman moves first with a man", so the journey has a rule to see;
 * - the `suggest_a_date` flag ships off (q406).
 *
 * `restoreDatingRules` puts all three back.
 */
export async function allowDating(): Promise<void> {
  await writeConfig('dating.daily_like_quota', 25);
  await writeConfig('match.first_move_rules', {
    rules: [{ mover: { genders: ['woman'] }, other: { genders: ['man'] } }],
  });
  await setFlagState('suggest_a_date', 'enabled');
  // A plan-scoped key is also cached per plan scope (`config:v1:plan:<id>:…`),
  // and an earlier miss there would outlive the global row for a TTL.
  await redisDelMatching('config:v1:*dating.daily_like_quota');
  await redisDelMatching('config:v1:*match.first_move_rules');
}

export async function restoreDatingRules(): Promise<void> {
  await removeConfig('dating.daily_like_quota');
  await removeConfig('match.first_move_rules');
  await setFlagState('suggest_a_date', 'disabled');
}

/** Remove the run's locations; the daters themselves go with `cleanUpAccounts`. */
export async function cleanUpDaters(prefix: string): Promise<void> {
  const client = await connect();
  try {
    await client.query(
      `UPDATE profiles SET home_location_id = NULL
        WHERE home_location_id IN (SELECT id FROM locations WHERE slug LIKE $1)`,
      [`${prefix}%`],
    );
    await client.query(`DELETE FROM locations WHERE slug LIKE $1 AND kind = 'city'`, [
      `${prefix}%`,
    ]);
    await client.query(`DELETE FROM locations WHERE slug LIKE $1`, [`${prefix}%`]);
  } finally {
    await client.end();
  }
}

/* ----------------------------------------------------------- the step-3 pilot */

/**
 * PDD §19 step 3 as `infra/release/pilot-date-events.sh` writes it on staging
 * (P75): Date Events and RPS **in the pilot cities**, for **verified** daters.
 *
 * - `date_events` and `rps_challenge` → `enabled`, targeted at the pilot
 *   country *and* its cities (AND across dimensions, OR within one);
 * - `photo_verification` → `enabled` in the country, so a dater can get the
 *   badge at all;
 * - `photo_verification_required` → `enabled` in the country, which is what
 *   makes the badge a precondition: `VerificationModeHook` refuses every
 *   `DATE_MODE_GATED_KEYS` key — `event.create.date` and `rps.challenge`
 *   among them — at `can()` step 3 for a dater without it;
 * - `share_date` → `enabled` (PRD §7.1 step 6), untargeted.
 *
 * The same values as the script, restated here because a Playwright fixture
 * cannot source a shell file; the script's header is the reasoning. A browser
 * context reaches the pilot only with the edge headers `PILOT_EDGE_HEADERS`
 * names, which the BFF forwards to the API (`forwardedFromHeaders`).
 */
export const PILOT = {
  country: 'CA',
  city: 'Toronto',
  cities: ['Toronto', 'Ottawa', 'Hamilton'],
} as const;

export const PILOT_EDGE_HEADERS: Readonly<Record<string, string>> = {
  'cf-ipcountry': PILOT.country,
  'cf-ipcity': PILOT.city,
};

async function setFlag(
  key: string,
  state: 'enabled' | 'disabled' | 'beta',
  targeting: Readonly<Record<string, readonly string[]>>,
): Promise<void> {
  const client = await connect();
  try {
    await client.query(
      `UPDATE feature_flags SET state = $2, targeting_json = $3::jsonb WHERE key = $1`,
      [key, state, JSON.stringify(targeting)],
    );
  } finally {
    await client.end();
  }
  await redisDel([`flags:v1:${key}`]);
}

export async function enableDateEventPilot(): Promise<void> {
  const place = { countries: [PILOT.country], cities: [...PILOT.cities] };
  const country = { countries: [PILOT.country] };
  await setFlag('date_events', 'enabled', place);
  await setFlag('rps_challenge', 'enabled', place);
  await setFlag('photo_verification', 'enabled', country);
  await setFlag('photo_verification_required', 'enabled', country);
  await setFlag('share_date', 'enabled', {});
}

/** Every flag back to its seeded state: off, untargeted. */
export async function restoreDateEventPilot(): Promise<void> {
  for (const key of [
    'date_events',
    'rps_challenge',
    'photo_verification',
    'photo_verification_required',
    'share_date',
  ]) {
    await setFlag(key, 'disabled', {});
  }
}

/**
 * The `photo_verified` badge, as an approved selfie leaves it (P70's
 * `VERIFICATION_BADGES.setVerified`).
 *
 * Written here rather than earned because the decision is a reviewer's in
 * `apps/admin` (Trust & Safety ▸ Verification, whose spec is P74's
 * `verification.spec.ts`); this journey is about what the badge *unlocks*. The
 * staging pilot earns it through the real queue (`pilot-date-events.sh`).
 */
export async function grantPhotoVerified(userIds: readonly string[]): Promise<void> {
  const client = await connect();
  try {
    for (const userId of userIds) {
      await client.query(
        `INSERT INTO user_badges (user_id, badge_key, status, reason)
         VALUES ($1, 'photo_verified', 'active', 'P75 e2e: a reviewer approved the selfie')
         ON CONFLICT (user_id, badge_key) DO UPDATE
            SET status = 'active', revoked_at = NULL, revoked_by = NULL`,
        [userId],
      );
    }
  } finally {
    await client.end();
  }
  await redisDel(userIds.map((userId) => `entitlement:v1:${userId}`));
}

/** The venue booking a sent Date Event made (P44), or `null`. */
export async function venueBookingOf(
  eventId: string,
): Promise<{ status: string; businessId: string; partySize: number } | null> {
  const client = await connect();
  try {
    const { rows } = await client.query<{
      status: string;
      business_id: string;
      party_size: number;
    }>(
      `SELECT status, business_id, party_size FROM venue_bookings
        WHERE event_id = $1 ORDER BY created_at DESC LIMIT 1`,
      [eventId],
    );
    const [row] = rows;
    return row === undefined
      ? null
      : { status: row.status, businessId: row.business_id, partySize: row.party_size };
  } finally {
    await client.end();
  }
}

/** The cost-share state and each participant's settled share (PDD §8.1, `CS-2`). */
export async function costShareOf(eventId: string): Promise<{
  state: string | null;
  organizerPct: number | null;
  shares: { userId: string | null; pct: number | null }[];
}> {
  const client = await connect();
  try {
    const event = await client.query<{ state: string | null }>(
      `SELECT state FROM events WHERE id = $1`,
      [eventId],
    );
    const scheme = await client.query<{ organizer_share_pct: number | null }>(
      `SELECT organizer_share_pct FROM event_cost_shares WHERE event_id = $1`,
      [eventId],
    );
    const participants = await client.query<{ user_id: string | null; share_pct: string | null }>(
      `SELECT user_id, share_pct FROM event_participants WHERE event_id = $1`,
      [eventId],
    );
    return {
      state: event.rows[0]?.state ?? null,
      organizerPct: scheme.rows[0]?.organizer_share_pct ?? null,
      shares: participants.rows.map((row) => ({
        userId: row.user_id,
        pct: row.share_pct === null ? null : Number(row.share_pct),
      })),
    };
  } finally {
    await client.end();
  }
}

/* ---------------------------------------------------------- P84e · the AI surfaces */

/**
 * Write a config row at the global scope, and bust its cache.
 *
 * Exported for P84e, which has to turn `ai.enabled` off to prove the kill
 * switch: the whole of feature map §33's last row is "disable AI globally",
 * and a surface that kept rendering a paragraph a model wrote would not be
 * behind one.
 */
export async function setConfig(key: string, value: unknown): Promise<void> {
  await writeConfig(key, value);
}

/** That config row back to its catalogued default. */
export async function clearConfig(key: string): Promise<void> {
  await removeConfig(key);
}

/**
 * Write a global config row and answer what was there before (`undefined` for
 * no row), so an `afterAll` restores **that** — the business suite's
 * `setGlobalConfig`, copied.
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
  } finally {
    await client.end();
  }
  await writeConfig(key, value);
  return previous;
}

/** That row back to what `setGlobalConfig` found, or gone if there was none. */
export async function restoreGlobalConfig(key: string, previous: unknown): Promise<void> {
  if (previous === undefined) await removeConfig(key);
  else await writeConfig(key, previous);
}

/**
 * TASK-177: an event's cover as the database holds it — the media row
 * `events.cover_media_id` names, its moderation status and its variants.
 */
export async function eventCoverMedia(
  eventId: string,
): Promise<{ id: string; status: string; variants: string[] } | undefined> {
  const client = await connect();
  try {
    const { rows } = await client.query<{ id: string; status: string; variants: string[] }>(
      `SELECT m.id, m.status, ARRAY(SELECT jsonb_object_keys(m.variants_json)) AS variants
         FROM events e JOIN media m ON m.id = e.cover_media_id
        WHERE e.id = $1`,
      [eventId],
    );
    return rows[0];
  } finally {
    await client.end();
  }
}

/**
 * A capability on the **consumer** default plan, for an account that holds it.
 *
 * `entitlements` ships empty, so on a fresh database every `@Requires()` denies
 * with `reason: 'plan'` — that is the pipeline working. This is the general
 * form of what `allowEventCreation` does for the four event keys.
 */
export async function grantConsumerCapability(
  featureKey: string,
  value: unknown,
  userId: string,
): Promise<void> {
  const client = await connect();
  try {
    await client.query(
      `INSERT INTO entitlements (plan_id, feature_key, value_json)
       SELECT id, $1, $2::jsonb FROM plans WHERE audience = 'consumer' AND is_default
       ON CONFLICT (plan_id, feature_key) DO UPDATE SET value_json = EXCLUDED.value_json`,
      [featureKey, JSON.stringify(value)],
    );
  } finally {
    await client.end();
  }
  await redisDel([`entitlement:v1:${userId}`]);
}

/**
 * Take that cell away again, so the next run starts where a fresh database
 * does — a cell left behind is not inert, it is a capability the next run's
 * "this is refused" assertion will not meet.
 *
 * `userId` is optional because the usual caller is an `afterAll` that is
 * deleting the accounts anyway; without one there is no resolved matrix left
 * to invalidate.
 */
export async function revokeConsumerCapability(featureKey: string, userId?: string): Promise<void> {
  const client = await connect();
  try {
    await client.query(
      `DELETE FROM entitlements
         WHERE feature_key = $1
           AND plan_id IN (SELECT id FROM plans WHERE audience = 'consumer' AND is_default)`,
      [featureKey],
    );
  } finally {
    await client.end();
  }
  if (userId !== undefined) await redisDel([`entitlement:v1:${userId}`]);
}

/**
 * `event.ai_generate` on the consumer default plan (P84e).
 *
 * It is a **quota**, so the cell is `{ "limit": n, "period": "monthly" }`; a
 * bare number is ignored with a log line (P51).
 *
 * This looks like `grantConsumerCapability` and is kept separate because of
 * what it took to get here. §29 sold the key to the **organizer** audience
 * alone until this task, and there is no organizer default plan — so the only
 * fixture that could have made the description button appear had to promote
 * `users.user_type`, mint an active organizer plan with a price and subscribe
 * the account to it. And it still would not have worked, because `uty` is a
 * **claim on the access token**: an account promoted after it signed in keeps
 * the audience it registered with until the token is refreshed. The key now
 * carries `consumer`, which is what §33's Consumer column always said.
 */
export async function allowAiGeneration(userId: string): Promise<void> {
  await grantConsumerCapability('event.ai_generate', { limit: 50, period: 'monthly' }, userId);
  await grantConsumerCapability('event.create.meetup', true, userId);
  await grantConsumerCapability('events.per_month', { limit: null, period: 'monthly' }, userId);
}

/** The three cells `allowAiGeneration` wrote, gone. */
export async function revokeAiGeneration(userId?: string): Promise<void> {
  for (const key of ['event.ai_generate', 'event.create.meetup', 'events.per_month']) {
    // oxlint-disable-next-line no-await-in-loop -- three statements, in order
    await revokeConsumerCapability(key, userId);
  }
}

/**
 * A business digest, as `api-worker`'s nightly job leaves one (P84b).
 *
 * Planted rather than generated, for the reason `apps/admin`'s AI spec
 * records: this repository has no vendor credential, so no model can be asked
 * and every generated-text feature answers its "nothing to show" branch. What
 * the surfaces owe is that *stored* text renders, that it says a machine wrote
 * it, and that the kill switch withdraws it — all three of which are about the
 * read.
 *
 * `business_ai_digests_not_empty_check` refuses a digest with a null summary
 * and two empty arrays, so a fixture that planted nothing would fail at the
 * insert rather than leave a row the page ignores.
 */
export async function plantBusinessDigest(
  businessId: string,
  digest: {
    readonly summary: string;
    readonly highlights: readonly { readonly text: string; readonly reviewId: string }[];
    readonly offerings: readonly {
      readonly productId: string;
      readonly name: string;
      readonly why: string;
    }[];
  },
): Promise<void> {
  const client = await connect();
  try {
    await client.query(
      `INSERT INTO business_ai_digests
         (business_id, summary, highlights, offerings, prompt_key, prompt_version, model,
          source_review_count)
       VALUES ($1, $2, $3::jsonb, $4::jsonb, 'business.digest', 1, 'e2e-fixture', 12)
       ON CONFLICT (business_id) DO UPDATE
          SET summary = EXCLUDED.summary,
              highlights = EXCLUDED.highlights,
              offerings = EXCLUDED.offerings,
              generated_at = now()`,
      [
        businessId,
        digest.summary,
        JSON.stringify(digest.highlights),
        JSON.stringify(digest.offerings),
      ],
    );
  } finally {
    await client.end();
  }
}

/** Every digest for those listings, gone. */
export async function cleanUpBusinessDigests(businessIds: readonly string[]): Promise<void> {
  if (businessIds.length === 0) return;
  const client = await connect();
  try {
    await client
      .query(`DELETE FROM business_ai_digests WHERE business_id = ANY($1::uuid[])`, [businessIds])
      .catch(() => undefined);
  } finally {
    await client.end();
  }
}

/**
 * The trash-talk bot's line on one resolved cycle (P84c).
 *
 * `rps_cycles_banter_resolved_check` refuses a line on a cycle that has not
 * resolved and `rps_cycles_banter_shape_check` refuses one without its
 * instant, so this writes both — the same conditional update the job makes,
 * minus the model. The row count is returned so a spec can fail loudly rather
 * than assert the absence of something it never planted.
 */
export async function plantBanter(gameId: string, cycleNo: number, line: string): Promise<number> {
  const client = await connect();
  try {
    const { rowCount } = await client.query(
      `UPDATE rps_cycles SET banter = $3, banter_at = now()
        WHERE game_id = $1 AND cycle_no = $2 AND resolved_at IS NOT NULL`,
      [gameId, cycleNo, line],
    );
    return rowCount ?? 0;
  } finally {
    await client.end();
  }
}

/* ------------------------------------------- guest surveys and the blur (P85f) */

/**
 * A completed visit and the survey it was texted a link to (`REV-3`).
 *
 * Stands in for the mailbox, the way `plantInvitationLink` does: the real
 * token is minted by `SurveyService.send` and exists in plaintext only in the
 * SMS it is rendered into, so this mints one the same way — 32 random bytes,
 * base64url, only the SHA-256 stored — and hands the plaintext back.
 *
 * The reservation goes in with SQL rather than through the booking flow.
 * `apps/business`'s own reservations spec drives that flow and asserts it; a
 * survey spec that re-drove it would be testing somebody else's criterion and
 * would have four more ways to fail for a reason that is not about surveys.
 */
export async function plantGuestSurvey(options: {
  readonly prefix: string;
  readonly businessId: string;
  readonly guestName: string;
  readonly partySize?: number;
  /** An `expires_at` in the past. The read still answers; the answer is 410. */
  readonly expired?: boolean;
  /** Already answered, so the read says so and a second answer is 409. */
  readonly answered?: boolean;
  /** What the survey asked. Frozen on the row at send, as the real one is. */
  readonly template?: unknown;
}): Promise<{
  readonly token: string;
  readonly surveyId: string;
  readonly reservationId: string;
  readonly code: string;
}> {
  const token = randomBytes(32).toString('base64url');
  const hash = createHash('sha256').update(token, 'utf8').digest('hex');
  // Six characters, matching `reservations_code_key`'s shape, unique per run.
  const code = randomBytes(4).toString('hex').slice(0, 6).toUpperCase();
  const template = options.template ?? {
    aspects: ['food', 'drinks', 'service', 'staff'],
    askNps: true,
    questions: [],
  };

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
        `${code}`,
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

    const expiresAt =
      options.expired === true
        ? new Date(Date.now() - 60 * 60 * 1_000)
        : new Date(Date.now() + 7 * 24 * 60 * 60 * 1_000);
    /*
     * `guest_surveys_expiry_check` is `expires_at > sent_at`, so an expired
     * row needs a `sent_at` older still — which is what a real one looks like
     * anyway: sent after the visit, lapsed a week later.
     */
    const sentAt = new Date(expiresAt.getTime() - 24 * 60 * 60 * 1_000);

    const { rows: survey } = await client.query<{ id: string }>(
      `INSERT INTO guest_surveys (business_id, reservation_id, status, token_hash, template,
                                  sent_at, expires_at, answered_at, ratings, nps, answers, comment)
       VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7, $8, $9::jsonb, $10, $11::jsonb, $12)
       RETURNING id`,
      options.answered === true
        ? [
            options.businessId,
            reservationId,
            'answered',
            hash,
            JSON.stringify(template),
            sentAt.toISOString(),
            expiresAt.toISOString(),
            new Date().toISOString(),
            JSON.stringify({ food: 5, service: 4 }),
            9,
            JSON.stringify([]),
            `${options.prefix} the risotto was the best thing on the table`,
          ]
        : [
            options.businessId,
            reservationId,
            'sent',
            hash,
            JSON.stringify(template),
            sentAt.toISOString(),
            expiresAt.toISOString(),
            null,
            JSON.stringify({}),
            null,
            JSON.stringify([]),
            null,
          ],
    );

    return { token, surveyId: survey[0]?.id ?? '', reservationId, code };
  } finally {
    await client.end();
  }
}

/** Every survey and reservation a run planted, gone. Cascades from the booking. */
export async function cleanUpGuestSurveys(businessId: string): Promise<void> {
  const client = await connect();
  try {
    await client.query(`DELETE FROM reservations WHERE business_id = $1`, [businessId]);
  } finally {
    await client.end();
  }
}

/**
 * Mark a listing's photographs `sensitive`, the way the Private Detector would
 * (`MED-1`, P85a).
 *
 * **`published` goes false with it**, because that is what the pipeline does
 * and it is the half that matters: a sensitive item is never promoted to the
 * public bucket, so its variants arrive as short-TTL signed URLs and the cover
 * is a property of the platform rather than a convention a client honours.
 * Leaving `published` true would seed a state the API cannot produce and would
 * make the spec pass for the wrong reason.
 *
 * Returns the ids, so a spec can put them back.
 */
export async function markMediaSensitive(
  ownerType: string,
  ownerId: string,
): Promise<readonly string[]> {
  const client = await connect();
  try {
    const { rows } = await client.query<{ id: string }>(
      `UPDATE media SET sensitive = true, published = false
        WHERE owner_type = $1 AND owner_id = $2 AND status = 'approved'
        RETURNING id`,
      [ownerType, ownerId],
    );
    return rows.map((row) => row.id);
  } finally {
    await client.end();
  }
}

/** Put them back, so the next suite sees the listing it expects. */
export async function clearMediaSensitive(mediaIds: readonly string[]): Promise<void> {
  if (mediaIds.length === 0) return;
  const client = await connect();
  try {
    await client.query(
      `UPDATE media SET sensitive = false, published = true WHERE id = ANY($1::uuid[])`,
      [mediaIds],
    );
  } finally {
    await client.end();
  }
}

/** Whether a report reached `media_reports` — the assertion a UI cannot make. */
export async function mediaReportCount(mediaId: string): Promise<number> {
  const client = await connect();
  try {
    const { rows } = await client.query<{ count: string }>(
      `SELECT count(*)::text AS count FROM media_reports WHERE media_id = $1`,
      [mediaId],
    );
    return Number(rows[0]?.count ?? '0');
  } finally {
    await client.end();
  }
}

/** The answers a survey row actually stored — the assertion a thank-you page cannot make. */
export async function guestSurveyRow(surveyId: string): Promise<{
  readonly status: string;
  readonly ratings: Record<string, number>;
  readonly nps: number | null;
  readonly comment: string | null;
} | null> {
  const client = await connect();
  try {
    const { rows } = await client.query<{
      status: string;
      ratings: Record<string, number>;
      nps: number | null;
      comment: string | null;
    }>(`SELECT status, ratings, nps, comment FROM guest_surveys WHERE id = $1`, [surveyId]);
    return rows[0] ?? null;
  } finally {
    await client.end();
  }
}

/* ----------------------------------------------- the queue and the door (P86c) */

/**
 * Move an event's start, so a spec can stand on either side of the check-in
 * window without waiting for one.
 *
 * The window is `checkInWindow(startsAt, durationMin, opensBefore, closesAfter)`
 * measured from the event's **end** (PRD §12 q637), and both offsets are config
 * rows. Moving the event is therefore the only way to test the boundary that
 * does not also change a platform rule for every other event in the database —
 * and it is what an organizer rescheduling does anyway.
 */
export async function moveEventStart(eventId: string, startsAt: Date): Promise<void> {
  const client = await connect();
  try {
    await client.query(`UPDATE events SET starts_at = $2 WHERE id = $1`, [eventId, startsAt]);
  } finally {
    await client.end();
  }
}

/** The event a spec created, by the title it chose. */
export async function eventIdByTitle(title: string): Promise<string> {
  const client = await connect();
  try {
    const found = await client.query<{ id: string }>(
      `SELECT id FROM events WHERE title = $1 ORDER BY created_at DESC LIMIT 1`,
      [title],
    );
    const id = found.rows[0]?.id;
    if (id === undefined) throw new Error(`No event titled ${title}`);
    return id;
  } finally {
    await client.end();
  }
}

/**
 * Somebody else's RSVP, written the way the API writes one.
 *
 * A spec that filled an event through the browser would need one signed-in
 * context per seat, which is three contexts to prove a rule about the fourth.
 * The row is the same row `ResponseService` writes — `status`, `guests` and
 * `responded_at` — and the headcount is a sum over exactly these, so filling
 * the event this way is filling it.
 */
export async function plantRsvp(eventId: string, userId: string, guests = 0): Promise<void> {
  const client = await connect();
  try {
    await client.query(
      `INSERT INTO rsvps (event_id, user_id, status, guests, answers_json, responded_at)
       VALUES ($1, $2, 'going', $3, '[]'::jsonb, now())
       ON CONFLICT (event_id, user_id)
       DO UPDATE SET status = 'going', guests = EXCLUDED.guests, responded_at = now()`,
      [eventId, userId, guests],
    );
  } finally {
    await client.end();
  }
}

/**
 * The registration form as stored (P100j), read raw: `questions_json` is what
 * the builder's save wrote, under the oldest vocabulary that can say each
 * question (ADR-139 §1), so a spec reads the column rather than the API's
 * upgraded view.
 */
export async function rsvpSettingsRow(
  eventId: string,
): Promise<{ capacity: number | null; questions: { id: string; type: string }[] } | undefined> {
  const client = await connect();
  try {
    const found = await client.query<{
      capacity: number | null;
      questions_json: { id: string; type: string }[];
    }>(`SELECT capacity, questions_json FROM event_rsvp_settings WHERE event_id = $1`, [eventId]);
    const row = found.rows[0];
    return row === undefined
      ? undefined
      : { capacity: row.capacity, questions: row.questions_json };
  } finally {
    await client.end();
  }
}

/** One person's RSVP and the answers stored with it (P100j). */
export async function rsvpAnswersOf(
  eventId: string,
  userId: string,
): Promise<{ status: string; answers: { questionId: string; value: unknown }[] } | undefined> {
  const client = await connect();
  try {
    const found = await client.query<{
      status: string;
      answers_json: { questionId: string; value: unknown }[];
    }>(`SELECT status, answers_json FROM rsvps WHERE event_id = $1 AND user_id = $2`, [
      eventId,
      userId,
    ]);
    const row = found.rows[0];
    return row === undefined ? undefined : { status: row.status, answers: row.answers_json };
  } finally {
    await client.end();
  }
}

/** Take a planted RSVP away, which is what freeing a place looks like. */
export async function cancelPlantedRsvp(eventId: string, userId: string): Promise<void> {
  const client = await connect();
  try {
    await client.query(
      `UPDATE rsvps SET status = 'not_going', guests = 0, responded_at = now()
        WHERE event_id = $1 AND user_id = $2`,
      [eventId, userId],
    );
  } finally {
    await client.end();
  }
}

/** One person's waitlist entry, as the API stored it. */
export async function waitlistEntryOf(
  eventId: string,
  userId: string,
): Promise<{ readonly status: string; readonly claimExpiresAt: Date | null } | undefined> {
  const client = await connect();
  try {
    const found = await client.query<{ status: string; claim_expires_at: Date | null }>(
      `SELECT status, claim_expires_at FROM event_waitlist_entries
        WHERE event_id = $1 AND user_id = $2`,
      [eventId, userId],
    );
    const row = found.rows[0];
    return row === undefined
      ? undefined
      : { status: row.status, claimExpiresAt: row.claim_expires_at };
  } finally {
    await client.end();
  }
}

/** What the door recorded for one person, straight off the row. */
export async function attendanceOf(
  eventId: string,
  userId: string,
): Promise<string | null | undefined> {
  const client = await connect();
  try {
    const found = await client.query<{ attendance: string | null }>(
      `SELECT attendance FROM rsvps WHERE event_id = $1 AND user_id = $2`,
      [eventId, userId],
    );
    return found.rows[0]?.attendance;
  } finally {
    await client.end();
  }
}

/* ------------------------------------------------ P88d · organizer broadcasts */

/**
 * What the API stored for a subject's broadcasts (P88d · `NOT-1`): the row and
 * how many recipients the fan-out wrote. Read from the tables rather than off
 * the screen, because the campaign list is the thing under test (P83d).
 */
export async function broadcastRowsFor(subjectId: string): Promise<
  readonly {
    readonly id: string;
    readonly audience: string;
    readonly status: string;
    readonly recipients: number;
    readonly opened: number;
  }[]
> {
  const client = await connect();
  try {
    const found = await client.query<{
      id: string;
      audience: string;
      status: string;
      recipients: string;
      opened: string;
    }>(
      `SELECT b.id, b.audience_kind AS audience, b.status,
              (SELECT count(*) FROM organizer_broadcast_recipients r WHERE r.broadcast_id = b.id)
                AS recipients,
              (SELECT count(*) FROM organizer_broadcast_recipients r
                WHERE r.broadcast_id = b.id AND r.opened_at IS NOT NULL) AS opened
         FROM organizer_broadcasts b
        WHERE b.subject_id = $1
        ORDER BY b.created_at`,
      [subjectId],
    );
    return found.rows.map((row) => ({
      id: row.id,
      audience: row.audience,
      status: row.status,
      recipients: Number(row.recipients),
      opened: Number(row.opened),
    }));
  } finally {
    await client.end();
  }
}

/** Remove a run's broadcasts; the recipients cascade. There is no FK to the subject. */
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

/* ------------------------------------------------------------ Talk (P88e) */

/** One Talk thread as the table holds it, with its replies' states. */
export async function forumThreadRow(threadId: string): Promise<{
  readonly title: string | null;
  readonly status: string;
  readonly replyCount: number;
  readonly replies: readonly { readonly body: string | null; readonly status: string }[];
} | null> {
  const client = await connect();
  try {
    const thread = await client.query<{
      title: string | null;
      status: string;
      reply_count: number;
    }>(`SELECT title, status, reply_count FROM forum_threads WHERE id = $1`, [threadId]);
    const row = thread.rows[0];
    if (row === undefined) return null;
    const replies = await client.query<{ body: string | null; status: string }>(
      `SELECT body, status FROM forum_replies WHERE thread_id = $1 ORDER BY created_at, id`,
      [threadId],
    );
    return {
      title: row.title,
      status: row.status,
      replyCount: row.reply_count,
      replies: replies.rows,
    };
  } finally {
    await client.end();
  }
}

/** How many Trust & Safety reports name this Talk post (`talk_post`). */
export async function talkReportCount(postId: string): Promise<number> {
  const client = await connect();
  try {
    const found = await client.query<{ n: string }>(
      `SELECT count(*) AS n FROM reports WHERE entity_type = 'talk_post' AND entity_id = $1`,
      [postId],
    );
    return Number(found.rows[0]?.n ?? 0);
  } finally {
    await client.end();
  }
}

/**
 * Remove every Talk thread (replies cascade) written by these accounts, and
 * the Trust & Safety cases opened about them. Run before the accounts go:
 * `author_id` has no foreign key, so nothing else would.
 */
export async function cleanUpForum(authorIds: readonly string[]): Promise<void> {
  if (authorIds.length === 0) return;
  const client = await connect();
  try {
    await client.query(
      `DELETE FROM cases
        WHERE entity_type = 'talk_post'
          AND entity_id IN (
            SELECT id FROM forum_threads WHERE author_id = ANY($1::uuid[])
            UNION
            SELECT r.id FROM forum_replies r
              JOIN forum_threads t ON t.id = r.thread_id
             WHERE t.author_id = ANY($1::uuid[]) OR r.author_id = ANY($1::uuid[]))`,
      [[...authorIds]],
    );
    await client.query(`DELETE FROM forum_replies WHERE author_id = ANY($1::uuid[])`, [
      [...authorIds],
    ]);
    await client.query(`DELETE FROM forum_threads WHERE author_id = ANY($1::uuid[])`, [
      [...authorIds],
    ]);
  } finally {
    await client.end();
  }
}

/** A supported city's id by name — the seeded staging cities (`Toronto`). */
export async function supportedCityId(name: string): Promise<string | null> {
  const client = await connect();
  try {
    const found = await client.query<{ id: string }>(
      `SELECT id FROM locations WHERE kind = 'city' AND supported AND name = $1 LIMIT 1`,
      [name],
    );
    return found.rows[0]?.id ?? null;
  } finally {
    await client.end();
  }
}

/** The city and category `talk.spec.ts` and `phase4-gate.spec.ts` post a thread in. */
export const TALK_CITY = 'Toronto';
export const TALK_CATEGORY = 'Coffee Shops';

/** What `ensureTalkPlace` had to create, so `removeTalkPlace` takes away only that. */
export interface CreatedTalkPlace {
  readonly locationIds: readonly string[];
  readonly categoryId: string | null;
}

/**
 * The supported city and the category `talk.spec.ts` and `phase4-gate.spec.ts`
 * post in (TASK-108h). Only the staging seed makes a Toronto, so on a database
 * seeded by `db:seed` alone — every CI run — both specs skipped. Created when
 * absent, under a slug no other row uses, and taken away by `removeTalkPlace`.
 *
 * Called from `global-setup.ts`, before any page renders: the consumer app
 * keeps the forum's cities and categories under `'use cache'` for hours, so a
 * city created after `a11y.spec.ts` had rendered `/talk` would never appear.
 */
export async function ensureTalkPlace(
  city: string = TALK_CITY,
  category: string = TALK_CATEGORY,
): Promise<CreatedTalkPlace> {
  const client = await connect();
  try {
    const unique = randomBytes(4).toString('hex');
    const locationIds: string[] = [];
    let categoryId: string | null = null;
    const foundCity = await client.query(
      `SELECT 1 FROM locations WHERE kind = 'city' AND supported AND name = $1 LIMIT 1`,
      [city],
    );
    if (foundCity.rowCount === 0) {
      const country = await client.query<{ id: string }>(
        `INSERT INTO locations (kind, parent_id, name, slug, code)
         VALUES ('country', NULL, 'Canada', $1, NULL) RETURNING id`,
        [`e2e-talk-ca-${unique}`],
      );
      const countryId = country.rows[0]!.id;
      locationIds.push(countryId);
      const created = await client.query<{ id: string }>(
        `INSERT INTO locations (kind, parent_id, name, slug, code, supported)
         VALUES ('city', $1, $2, $3, NULL, true) RETURNING id`,
        [countryId, city, `e2e-talk-city-${unique}`],
      );
      locationIds.unshift(created.rows[0]!.id);
    }
    const foundCategory = await client.query(
      `SELECT 1 FROM categories WHERE kind = 'business' AND status = 'active' AND name = $1 LIMIT 1`,
      [category],
    );
    if (foundCategory.rowCount === 0) {
      const created = await client.query<{ id: string }>(
        `INSERT INTO categories (kind, parent_id, name, slug, status)
         VALUES ('business', NULL, $1, $2, 'active') RETURNING id`,
        [category, `e2e-talk-category-${unique}`],
      );
      categoryId = created.rows[0]!.id;
    }
    return { locationIds, categoryId };
  } finally {
    await client.end();
  }
}

/** Take away what `ensureTalkPlace` created, with any thread a failed spec left in it. */
export async function removeTalkPlace(created: CreatedTalkPlace): Promise<void> {
  if (created.locationIds.length === 0 && created.categoryId === null) return;
  const client = await connect();
  try {
    const threads = `SELECT id FROM forum_threads
                      WHERE location_id = ANY($1::uuid[]) OR category_id = $2::uuid`;
    const ids = [[...created.locationIds], created.categoryId];
    await client.query(`DELETE FROM forum_replies WHERE thread_id IN (${threads})`, ids);
    await client.query(`DELETE FROM forum_threads WHERE id IN (${threads})`, ids);
    // City first, then its country: `locationIds` is in that order.
    for (const id of created.locationIds) {
      await client.query(`DELETE FROM locations WHERE id = $1`, [id]);
    }
    if (created.categoryId !== null) {
      await client.query(`DELETE FROM categories WHERE id = $1`, [created.categoryId]);
    }
  } finally {
    await client.end();
  }
}

/*
 * ---------------------------------------------------------------------------
 * P88f · an official event on the consumer surface
 * ---------------------------------------------------------------------------
 */

/**
 * Grant an internal role the way the admin fixtures make their first operator
 * (there is no other way to), and bust the role cache: `RbacService` reads
 * `rbac:v1:<userId>` before the table.
 */
export async function grantInternalRole(userId: string, role: string): Promise<void> {
  const client = await connect();
  try {
    await client.query(
      `INSERT INTO user_roles (user_id, role_id, scope_id)
       SELECT $1, id, NULL FROM roles WHERE key = $2
       ON CONFLICT DO NOTHING`,
      [userId, role],
    );
  } finally {
    await client.end();
  }
  await redisDel([`rbac:v1:${userId}`]);
}

/**
 * A published official event, written as the staff console writes one (P88c):
 * `community`, free, no venue, no group, `organizer_user_id` naming the staff
 * member who created it. The console itself is `apps/admin`'s spec; this is
 * about how the consumer surfaces present what it made.
 */
export async function plantOfficialEvent(title: string, creatorId: string): Promise<string> {
  const client = await connect();
  try {
    const { rows } = await client.query<{ id: string }>(
      `INSERT INTO events (type, status, organizer_user_id, title, description, starts_at,
                           duration_min, timezone, format, is_paid, currency, published_at)
       VALUES ('community', 'published', $1, $2, 'A picnic for everybody.',
               now() + interval '10 days', 120, 'Europe/London', 'in_person', false, 'GBP', now())
       RETURNING id`,
      [creatorId, title],
    );
    return rows[0]!.id;
  } finally {
    await client.end();
  }
}

/** The name a broadcast was frozen under at send. */
export async function broadcastSenderName(broadcastId: string): Promise<string | null> {
  const client = await connect();
  try {
    const { rows } = await client.query<{ sender_name: string }>(
      `SELECT sender_name FROM organizer_broadcasts WHERE id = $1`,
      [broadcastId],
    );
    return rows[0]?.sender_name ?? null;
  } finally {
    await client.end();
  }
}

/**
 * A flag's current state, so a spec that flips one can put back exactly what
 * it found (P90b) — `disableFlag` would turn off a flag another spec had left
 * on, which is a failure in somebody else's run.
 */
export async function flagStateOf(key: string): Promise<string> {
  const client = await connect();
  try {
    const { rows } = await client.query<{ state: string }>(
      `SELECT state FROM feature_flags WHERE key = $1`,
      [key],
    );
    const state = rows[0]?.state;
    if (state === undefined) throw new Error(`no feature_flags row for ${key}; run db:seed`);
    return state;
  } finally {
    await client.end();
  }
}

/** Put a flag back in the state `flagStateOf` read. */
export async function restoreFlagState(key: string, state: string): Promise<void> {
  const client = await connect();
  try {
    await client.query(`UPDATE feature_flags SET state = $2 WHERE key = $1`, [key, state]);
  } finally {
    await client.end();
  }
  await redisDel([`flags:v1:${key}`]);
}

/** The acceptance rows an account has for one legal document — what the server stored. */
export async function legalAcceptancesOf(
  userId: string,
  kind: string,
): Promise<{ version: number; platform: string | null }[]> {
  const client = await connect();
  try {
    const { rows } = await client.query<{ version: number; platform: string | null }>(
      `SELECT version, platform FROM legal_acceptances
        WHERE user_id = $1 AND kind = $2 ORDER BY version`,
      [userId, kind],
    );
    return rows;
  } finally {
    await client.end();
  }
}

/* ------------------------------------------- TASK-092i support requests */

/** The support requests an account has filed, as stored — newest first. */
export async function supportRequestsOf(
  userId: string,
): Promise<
  readonly { readonly subject: string; readonly status: string; readonly tier: string }[]
> {
  const client = await connect();
  try {
    const { rows } = await client.query<{ subject: string; status: string; tier: string }>(
      `SELECT subject, status, tier FROM support_requests WHERE user_id = $1 ORDER BY created_at DESC`,
      [userId],
    );
    return rows;
  } finally {
    await client.end();
  }
}

/**
 * Open requests planted up to a count, so the next filing meets
 * `support.open_requests_max` (5 shipped, PRD §12 q821) without five browser
 * round trips.
 */
export async function plantOpenSupportRequests(userId: string, count: number): Promise<void> {
  const client = await connect();
  try {
    await client.query(
      `INSERT INTO support_requests (user_id, subject, body, tier)
       SELECT $1, 'Planted request ' || n, 'Planted so the next filing meets the cap.', 'standard'
         FROM generate_series(1, $2::int) AS n`,
      [userId, count],
    );
  } finally {
    await client.end();
  }
}

export async function cleanUpSupportRequestsOf(userId: string): Promise<void> {
  const client = await connect();
  try {
    await client.query(`DELETE FROM support_requests WHERE user_id = $1`, [userId]);
  } finally {
    await client.end();
  }
}

/**
 * TASK-094a · a **live** Featured-masonry promotion of a product, as the ad
 * server's `servingCampaigns` reads one: `active`, `approved`, inside its
 * window. Planted rather than bought, because a purchase ends in a Stripe
 * webhook and a review decision, and the subject of this fixture is what a
 * page does with a unit — not how a unit comes to exist (P93a walks that).
 *
 * Removed with its package by `cleanUpAdPackages`.
 */
export async function plantLivePromotion(options: {
  readonly packageId: string;
  readonly businessId: string;
  readonly productId: string;
  readonly placements: readonly string[];
  readonly headline: string;
}): Promise<string> {
  const client = await connect();
  try {
    const { rows } = await client.query<{ id: string }>(
      `INSERT INTO ad_campaigns
         (business_id, kind, status, name, objective, subject_type, subject_id, placements,
          targeting, currency, timezone, starts_at, ends_at, package_id, price_minor,
          duration_days, headline, body, cta, review_status)
       VALUES ($1, 'featured_masonry', 'active', $2, 'traffic', 'product', $3, $4::text[],
               '{}'::jsonb, 'GBP', 'UTC', now() - interval '1 hour', now() + interval '1 day',
               $5, 1999, 7, $2, 'Planted by the TASK-094a spec.', 'shop', 'approved')
       RETURNING id`,
      [
        options.businessId,
        options.headline,
        options.productId,
        options.placements,
        options.packageId,
      ],
    );
    return rows[0]?.id ?? '';
  } finally {
    await client.end();
  }
}

/**
 * TASK-094a · whether the API recorded a click on an impression: the
 * first-click marker `ClickService` sets (`ads:ic:<impressionId>`, `adKeys.clicked`)
 * before it judges the click, so a click it counted as invalid is recorded too.
 */
export async function adClickRecorded(impressionId: string): Promise<boolean> {
  const redis = new Redis(redisUrl(), { maxRetriesPerRequest: 1, lazyConnect: true });
  try {
    await redis.connect();
    return (await redis.exists(`ads:ic:${impressionId}`)) === 1;
  } finally {
    redis.disconnect();
  }
}

/**
 * TASK-094a · an active, priced **consumer** plan, so the plan screen has
 * something to sell. Every seeded consumer plan but the free one ships
 * `draft` (PLAN-1's tiers are an administrator's to price), so a fresh
 * database has nothing on sale.
 */
export async function plantConsumerPlan(options: {
  readonly slug: string;
  readonly name: string;
  readonly amountMinor: number;
}): Promise<string> {
  const client = await connect();
  try {
    const { rows } = await client.query<{ id: string }>(
      `INSERT INTO plans (slug, audience, name, description, price_json, interval, status)
       VALUES ($1, 'consumer', $2, 'Planted by the TASK-094a spec.',
               jsonb_build_object('amount', $3::int, 'currency', 'GBP'), 'monthly', 'active')
       ON CONFLICT (slug) DO UPDATE SET status = 'active', price_json = EXCLUDED.price_json
       RETURNING id`,
      [options.slug, options.name, options.amountMinor],
    );
    return rows[0]?.id ?? '';
  } finally {
    await client.end();
  }
}

/** Take the planted plans away again (none can have subscribers: nothing was charged). */
export async function cleanUpPlans(slugPrefix: string): Promise<void> {
  const client = await connect();
  try {
    await client.query(
      `DELETE FROM entitlements WHERE plan_id IN (SELECT id FROM plans WHERE slug LIKE $1)`,
      [`${slugPrefix}%`],
    );
    await client.query(`DELETE FROM plans WHERE slug LIKE $1`, [`${slugPrefix}%`]);
  } finally {
    await client.end();
  }
}

/**
 * TASK-094b · one active consumables pack priced everywhere (`country` NULL),
 * so the wallet screen has something on sale. The seed ships no packs: pricing
 * one is an administrator's decision (`/admin/consumables`).
 */
export async function plantConsumableSku(options: {
  readonly code: string;
  readonly kind: 'superswipe' | 'spotlight' | 'note';
  readonly quantity: number;
  readonly amountMinor: number;
}): Promise<void> {
  const client = await connect();
  try {
    const { rows } = await client.query<{ id: string }>(
      `INSERT INTO consumable_skus (code, kind, quantity, expiry_days, active)
       VALUES ($1, $2, $3, 90, true)
       ON CONFLICT (code) DO UPDATE SET active = true
       RETURNING id`,
      [options.code, options.kind, options.quantity],
    );
    const skuId = rows[0]?.id ?? '';
    await client.query(`DELETE FROM consumable_sku_prices WHERE sku_id = $1`, [skuId]);
    await client.query(
      `INSERT INTO consumable_sku_prices (sku_id, country, currency, amount)
       VALUES ($1, NULL, 'GBP', $2)`,
      [skuId, options.amountMinor],
    );
  } finally {
    await client.end();
  }
}

/** Take the planted packs away; a pack with a recorded purchase is only switched off. */
export async function cleanUpConsumableSkus(codePrefix: string): Promise<void> {
  const client = await connect();
  try {
    await client.query(`UPDATE consumable_skus SET active = false WHERE code LIKE $1`, [
      `${codePrefix}%`,
    ]);
    await client.query(
      `DELETE FROM consumable_sku_prices
        WHERE sku_id IN (SELECT id FROM consumable_skus WHERE code LIKE $1)`,
      [`${codePrefix}%`],
    );
    await client
      .query(`DELETE FROM consumable_skus WHERE code LIKE $1`, [`${codePrefix}%`])
      .catch(() => undefined);
  } finally {
    await client.end();
  }
}

/**
 * TASK-094b · an App Store subscription on the free consumer plan, live, as a
 * verified store notification would have written it — what the deletion
 * screen's q498 notice is about. `billing_subscriptions` has no foreign key to
 * `users`, so {@link cleanUpStoreSubscriptions} takes it away explicitly.
 */
export async function plantStoreSubscription(
  userId: string,
  store: 'apple' | 'google',
): Promise<void> {
  const client = await connect();
  try {
    await client.query(
      `INSERT INTO billing_subscriptions
         (user_id, plan_id, status, currency, store, store_original_id, store_product_id,
          store_environment, current_period_start, current_period_end)
       SELECT $1::uuid, id, 'active', 'GBP', $2, 'p94b-' || $1::text, 'com.jeiger.plus', 'sandbox',
              now() - interval '1 day', now() + interval '29 days'
         FROM plans WHERE audience = 'consumer' AND is_default LIMIT 1`,
      [userId, store],
    );
  } finally {
    await client.end();
  }
}

export async function cleanUpStoreSubscriptions(userIds: readonly string[]): Promise<void> {
  const client = await connect();
  try {
    await client.query(`DELETE FROM billing_subscriptions WHERE user_id = ANY($1::uuid[])`, [
      userIds,
    ]);
  } finally {
    await client.end();
  }
}

/** TASK-094b · the organizer verification requests an account filed, as stored. */
export async function organizerVerificationsOf(userId: string): Promise<
  {
    readonly status: string;
    readonly subjectType: string;
    readonly reference: string | null;
    readonly documents: number;
    readonly ownDocuments: number;
  }[]
> {
  const client = await connect();
  try {
    const { rows } = await client.query<{
      status: string;
      subject_type: string;
      reference: string | null;
      documents: number;
      own_documents: number;
    }>(
      `SELECT v.status, v.subject_type, v.reference,
              cardinality(v.document_media_ids) AS documents,
              (SELECT count(*)::int FROM media m
                WHERE m.id = ANY(v.document_media_ids)
                  AND m.owner_type = 'verification' AND m.owner_id = $1) AS own_documents
         FROM verifications v
        WHERE v.subject_id = $1 AND v.kind = 'organizer'
        ORDER BY v.created_at DESC`,
      [userId],
    );
    return rows.map((row) => ({
      status: row.status,
      subjectType: row.subject_type,
      reference: row.reference,
      documents: row.documents,
      ownDocuments: row.own_documents,
    }));
  } finally {
    await client.end();
  }
}

/** The organizer requests and verification media the TASK-094b spec left behind. */
export async function cleanUpOrganizerVerifications(userIds: readonly string[]): Promise<void> {
  const client = await connect();
  try {
    await client.query(
      `DELETE FROM verifications WHERE kind = 'organizer' AND subject_id = ANY($1::uuid[])`,
      [userIds],
    );
    await client.query(
      `DELETE FROM media WHERE owner_type = 'verification' AND owner_id = ANY($1::uuid[])`,
      [userIds],
    );
  } finally {
    await client.end();
  }
}

/*
 * ---------------------------------------------------------------------------
 * TASK-094c · Request a Quote and appointments
 * ---------------------------------------------------------------------------
 */

/** What `allowServices` changed, so `restoreServices` can put exactly that back. */
export interface ServicesRestore {
  readonly flag: string;
  readonly cell: unknown;
}

/**
 * Everything a lead and an appointment need before they can reach a business,
 * that a fresh database gives nobody (P93b's `allowQuotes`, for the consumer
 * side):
 *
 * - **`owner_user_id`** on the listing and the owner's `business.owner` role —
 *   `ServiceTargetsService` asks `can('raq')` **on the owner's plan**, and the
 *   owner answers the lead with a quote through `@Requires('raq')`;
 * - **`user_type = 'business'`** for the owner (PRD §12 q543), before they sign in;
 * - **`raq`** on the business audience's default plan (the matrix ships empty);
 * - **the `services` flag**, which ships off;
 * - the listing's own switches — taking leads, and a JEIGER calendar open
 *   09:00–17:00 every day in hour slots — which are the owner's decision and
 *   would otherwise be written through the dashboard.
 */
export async function allowServices(options: {
  readonly businessId: string;
  readonly ownerUserId: string;
}): Promise<ServicesRestore> {
  const flag = await flagStateOf('services');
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
    await client.query(
      `INSERT INTO user_roles (user_id, role_id, scope_id)
       SELECT $1, id, $2 FROM roles WHERE key = 'business.owner'
       ON CONFLICT DO NOTHING`,
      [options.ownerUserId, options.businessId],
    );
    const before = await client.query<{ value_json: unknown }>(
      `SELECT e.value_json FROM entitlements e JOIN plans p ON p.id = e.plan_id
        WHERE p.audience = 'business' AND p.is_default AND e.feature_key = 'raq'`,
    );
    cell = before.rows[0]?.value_json;
    await client.query(
      `INSERT INTO entitlements (plan_id, feature_key, value_json)
       SELECT id, 'raq', 'true'::jsonb FROM plans WHERE audience = 'business' AND is_default
       ON CONFLICT (plan_id, feature_key) DO UPDATE SET value_json = EXCLUDED.value_json`,
    );
    const windows = Object.fromEntries(
      Array.from({ length: 7 }, (_, weekday) => [
        String(weekday),
        [{ opens: '09:00', closes: '17:00' }],
      ]),
    );
    await client.query(
      `INSERT INTO service_settings (business_id, accepting_leads, nearby_jobs, appointment_mode,
                                     slot_minutes, windows)
       VALUES ($1, true, false, 'jeiger', 60, $2::jsonb)
       ON CONFLICT (business_id) DO UPDATE
         SET accepting_leads = true, appointment_mode = 'jeiger', slot_minutes = 60,
             windows = EXCLUDED.windows`,
      [options.businessId, JSON.stringify(windows)],
    );
    await client.query(`UPDATE feature_flags SET state = 'enabled' WHERE key = 'services'`);
  } finally {
    await client.end();
  }
  await redisDel([
    'flags:v1:services',
    `entitlement:v1:${options.ownerUserId}`,
    `rbac:v1:${options.ownerUserId}`,
  ]);
  return { flag, cell };
}

export async function restoreServices(
  previous: ServicesRestore,
  ownerUserId: string,
): Promise<void> {
  await restoreFlagState('services', previous.flag);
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

/** A category's questionnaire, as an administrator would write it on the Questionnaires console. */
export async function plantQuestionnaire(categoryId: string, questions: unknown): Promise<void> {
  const client = await connect();
  try {
    await client.query(
      `INSERT INTO service_questionnaires (category_id, version, active, questions)
       VALUES ($1, 1, true, $2::jsonb)`,
      [categoryId, JSON.stringify(questions)],
    );
  } finally {
    await client.end();
  }
}

/**
 * A supported city with a centroid, so the form's place picker has somewhere
 * to file the job, under a country of its own.
 *
 * **One shared, stable pair of rows, left in place on purpose.** The web app
 * caches the city list for hours (`serviceCities`), so a city planted per
 * browser project after the first project filled the cache would never reach
 * the second one's picker; and a row deleted and re-planted with the same id
 * is the same row anyway. The name and slug carry `p94c` so nothing else can
 * collide with them.
 */
export async function plantServiceCity(): Promise<{ id: string; name: string }> {
  const countryId = idFor('p94c', 'service-country');
  const id = idFor('p94c', 'service-city');
  const name = 'p94c Harbourtown';
  const client = await connect();
  try {
    await upsertLocation(client, {
      id: countryId,
      kind: 'country',
      name: 'p94c Harbourland',
      slug: 'p94c-service-country',
      code: null,
      parentId: null,
    });
    await client.query(
      `INSERT INTO locations (id, kind, parent_id, name, slug, centroid, currency, timezone,
                              supported)
       VALUES ($1, 'city', $2, $3, 'p94c-service-city',
               ST_SetSRID(ST_MakePoint(-0.09, 51.52), 4326), 'GBP', 'Europe/London', true)
       ON CONFLICT (id) DO NOTHING`,
      [id, countryId, name],
    );
  } finally {
    await client.end();
  }
  return { id, name };
}

/** An account's projects as the API stores them — the assertion is the row. */
export async function serviceProjectsOf(userId: string): Promise<
  readonly {
    id: string;
    status: string;
    title: string;
    photoMediaIds: readonly string[];
    hiredLeadId: string | null;
    answers: Record<string, unknown>;
    locationLabel: string;
  }[]
> {
  const client = await connect();
  try {
    const { rows } = await client.query<{
      id: string;
      status: string;
      title: string;
      photo_media_ids: string[];
      hired_lead_id: string | null;
      answers: Record<string, unknown>;
      location_label: string;
    }>(
      `SELECT id, status, title, photo_media_ids, hired_lead_id, answers, location_label
         FROM service_projects WHERE user_id = $1 ORDER BY created_at`,
      [userId],
    );
    return rows.map((row) => ({
      id: row.id,
      status: row.status,
      title: row.title,
      photoMediaIds: row.photo_media_ids,
      hiredLeadId: row.hired_lead_id,
      answers: row.answers,
      locationLabel: row.location_label,
    }));
  } finally {
    await client.end();
  }
}

/** An account's leads, by business — who was delivered the request, in what state. */
export async function serviceLeadsOfProject(
  projectId: string,
): Promise<readonly { id: string; businessId: string; status: string }[]> {
  const client = await connect();
  try {
    const { rows } = await client.query<{ id: string; business_id: string; status: string }>(
      `SELECT id, business_id, status FROM service_leads WHERE project_id = $1`,
      [projectId],
    );
    return rows.map((row) => ({ id: row.id, businessId: row.business_id, status: row.status }));
  } finally {
    await client.end();
  }
}

/** An account's appointments as stored. */
export async function serviceAppointmentsOf(
  userId: string,
): Promise<readonly { id: string; status: string; startsAt: Date; leadId: string | null }[]> {
  const client = await connect();
  try {
    const { rows } = await client.query<{
      id: string;
      status: string;
      starts_at: Date;
      lead_id: string | null;
    }>(
      `SELECT id, status, starts_at, lead_id FROM service_appointments WHERE user_id = $1
        ORDER BY created_at`,
      [userId],
    );
    return rows.map((row) => ({
      id: row.id,
      status: row.status,
      startsAt: row.starts_at,
      leadId: row.lead_id,
    }));
  } finally {
    await client.end();
  }
}

/** Every Request-a-Quote row a run made for this listing and these accounts. */
export async function cleanUpServices(options: {
  readonly businessId: string;
  readonly userIds: readonly string[];
  readonly categoryId: string;
}): Promise<void> {
  const client = await connect();
  try {
    await client.query(`DELETE FROM service_projects WHERE user_id = ANY($1::uuid[])`, [
      options.userIds,
    ]);
    await client.query(`DELETE FROM service_leads WHERE business_id = $1`, [options.businessId]);
    await client.query(`DELETE FROM service_appointments WHERE business_id = $1`, [
      options.businessId,
    ]);
    await client.query(`DELETE FROM service_settings WHERE business_id = $1`, [options.businessId]);
    await client.query(`DELETE FROM service_questionnaires WHERE category_id = $1`, [
      options.categoryId,
    ]);
  } finally {
    await client.end();
  }
}

/**
 * Mark an account's address verified, as redeeming the emailed link would —
 * `POST /auth/login` refuses an unverified account, and a business owner who
 * was promoted to the `business` audience must sign in again for the new
 * token to carry it (`uty` is a claim, P84e).
 */
export async function markEmailVerified(userId: string): Promise<void> {
  const client = await connect();
  try {
    await client.query(`UPDATE users SET email_verified_at = now() WHERE id = $1`, [userId]);
  } finally {
    await client.end();
  }
}

/* ------------------------------------------------------ restaurants (P94j) */

/*
 * A restaurant that takes bookings and runs a waitlist — the phone's P94e
 * `openRestaurant`, ported for the Phase-4 gate (TASK-094j), which is the first
 * web spec to walk Reserve and Join Waitlist. The owner's **API routes** do what
 * a console would (areas, shifts, settings), so the same validation and `can()`
 * run; SQL does only what no route can: the business audience (PRD §12 q543),
 * the `reservations` entitlement cell (`entitlements` ships empty), the
 * `restaurant` flag (ships off), the claim a staff console approves, and the two
 * taxonomy attributes the listing's buttons are keyed on (q542).
 */

export interface OpenRestaurant {
  readonly ownerId: string;
  readonly ownerToken: string;
  readonly businessId: string;
  readonly slug: string;
  readonly name: string;
  readonly previousFlag: string;
  readonly createdAttributeIds: readonly string[];
}

const GATE_API = `${process.env['NEXT_PUBLIC_API_URL'] ?? 'http://localhost:3001'}/api/v1`;

/** One API call as an account (or nobody), failing loudly on anything but a 2xx. */
export async function gateApiCall<T>(
  path: string,
  init: { method?: string; token?: string; body?: unknown } = {},
): Promise<T> {
  const response = await fetch(`${GATE_API}${path}`, {
    method: init.method ?? 'GET',
    headers: {
      'Content-Type': 'application/json',
      ...(init.token === undefined ? {} : { Authorization: `Bearer ${init.token}` }),
    },
    ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
    signal: AbortSignal.timeout(60_000),
  });
  if (!response.ok) {
    throw new Error(
      `${init.method ?? 'GET'} ${path} answered ${String(response.status)}: ${await response.text()}`,
    );
  }
  const text = await response.text();
  return (text.length === 0 ? undefined : JSON.parse(text)) as T;
}

const ALL_WEEK = Object.fromEntries(
  ['0', '1', '2', '3', '4', '5', '6'].map((day) => [day, [{ opens: '00:00', closes: '24:00' }]]),
);

export async function openRestaurant(prefix: string): Promise<OpenRestaurant> {
  const unique = `${Date.now().toString(36)}${randomBytes(2).toString('hex')}`;
  const email = `${prefix}-owner-${unique}@example.test`;
  const password = `Pw-${randomBytes(9).toString('hex')}`;
  const registered = await gateApiCall<{ user: { id: string } }>('/auth/register', {
    method: 'POST',
    body: { email, password, displayName: `${prefix} owner ${unique}` },
  });
  const ownerId = registered.user.id;
  const slug = `${prefix}-hall-${unique}`;
  const name = `${prefix} Old Hall ${unique}`;

  const client = await connect();
  let businessId = '';
  let previousFlag = 'disabled';
  const createdAttributeIds: string[] = [];
  try {
    const category = await client.query<{ id: string }>(
      `INSERT INTO categories (kind, parent_id, name, slug, status)
       VALUES ('business', NULL, $1, $1, 'active') RETURNING id`,
      [`${prefix}-restaurants-${unique}`],
    );
    const listing = await client.query<{ id: string }>(
      `INSERT INTO businesses (name, slug, status, address_json, geom, timezone, owner_user_id)
       VALUES ($1, $2, 'published',
               '{"line1":"1 High Street","locality":"London","country":"GB"}'::jsonb,
               ST_SetSRID(ST_MakePoint(-0.0785, 51.5265), 4326),
               'Europe/London', $3)
       RETURNING id`,
      [name, slug, ownerId],
    );
    businessId = listing.rows[0]?.id ?? '';
    await client.query(
      `INSERT INTO business_categories (business_id, category_id, is_primary) VALUES ($1, $2, true)`,
      [businessId, category.rows[0]?.id],
    );
    // What an approved claim writes: the owner role at this business.
    await client.query(
      `INSERT INTO user_roles (user_id, role_id, scope_id)
       SELECT $1, id, $2 FROM roles WHERE key = 'business.owner'`,
      [ownerId, businessId],
    );
    await client.query(`UPDATE users SET user_type = 'business' WHERE id = $1`, [ownerId]);
    await client.query(
      `INSERT INTO entitlements (plan_id, feature_key, value_json)
       SELECT id, 'reservations', 'true'::jsonb FROM plans WHERE audience = 'business' AND is_default
       ON CONFLICT (plan_id, feature_key) DO UPDATE SET value_json = EXCLUDED.value_json`,
    );
    const flag = await client.query<{ state: string }>(
      `SELECT state FROM feature_flags WHERE key = 'restaurant'`,
    );
    previousFlag = flag.rows[0]?.state ?? 'disabled';

    // The two attributes the listing's buttons are keyed on — created only if
    // absent, and removed afterwards only if this run created them.
    const group = await client.query<{ id: string }>(
      `SELECT id FROM attribute_groups ORDER BY position LIMIT 1`,
    );
    for (const key of ['reservations', 'waitlist']) {
      const found = await client.query<{ id: string }>(`SELECT id FROM attributes WHERE key = $1`, [
        key,
      ]);
      let attributeId = found.rows[0]?.id;
      if (attributeId === undefined) {
        const created = await client.query<{ id: string }>(
          `INSERT INTO attributes (group_id, key, label, type) VALUES ($1, $2, $3, 'boolean')
           RETURNING id`,
          [group.rows[0]?.id, key, key === 'reservations' ? 'Takes reservations' : 'Waitlist'],
        );
        attributeId = created.rows[0]?.id ?? '';
        createdAttributeIds.push(attributeId);
      }
      await client.query(
        `INSERT INTO business_attribute_values (business_id, attribute_id, value_json)
         VALUES ($1, $2, 'true'::jsonb)`,
        [businessId, attributeId],
      );
    }
  } finally {
    await client.end();
  }
  await setFlagState('restaurant', 'enabled');
  await redisDel([`rbac:v1:${ownerId}`]);
  await redisDelMatching('entitlement:v1*');

  // A new token, so the principal carries the promoted audience.
  const session = await gateApiCall<{ tokens: { accessToken: string } }>('/auth/login', {
    method: 'POST',
    body: { email, password },
  });
  const ownerToken = session.tokens.accessToken;
  const base = `/businesses/${businessId}/reservations`;
  // The area first: a restaurant with no seating area cannot be "accepting" (P81a).
  await gateApiCall(`${base}/areas`, {
    method: 'PUT',
    token: ownerToken,
    body: { areas: [{ name: 'Dining room', covers: 40 }] },
  });
  // 00:00–24:00 every day, so the hour the suite runs in is always inside it.
  await gateApiCall(`${base}/shifts`, {
    method: 'PUT',
    token: ownerToken,
    body: { shifts: [{ name: 'All day', windows: ALL_WEEK }] },
  });
  await gateApiCall(`${base}/settings`, {
    method: 'PUT',
    token: ownerToken,
    body: {
      accepting: true,
      waitlistOpen: true,
      minParty: 1,
      maxParty: 8,
      durations: [
        { maxParty: 2, minutes: 90 },
        { maxParty: 8, minutes: 120 },
      ],
      policy: {
        freeCancelMinutes: 60,
        lateCancelFeeMinorPerPerson: 0,
        noShowFeeMinorPerPerson: 0,
        cardRequired: 'never',
      },
    },
  });

  return { ownerId, ownerToken, businessId, slug, name, previousFlag, createdAttributeIds };
}

/** One guest's latest booking at a restaurant, as stored. */
export async function reservationRowOf(
  businessId: string,
  guestId: string,
): Promise<{ id: string; status: string; partySize: number } | null> {
  const client = await connect();
  try {
    const found = await client.query<{ id: string; status: string; party_size: number }>(
      `SELECT id, status, party_size FROM reservations
        WHERE business_id = $1 AND user_id = $2 ORDER BY created_at DESC LIMIT 1`,
      [businessId, guestId],
    );
    const row = found.rows[0];
    return row === undefined ? null : { id: row.id, status: row.status, partySize: row.party_size };
  } finally {
    await client.end();
  }
}

/** One guest's latest place in a restaurant's line, as stored. */
export async function waitlistRowOf(
  businessId: string,
  guestId: string,
): Promise<{ id: string; status: string } | null> {
  const client = await connect();
  try {
    const found = await client.query<{ id: string; status: string }>(
      `SELECT id, status FROM waitlist_parties
        WHERE business_id = $1 AND user_id = $2 ORDER BY joined_at DESC LIMIT 1`,
      [businessId, guestId],
    );
    return found.rows[0] ?? null;
  } finally {
    await client.end();
  }
}

/** Put back what `openRestaurant` changed outside its own rows. */
export async function closeRestaurant(restaurant: OpenRestaurant): Promise<void> {
  const client = await connect();
  try {
    // Bookings and places in line name the listing without a cascading key.
    await client.query(`DELETE FROM reservations WHERE business_id = $1`, [restaurant.businessId]);
    await client.query(`DELETE FROM waitlist_parties WHERE business_id = $1`, [
      restaurant.businessId,
    ]);
    const categories = await client.query<{ category_id: string }>(
      `SELECT category_id FROM business_categories WHERE business_id = $1`,
      [restaurant.businessId],
    );
    await client.query(`DELETE FROM businesses WHERE id = $1`, [restaurant.businessId]);
    await client.query(`DELETE FROM categories WHERE id = ANY($1::uuid[])`, [
      categories.rows.map((row) => row.category_id),
    ]);
    if (restaurant.createdAttributeIds.length > 0) {
      await client.query(`DELETE FROM attributes WHERE id = ANY($1::uuid[])`, [
        restaurant.createdAttributeIds,
      ]);
    }
  } finally {
    await client.end();
  }
  await setFlagState('restaurant', restaurant.previousFlag === 'enabled' ? 'enabled' : 'disabled');
}

/* ------------------------------------------------ the menu and Order (P98c) */

/** Every referral a restaurant's Order buttons recorded, oldest first — what a tap stored. */
export async function orderReferralsOf(
  businessId: string,
): Promise<{ linkId: string; provider: string; mode: string; surface: string }[]> {
  const client = await connect();
  try {
    const { rows } = await client.query<{
      link_id: string;
      provider: string;
      mode: string;
      surface: string;
    }>(
      `SELECT link_id, provider, mode, surface FROM restaurant_order_referrals
        WHERE business_id = $1 ORDER BY created_at`,
      [businessId],
    );
    return rows.map((row) => ({
      linkId: row.link_id,
      provider: row.provider,
      mode: row.mode,
      surface: row.surface,
    }));
  } finally {
    await client.end();
  }
}

/** The columns a referral row has — a tap records a surface, never a person (q887). */
export async function orderReferralColumns(): Promise<string[]> {
  const client = await connect();
  try {
    const { rows } = await client.query<{ column_name: string }>(
      `SELECT column_name FROM information_schema.columns
        WHERE table_name = 'restaurant_order_referrals' ORDER BY ordinal_position`,
    );
    return rows.map((row) => row.column_name);
  } finally {
    await client.end();
  }
}

/**
 * Remove a restaurant's menus, links and referrals. None carries a key to
 * `businesses` (another module's table, P97a), so `closeRestaurant`'s delete
 * of the listing leaves them behind.
 */
export async function cleanUpMenusAndOrdering(businessId: string): Promise<void> {
  const client = await connect();
  try {
    await client.query(`DELETE FROM restaurant_order_referrals WHERE business_id = $1`, [
      businessId,
    ]);
    await client.query(`DELETE FROM restaurant_ordering_links WHERE business_id = $1`, [
      businessId,
    ]);
    await client.query(`DELETE FROM restaurant_menu_items WHERE business_id = $1`, [businessId]);
    await client.query(`DELETE FROM restaurant_menu_sections WHERE business_id = $1`, [businessId]);
    await client.query(`DELETE FROM restaurant_menus WHERE business_id = $1`, [businessId]);
  } finally {
    await client.end();
  }
}

/* ------------------------------------------- P101n · an organization's Spotlight */

/**
 * An organization's **running Spotlight** of one of its location's products
 * (P101c/P101d; TASK-101n, q987, q996): the organization founded by `ownerId`
 * with `businessId` as its one active location, an accepted, paid-up contract
 * selling a flat-monthly Spotlight, the campaign live and approved on the home
 * masonry, and a call-tracking number at the location. What the business
 * console's flow and review leave behind, by SQL, because this spec is about
 * what a **visitor** is shown. The founder becomes a `business` account, whose
 * default plan the spec grants `enterprise.ads` (q543's gap: registration makes
 * everybody a consumer). The number names a provider **no adapter implements**,
 * so nothing ever reaches a real telephony account.
 */
export async function plantOrganizationSpotlight(options: {
  readonly prefix: string;
  readonly ownerId: string;
  readonly businessId: string;
  readonly productId: string;
  readonly headline: string;
}): Promise<{
  readonly organizationId: string;
  readonly campaignId: string;
  readonly trackingPhone: string;
}> {
  const client = await connect();
  try {
    await client.query(`UPDATE users SET user_type = 'business' WHERE id = $1`, [options.ownerId]);
    const organization = await client.query<{ id: string }>(
      `INSERT INTO business_organizations (name, owner_user_id, created_by)
       VALUES ($1, $2, $2) RETURNING id`,
      [`${options.prefix} Brand`, options.ownerId],
    );
    const organizationId = organization.rows[0]?.id ?? '';
    await client.query(
      `INSERT INTO organization_locations (organization_id, business_id) VALUES ($1, $2)`,
      [organizationId, options.businessId],
    );
    const contract = await client.query<{ id: string }>(
      `INSERT INTO ad_contracts
         (organization_id, status, currency, timezone, invoice_period, net_days, starts_on,
          billing_user_id, accepted_by, accepted_at)
       VALUES ($1, 'active', 'GBP', 'Europe/London', 'monthly', 30,
               date_trunc('month', now() AT TIME ZONE 'Europe/London')::date, $2, $2, now())
       RETURNING id`,
      [organizationId, options.ownerId],
    );
    const line = await client.query<{ id: string }>(
      `INSERT INTO ad_contract_lines (contract_id, product, pricing, price_minor, daily_cap_minor)
       VALUES ($1, 'spotlight', 'flat_monthly', 25000, NULL) RETURNING id`,
      [contract.rows[0]?.id ?? ''],
    );
    const campaign = await client.query<{ id: string }>(
      `INSERT INTO ad_campaigns
         (organization_id, kind, status, review_status, name, objective, subject_type, subject_id,
          placements, targeting, currency, timezone, headline, body, cta, contract_line_id,
          enterprise_product)
       VALUES ($1, 'enterprise', 'active', 'approved', $2, 'awareness', 'product', $3,
               ARRAY['home_masonry'], '{}'::jsonb, 'GBP', 'Europe/London', $2,
               'Only at this location.', 'view', $4, 'spotlight')
       RETURNING id`,
      [organizationId, options.headline, options.productId, line.rows[0]?.id ?? ''],
    );
    const campaignId = campaign.rows[0]?.id ?? '';
    const trackingPhone = `+4470${String(Date.now()).slice(-8)}`;
    await client.query(
      `INSERT INTO ad_tracking_numbers
         (organization_id, campaign_id, business_id, number, provider, provider_ref)
       VALUES ($1, $2, $3, $4, 'planted', 'planted-e2e')`,
      [organizationId, campaignId, options.businessId, trackingPhone],
    );
    return { organizationId, campaignId, trackingPhone };
  } finally {
    await client.end();
  }
}

/**
 * Remove what `plantOrganizationSpotlight` planted, by the organization's name
 * prefix — the business console's `cleanUpOrganizations` order: a campaign is
 * cancelled and its contract ended rather than deleted (their children are
 * append-only); the numbers, the location row and the organization go.
 */
export async function cleanUpOrganizationSpotlights(prefix: string): Promise<void> {
  const client = await connect();
  try {
    const found = await client.query<{ id: string }>(
      `SELECT id FROM business_organizations WHERE name LIKE $1`,
      [`${prefix}%`],
    );
    const ids = found.rows.map((row) => row.id);
    if (ids.length === 0) return;
    for (const statement of [
      'DELETE FROM ad_tracking_numbers WHERE organization_id = ANY($1::uuid[])',
      // TASK-101p · credited conversions name the campaign, and nothing names them.
      'DELETE FROM ad_offline_conversions WHERE organization_id = ANY($1::uuid[])',
      // TASK-101o · variants have no children.
      'DELETE FROM ad_creative_variants WHERE organization_id = ANY($1::uuid[])',
      `UPDATE ad_campaigns SET status = 'cancelled'
        WHERE organization_id = ANY($1::uuid[]) AND status NOT IN ('completed', 'cancelled')`,
      `UPDATE ad_contracts SET status = 'ended', ended_at = now(), end_note = 'e2e clean-up'
        WHERE organization_id = ANY($1::uuid[]) AND status <> 'ended'`,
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

/**
 * An approved **co-branded** variant on the planted Spotlight naming
 * `partnerBusinessId` (TASK-101o, q998), and that partner listing made
 * `ownerId`'s with its cover photo as its logo — so the partner's page carries
 * a logo whenever the owner's plan carries `branding`. The partner's consent
 * and review are TASK-101l/101j's specs; this one is about what is drawn.
 */
export async function plantCoBrandedVariant(options: {
  readonly organizationId: string;
  readonly campaignId: string;
  readonly partnerBusinessId: string;
  readonly ownerId: string;
  readonly headline: string;
}): Promise<{ readonly logoMediaId: string }> {
  const client = await connect();
  try {
    const logo = await client.query<{ id: string }>(
      `UPDATE businesses
          SET owner_user_id = $2,
              logo_media_id = (SELECT id FROM media
                                WHERE owner_type = 'business' AND owner_id = $1 AND position = 0)
        WHERE id = $1
        RETURNING logo_media_id AS id`,
      [options.partnerBusinessId, options.ownerId],
    );
    await client.query(
      `INSERT INTO ad_creative_variants
         (campaign_id, organization_id, kind, status, headline, cta, partner_business_id,
          partner_decided_by, partner_decided_at, reviewed_at)
       VALUES ($1, $2, 'co_branded', 'approved', $3, 'view', $4, $5, now(), now())`,
      [
        options.campaignId,
        options.organizationId,
        options.headline,
        options.partnerBusinessId,
        options.ownerId,
      ],
    );
    return { logoMediaId: logo.rows[0]?.id ?? '' };
  } finally {
    await client.end();
  }
}

/** What the business default plan holds for one key now (`null`: no cell), to restore it. */
export async function businessPlanCellOf(featureKey: string): Promise<unknown> {
  const client = await connect();
  try {
    const found = await client.query<{ value_json: unknown }>(
      `SELECT e.value_json FROM entitlements e JOIN plans p ON p.id = e.plan_id
        WHERE p.audience = 'business' AND p.is_default AND e.feature_key = $1`,
      [featureKey],
    );
    return found.rows[0]?.value_json ?? null;
  } finally {
    await client.end();
  }
}

/** The business default plan's cell for one key — `null` takes it away again. */
export async function setBusinessPlanCell(
  featureKey: string,
  value: unknown,
  userIds: readonly string[],
): Promise<void> {
  const client = await connect();
  try {
    if (value === null) {
      await client.query(
        `DELETE FROM entitlements e USING plans p
          WHERE p.id = e.plan_id AND p.audience = 'business' AND p.is_default
            AND e.feature_key = $1`,
        [featureKey],
      );
    } else {
      await client.query(
        `INSERT INTO entitlements (plan_id, feature_key, value_json)
         SELECT id, $1, $2::jsonb FROM plans WHERE audience = 'business' AND is_default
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
 * Whether a click left the memo the Conversion API credits (`ads:cv:<id>`,
 * ADR-144 §1) — what makes the unit id the listing hands on reportable.
 */
/**
 * A business role at one listing for an account — what an owner's invitation
 * writes (TASK-101p: a till account holding `permission.gift.redeem`).
 */
export async function grantListingRole(
  userId: string,
  businessId: string,
  role: string,
): Promise<void> {
  const client = await connect();
  try {
    await client.query(
      `INSERT INTO user_roles (user_id, role_id, scope_id)
       SELECT $1, id, $2 FROM roles WHERE key = $3
       ON CONFLICT DO NOTHING`,
      [userId, businessId, role],
    );
  } finally {
    await client.end();
  }
  // Registering lands on a page that reads the account, so "no roles" is cached.
  await redisDel([`rbac:v1:${userId}`]);
}

/** The sources a unit's offline conversions were credited from, as stored (TASK-101p). */
export async function offlineConversionSources(impressionId: string): Promise<string[]> {
  const client = await connect();
  try {
    const found = await client.query<{ source: string }>(
      'SELECT source FROM ad_offline_conversions WHERE impression_id = $1',
      [impressionId],
    );
    return found.rows.map((row) => row.source);
  } finally {
    await client.end();
  }
}

export async function conversionMemoExists(impressionId: string): Promise<boolean> {
  const redis = new Redis(redisUrl(), { maxRetriesPerRequest: 1, lazyConnect: true });
  try {
    await redis.connect();
    return (await redis.exists(`ads:cv:${impressionId}`)) === 1;
  } finally {
    redis.disconnect();
  }
}

/*
 * ---------------------------------------------------------------------------
 * P102c · the RPS economy (`RPS-8`)
 * ---------------------------------------------------------------------------
 */

/**
 * A birthdate on the profile, and the age service's Redis entry dropped —
 * `ProfileAgeService` caches each account's birthdate (and its absence), so a
 * row written here would otherwise be read as "unknown" for the cache's life.
 */
export async function setBirthdate(userId: string, isoDate: string): Promise<void> {
  const client = await connect();
  try {
    const { rows } = await client.query<{ id: string }>(
      `SELECT id FROM profile_fields WHERE key = 'birthdate'`,
    );
    const fieldId = rows[0]?.id;
    if (fieldId === undefined) throw new Error('No profile field birthdate; run db:seed.');
    await client.query(
      `INSERT INTO profiles (user_id, display_name)
       SELECT id, display_name FROM users WHERE id = $1
       ON CONFLICT (user_id) DO NOTHING`,
      [userId],
    );
    await client.query(
      `INSERT INTO profile_field_values (user_id, field_id, value_json, visibility)
       VALUES ($1, $2, $3::jsonb, 'hidden')
       ON CONFLICT (user_id, field_id) DO UPDATE SET value_json = EXCLUDED.value_json`,
      [userId, fieldId, JSON.stringify(isoDate)],
    );
  } finally {
    await client.end();
  }
  await redisDel([`profile:birthdate:${userId}`]);
}

/**
 * One active catalogue item, as an administrator's write through
 * `/admin/virtual-goods/items` would have stored it (that console is
 * TASK-102d). The seed sells nothing (PRD §12 q1015).
 */
export async function plantVirtualGood(options: {
  readonly sku: string;
  readonly kind: 'arena_theme' | 'skin' | 'animation' | 'emote' | 'badge';
  readonly name: string;
  readonly priceCoins: number;
  readonly assets: Record<string, string>;
}): Promise<string> {
  const client = await connect();
  try {
    const { rows } = await client.query<{ id: string }>(
      `INSERT INTO virtual_goods (sku, kind, name, price_coins, active, assets)
       VALUES ($1, $2, $3, $4, true, $5::jsonb)
       ON CONFLICT (sku) DO UPDATE SET active = true, price_coins = EXCLUDED.price_coins
       RETURNING id`,
      [options.sku, options.kind, options.name, options.priceCoins, JSON.stringify(options.assets)],
    );
    return rows[0]?.id ?? '';
  } finally {
    await client.end();
  }
}

/**
 * Coins for an account: an `adjustment` row on the append-only ledger and the
 * balance snapshot moved with it, keeping `coinLedgerViolations`' chain.
 */
export async function grantCoins(userId: string, coins: number): Promise<void> {
  const client = await connect();
  try {
    await client.query('BEGIN');
    const { rows } = await client.query<{ balance: number }>(
      `SELECT balance FROM coin_balances WHERE user_id = $1 FOR UPDATE`,
      [userId],
    );
    const after = (rows[0]?.balance ?? 0) + coins;
    await client.query(
      `INSERT INTO coin_ledger (user_id, reason, delta, balance_after, reference)
       VALUES ($1, 'adjustment', $2, $3, 'e2e')`,
      [userId, coins, after],
    );
    await client.query(
      `INSERT INTO coin_balances (user_id, balance) VALUES ($1, $2)
       ON CONFLICT (user_id) DO UPDATE SET balance = EXCLUDED.balance, updated_at = now()`,
      [userId, after],
    );
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    await client.end();
  }
}

/** What the server stored for an account: balance, inventory (sku → source) and equips (slot → sku). */
export async function economyOf(userId: string): Promise<{
  balance: number;
  inventory: Record<string, string>;
  equips: Record<string, string>;
  ledger: { reason: string; delta: number }[];
}> {
  const client = await connect();
  try {
    const balance = await client.query<{ balance: number }>(
      `SELECT balance FROM coin_balances WHERE user_id = $1`,
      [userId],
    );
    const inventory = await client.query<{ sku: string; source: string }>(
      `SELECT g.sku, i.source FROM user_inventory i JOIN virtual_goods g ON g.id = i.item_id
        WHERE i.user_id = $1`,
      [userId],
    );
    const equips = await client.query<{ slot: string; sku: string }>(
      `SELECT e.slot, g.sku FROM user_cosmetic_equips e JOIN virtual_goods g ON g.id = e.item_id
        WHERE e.user_id = $1`,
      [userId],
    );
    const ledger = await client.query<{ reason: string; delta: number }>(
      `SELECT reason, delta FROM coin_ledger WHERE user_id = $1 ORDER BY id`,
      [userId],
    );
    return {
      balance: balance.rows[0]?.balance ?? 0,
      inventory: Object.fromEntries(inventory.rows.map((row) => [row.sku, row.source])),
      equips: Object.fromEntries(equips.rows.map((row) => [row.slot, row.sku])),
      ledger: ledger.rows,
    };
  } finally {
    await client.end();
  }
}

/** One active coin pack priced everywhere, as `/admin/coin-packs` would have stored it. */
export async function plantCoinPack(options: {
  readonly code: string;
  readonly coins: number;
  readonly amountMinor: number;
}): Promise<void> {
  const client = await connect();
  try {
    const { rows } = await client.query<{ id: string }>(
      `INSERT INTO coin_packs (code, coins, active) VALUES ($1, $2, true)
       ON CONFLICT (code) DO UPDATE SET active = true
       RETURNING id`,
      [options.code, options.coins],
    );
    const packId = rows[0]?.id ?? '';
    await client.query(`DELETE FROM coin_pack_prices WHERE pack_id = $1`, [packId]);
    await client.query(
      `INSERT INTO coin_pack_prices (pack_id, country, currency, amount)
       VALUES ($1, NULL, 'GBP', $2)`,
      [packId, options.amountMinor],
    );
  } finally {
    await client.end();
  }
}

/** An accepted friendship, stored in the table's own order. */
export async function befriend(a: string, b: string): Promise<void> {
  const [low, high] = a < b ? [a, b] : [b, a];
  const client = await connect();
  try {
    await client.query(
      `INSERT INTO friendships (user_low_id, user_high_id, state, requested_by, responded_at)
       VALUES ($1, $2, 'accepted', $1, now())
       ON CONFLICT (user_low_id, user_high_id) DO UPDATE SET state = 'accepted'`,
      [low, high],
    );
  } finally {
    await client.end();
  }
}

/**
 * Take the planted economy away: the accounts' inventories, equips, balances
 * and friendships, the items and packs by prefix. The coin ledger is
 * append-only, so the accounts' rows are **detached** (`user_id` NULL) — the
 * one write its trigger allows, the erasure path's.
 */
export async function cleanUpEconomy(
  userIds: readonly string[],
  skuPrefix: string,
  packPrefix: string,
): Promise<void> {
  const client = await connect();
  try {
    await client.query(`DELETE FROM user_cosmetic_equips WHERE user_id = ANY($1::uuid[])`, [
      userIds,
    ]);
    await client.query(
      `DELETE FROM user_cosmetic_equips
        WHERE item_id IN (SELECT id FROM virtual_goods WHERE sku LIKE $1)`,
      [`${skuPrefix}%`],
    );
    await client.query(
      `DELETE FROM user_inventory
        WHERE user_id = ANY($1::uuid[])
           OR item_id IN (SELECT id FROM virtual_goods WHERE sku LIKE $2)`,
      [userIds, `${skuPrefix}%`],
    );
    await client.query(`DELETE FROM coin_balances WHERE user_id = ANY($1::uuid[])`, [userIds]);
    await client.query(`UPDATE coin_ledger SET user_id = NULL WHERE user_id = ANY($1::uuid[])`, [
      userIds,
    ]);
    await client.query(
      `DELETE FROM friendships WHERE user_low_id = ANY($1::uuid[]) OR user_high_id = ANY($1::uuid[])`,
      [userIds],
    );
    await client.query(`DELETE FROM virtual_goods WHERE sku LIKE $1`, [`${skuPrefix}%`]);
    await client
      .query(`DELETE FROM coin_packs WHERE code LIKE $1`, [`${packPrefix}%`])
      .catch(() => undefined);
  } finally {
    await client.end();
  }
}

/* --------------------------------------------------------- dues and giving */

/**
 * A group that takes membership dues (TASK-103c · `RSVP-5`): approved and
 * public, its primary organizer named — the payee every charge is for — and
 * each member an **active** membership, because dues are for members
 * (`dues_not_member`). The plan is written as `PUT …/dues/manage/plan` writes
 * one; setting it is TASK-103d's console, and these specs are about the
 * member's side.
 */
export async function plantDuesGroup(options: {
  readonly name: string;
  readonly slug: string;
  readonly organizerId: string;
  readonly memberIds: readonly string[];
  readonly amountMinor: number;
  readonly currency: string;
  readonly trialDays: number;
}): Promise<{ id: string }> {
  const client = await connect();
  try {
    const { rows } = await client.query<{ id: string }>(
      `INSERT INTO groups (name, slug, description, currency, status, visibility, hidden_sections,
                           privacy_locked, membership_policy, member_count, primary_organizer_id)
       VALUES ($1, $2, 'A group for the TASK-103c dues spec.', $3, 'approved', 'public', '{}',
               false, 'open', $4, $5)
       RETURNING id`,
      [
        options.name,
        options.slug,
        options.currency,
        options.memberIds.length + 1,
        options.organizerId,
      ],
    );
    const id = rows[0]?.id;
    if (id === undefined) throw new Error(`Could not plant group ${options.slug}`);
    for (const userId of [options.organizerId, ...options.memberIds]) {
      await client.query(
        `INSERT INTO group_members (group_id, user_id, status) VALUES ($1, $2, 'active')`,
        [id, userId],
      );
    }
    await client.query(
      `INSERT INTO group_dues_plans (group_id, status, amount_minor, currency, interval, trial_days,
                                     updated_by)
       VALUES ($1, 'active', $2, $3, 'month', $4, $5)`,
      [id, options.amountMinor, options.currency, options.trialDays, options.organizerId],
    );
    return { id };
  } finally {
    await client.end();
  }
}

/**
 * A Connect account that can be paid, as Stripe's `account.updated` webhook
 * leaves one: dues and gifts both refuse `payouts_unavailable` without it
 * (P76's rule). The Stripe id is made up and never sent anywhere — nothing in
 * these specs transfers money.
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

/**
 * A saved default card, as `POST /me/billing/payment-methods/sync` writes one
 * after Elements confirmed a SetupIntent: brand, last four and expiry only — no
 * number ever reaches JEIGER. The provider id is made up; a trial charges
 * nothing, so it is never sent to Stripe.
 */
export async function plantSavedCard(userId: string, tag: string): Promise<void> {
  const client = await connect();
  try {
    await client.query(
      `INSERT INTO payment_methods (user_id, stripe_payment_method_id, kind, brand, last4,
                                    exp_month, exp_year, is_default)
       VALUES ($1, $2, 'card', 'visa', '4242', 12, 2040, true)`,
      [userId, `pm_e2e_${tag}_${randomBytes(6).toString('hex')}`],
    );
  } finally {
    await client.end();
  }
}

/** What the server stored about one member's dues to one group, or `null`. */
export async function memberDuesOf(
  groupId: string,
  userId: string,
): Promise<{ status: string; cancelAtPeriodEnd: boolean } | null> {
  const client = await connect();
  try {
    const { rows } = await client.query<{ status: string; cancel_at_period_end: boolean }>(
      `SELECT status, cancel_at_period_end FROM member_dues WHERE group_id = $1 AND user_id = $2`,
      [groupId, userId],
    );
    const row = rows[0];
    return row === undefined
      ? null
      : { status: row.status, cancelAtPeriodEnd: row.cancel_at_period_end };
  } finally {
    await client.end();
  }
}

/**
 * Remove what a giving spec planted by its tag: the made-up saved cards and
 * Connect accounts. Dues, campaigns, donations and pledges are left behind —
 * each keeps an append-only transition log the database refuses to delete
 * from, which is the point of it — and every planted name carries the spec's
 * prefix, so a later run never reads them.
 */
export async function cleanUpGivingFixtures(tag: string): Promise<void> {
  const client = await connect();
  try {
    await client.query(`DELETE FROM payment_methods WHERE stripe_payment_method_id LIKE $1`, [
      `pm_e2e_${tag}_%`,
    ]);
    await client.query(
      `UPDATE payout_accounts SET disabled_at = now(), payouts_enabled = false, status = 'disabled'
        WHERE stripe_account_id LIKE $1 AND disabled_at IS NULL`,
      [`acct_e2e_${tag}_%`],
    );
  } finally {
    await client.end();
  }
}

/**
 * A published `fundraising` event and its campaign, as `PUT …/fundraising/
 * manage/campaign` writes one (setting it is TASK-103d's console): active,
 * taking gifts until `deadlineDays` from now.
 */
export async function plantFundraisingEvent(options: {
  readonly title: string;
  readonly organizerId: string;
  readonly goalMinor: number;
  readonly currency: string;
  readonly deadlineDays: number;
  /** `false`: the event alone, its campaign for the organizer to start (TASK-103d). */
  readonly campaign?: boolean;
  /** The event's IANA zone; `Europe/London` unless a spec needs one that is never UTC. */
  readonly timezone?: string;
}): Promise<{ eventId: string; campaignId: string }> {
  const client = await connect();
  try {
    const { rows: event } = await client.query<{ id: string }>(
      `INSERT INTO events (type, status, organizer_user_id, title, description, starts_at,
                           duration_min, timezone, format, is_paid, currency, published_at)
       VALUES ('fundraising', 'published', $1, $2, 'Raising money for the hall roof.',
               now() + interval '20 days', 120, $4, 'in_person', false, $3, now())
       RETURNING id`,
      [options.organizerId, options.title, options.currency, options.timezone ?? 'Europe/London'],
    );
    const eventId = event[0]!.id;
    if (options.campaign === false) return { eventId, campaignId: '' };
    const { rows: campaign } = await client.query<{ id: string }>(
      `INSERT INTO event_fundraising_campaigns (event_id, status, goal_minor, currency, deadline,
                                                updated_by)
       VALUES ($1, 'active', $2, $3, now() + make_interval(days => $4), $5)
       RETURNING id`,
      [eventId, options.goalMinor, options.currency, options.deadlineDays, options.organizerId],
    );
    return { eventId, campaignId: campaign[0]!.id };
  } finally {
    await client.end();
  }
}

/**
 * A gift whose money has arrived, as a settled checkout leaves one: a
 * succeeded `donation` charge on the `donation_fee` stream with the organizer
 * as payee, and the donation `paid` against it (the CHECK wants both).
 */
export async function plantDonation(options: {
  readonly campaignId: string;
  readonly eventId: string;
  readonly donorUserId: string;
  readonly payeeUserId: string;
  readonly amountMinor: number;
  readonly feeMinor: number;
  readonly currency: string;
  readonly anonymous: boolean;
}): Promise<string> {
  const total = options.amountMinor + options.feeMinor;
  const client = await connect();
  try {
    const { rows: charge } = await client.query<{ id: string }>(
      `INSERT INTO transactions (type, payer_id, payee_id, amount, fee_amount, currency, stream,
                                 surface, provider, provider_ref, status)
       VALUES ('donation', $1, $2, $3, $4, $5, 'donation_fee', 'checkout', 'stripe', $6,
               'succeeded')
       RETURNING id`,
      [
        options.donorUserId,
        options.payeeUserId,
        total,
        options.feeMinor,
        options.currency,
        `pi_e2e_${randomBytes(8).toString('hex')}`,
      ],
    );
    const { rows } = await client.query<{ id: string }>(
      `INSERT INTO event_donations (campaign_id, event_id, donor_user_id, payee_user_id, status,
                                    anonymous, currency, amount_minor, fee_minor, total_minor,
                                    transaction_id, paid_at)
       VALUES ($1, $2, $3, $4, 'paid', $5, $6, $7, $8, $9, $10, now())
       RETURNING id`,
      [
        options.campaignId,
        options.eventId,
        options.donorUserId,
        options.payeeUserId,
        options.anonymous,
        options.currency,
        options.amountMinor,
        options.feeMinor,
        total,
        charge[0]!.id,
      ],
    );
    return rows[0]!.id;
  } finally {
    await client.end();
  }
}

/** One person's pledges to an event, newest first — what the server stored. */
export async function pledgesOf(
  eventId: string,
  userId: string,
): Promise<{ status: string; amountMinor: number; anonymous: boolean }[]> {
  const client = await connect();
  try {
    const { rows } = await client.query<{
      status: string;
      amount_minor: string;
      anonymous: boolean;
    }>(
      `SELECT status, amount_minor, anonymous FROM event_pledges
        WHERE event_id = $1 AND pledger_user_id = $2 ORDER BY created_at DESC`,
      [eventId, userId],
    );
    return rows.map((row) => ({
      status: row.status,
      amountMinor: Number(row.amount_minor),
      anonymous: row.anonymous,
    }));
  } finally {
    await client.end();
  }
}

/* --------------------------------------------- TASK-103d · the organizer */

/** What the server stored about an event's campaign, or `null` before one is started. */
export async function campaignRowOf(eventId: string): Promise<{
  status: string;
  goalMinor: number;
  currency: string;
  deadline: string;
} | null> {
  const client = await connect();
  try {
    const { rows } = await client.query<{
      status: string;
      goal_minor: string;
      currency: string;
      deadline: Date;
    }>(
      `SELECT status, goal_minor, currency, deadline FROM event_fundraising_campaigns
        WHERE event_id = $1`,
      [eventId],
    );
    const row = rows[0];
    return row === undefined
      ? null
      : {
          status: row.status,
          goalMinor: Number(row.goal_minor),
          currency: row.currency,
          deadline: row.deadline.toISOString(),
        };
  } finally {
    await client.end();
  }
}

/** One donation's stored status. */
export async function donationStatusOf(donationId: string): Promise<string | undefined> {
  const client = await connect();
  try {
    const { rows } = await client.query<{ status: string }>(
      `SELECT status FROM event_donations WHERE id = $1`,
      [donationId],
    );
    return rows[0]?.status;
  } finally {
    await client.end();
  }
}

/** A consumer default-plan cell as it stands, so a spec can put back exactly what it found. */
export async function consumerPlanCell(featureKey: string): Promise<unknown> {
  const client = await connect();
  try {
    const { rows } = await client.query<{ value_json: unknown }>(
      `SELECT e.value_json FROM entitlements e JOIN plans p ON p.id = e.plan_id
        WHERE p.audience = 'consumer' AND p.is_default AND e.feature_key = $1`,
      [featureKey],
    );
    return rows[0]?.value_json ?? null;
  } finally {
    await client.end();
  }
}

/** How many live payout accounts somebody has — what a refused onboarding must not have made. */
export async function payoutAccountCount(userId: string): Promise<number> {
  const client = await connect();
  try {
    const { rows } = await client.query<{ count: string }>(
      `SELECT count(*) AS count FROM payout_accounts
        WHERE owner_type = 'user' AND owner_id = $1 AND disabled_at IS NULL`,
      [userId],
    );
    return Number(rows[0]?.count ?? 0);
  } finally {
    await client.end();
  }
}

/* ------------------------------------------------------------- calls (TASK-104b) */

/** The domain the call specs point `calls.jitsi` at; the spec serves its script itself. */
export const CALLS_E2E_JITSI_DOMAIN = 'meet.jeiger.invalid';

/**
 * Calls on, for `CALLS_E2E_COUNTRY` only (the geo half of `SOC-3`), over the
 * spec's stand-in Jitsi deployment. The API process must hold a
 * `JITSI_APP_SECRET` of its own — a made-up one, started for the run — or the
 * availability read answers `rtc_unavailable` and the spec skips.
 */
export async function enableCalls(country: string): Promise<void> {
  await writeConfig('calls.rtc_provider', 'jitsi');
  await writeConfig('calls.jitsi', {
    domain: CALLS_E2E_JITSI_DOMAIN,
    appId: 'jeiger-e2e',
    audience: 'jitsi',
  });
  await setFlag('calls', 'enabled', { countries: [country] });
}

/** Calls back to the shipped state: no provider, no Jitsi, the flag off and untargeted. */
export async function restoreCalls(): Promise<void> {
  await writeConfig('calls.rtc_provider', 'none');
  await writeConfig('calls.jitsi', { domain: null, appId: null, audience: 'jitsi' });
  await setFlag('calls', 'disabled', {});
}

/** Every call in a conversation, oldest first, as the table holds it. */
export async function callRowsIn(conversationId: string): Promise<
  {
    id: string;
    status: string;
    end_reason: string | null;
    media: string;
    caller_country: string | null;
    duration_seconds: number | null;
  }[]
> {
  const client = await connect();
  try {
    const found = await client.query<{
      id: string;
      status: string;
      end_reason: string | null;
      media: string;
      caller_country: string | null;
      duration_seconds: number | null;
    }>(
      `SELECT id, status, end_reason, media, caller_country, duration_seconds
         FROM calls WHERE conversation_id = $1 ORDER BY created_at`,
      [conversationId],
    );
    return found.rows;
  } finally {
    await client.end();
  }
}

/** The quality summaries posted for a call, one per party at most. */
export async function callQualityRows(
  callId: string,
): Promise<{ user_id: string; setup_ms: number | null; relayed: boolean | null }[]> {
  const client = await connect();
  try {
    const found = await client.query<{
      user_id: string;
      setup_ms: number | null;
      relayed: boolean | null;
    }>(`SELECT user_id, setup_ms, relayed FROM call_quality_reports WHERE call_id = $1`, [callId]);
    return found.rows;
  } finally {
    await client.end();
  }
}

/** Trust & Safety cases opened about a call. */
export async function callCaseCount(callId: string): Promise<number> {
  const client = await connect();
  try {
    const found = await client.query<{ n: string }>(
      `SELECT count(*) AS n FROM cases WHERE entity_type = 'call' AND entity_id = $1`,
      [callId],
    );
    return Number(found.rows[0]?.n ?? 0);
  } finally {
    await client.end();
  }
}

/**
 * Remove the calls these accounts took part in (quality rows cascade) and the
 * cases and reports about them. Run before the accounts go: neither party
 * column has a foreign key.
 */
export async function cleanUpCalls(userIds: readonly string[]): Promise<void> {
  if (userIds.length === 0) return;
  const client = await connect();
  try {
    const ids = await client.query<{ id: string }>(
      `SELECT id FROM calls WHERE caller_id = ANY($1::uuid[]) OR callee_id = ANY($1::uuid[])`,
      [userIds],
    );
    const callIds = ids.rows.map((row) => row.id);
    if (callIds.length === 0) return;
    await client.query(`DELETE FROM reports WHERE entity_type = 'call' AND entity_id = ANY($1)`, [
      callIds,
    ]);
    await client.query(`DELETE FROM cases WHERE entity_type = 'call' AND entity_id = ANY($1)`, [
      callIds,
    ]);
    await client.query(`DELETE FROM calls WHERE id = ANY($1)`, [callIds]);
  } finally {
    await client.end();
  }
}

/* ------------------------------------------- experiments and the Bee pilot (P105c) */

/** A flag's state and targeting, so a spec that rewrites both puts back exactly what it found. */
export interface FlagRow {
  readonly state: string;
  readonly targeting: Readonly<Record<string, readonly string[]>>;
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

export async function restoreFlagRow(key: string, row: FlagRow): Promise<void> {
  await setFlag(key, row.state as 'enabled' | 'disabled' | 'beta', row.targeting);
}

/**
 * TASK-193 (PRD §12 q1302): a business's Connect account with payouts enabled,
 * as Stripe's onboarding would leave it — written directly, since a test has no
 * Express account to finish. `stripe_account_id` is per business, so a re-run
 * replaces rather than collides.
 */
export async function seedPayableBusiness(businessId: string): Promise<void> {
  const client = await connect();
  try {
    await client.query(
      `DELETE FROM payout_accounts WHERE owner_type = 'business' AND owner_id = $1`,
      [businessId],
    );
    await client.query(
      `INSERT INTO payout_accounts
         (owner_type, owner_id, stripe_account_id, country, default_currency, status,
          charges_enabled, payouts_enabled, details_submitted)
       VALUES ('business', $1, $2, 'GB', 'GBP', 'enabled', true, true, true)`,
      [businessId, `acct_e2e_${businessId.replaceAll('-', '').slice(0, 16)}`],
    );
  } finally {
    await client.end();
  }
}

/** Take the accounts `seedPayableBusiness` wrote away again. */
export async function cleanUpPayableBusinesses(businessIds: readonly string[]): Promise<void> {
  if (businessIds.length === 0) return;
  const client = await connect();
  try {
    await client.query(
      `DELETE FROM payout_accounts WHERE owner_type = 'business' AND owner_id = ANY($1::uuid[])`,
      [[...businessIds]],
    );
  } finally {
    await client.end();
  }
}

/** Turn a flag on, untargeted — `enableFlag`, but leaving no targeting another spec wrote. */
export async function enableFlagUntargeted(key: string): Promise<void> {
  await setFlag(key, 'enabled', {});
}

/**
 * The Bee pilot as the cohort manager leaves it (P105b's `BeeAdminService`):
 * `bee_pilot` in `beta` with an invite list and the countries it runs in.
 * Written here rather than through `/admin/dating/bee/cohort`, which needs an
 * internal role this suite does not grant itself; the cache `DEL` is the
 * admin route's own invalidation.
 */
export async function inviteToBeePilot(
  userIds: readonly string[],
  countries: readonly string[],
): Promise<void> {
  await setFlag('bee_pilot', 'beta', { cohort: [...userIds], countries: [...countries] });
}

/** `ExperimentsService`'s cached list of running experiments (`RUNNING_EXPERIMENTS_CACHE_KEY`). */
const RUNNING_EXPERIMENTS_KEY = 'experiments:v1:running';

/**
 * A running experiment on one surface, as `/admin/experiments` leaves one after
 * create + start: every person the flag admits (traffic 100), split by the
 * weights. The `experiments_one_live` index refuses a second live experiment on
 * the surface — a local database with one already running fails here, loudly.
 */
export async function startExperiment(options: {
  readonly key: string;
  readonly surface: string;
  readonly flagKey: string;
  readonly variants: readonly { readonly key: string; readonly weightBps: number }[];
  readonly goal: string;
}): Promise<void> {
  const client = await connect();
  try {
    await client.query(
      `INSERT INTO experiments (key, surface, flag_key, name, state, variants_json, audience_json,
                                traffic_pct, goal, started_at)
       VALUES ($1, $2, $3, $1, 'running', $4::jsonb, '{}'::jsonb, 100, $5, now())`,
      [
        options.key,
        options.surface,
        options.flagKey,
        JSON.stringify(options.variants),
        options.goal,
      ],
    );
  } finally {
    await client.end();
  }
  await redisDel([RUNNING_EXPERIMENTS_KEY]);
}

/** End an experiment: from now on everybody sees the surface's control. */
export async function concludeExperiment(key: string): Promise<void> {
  const client = await connect();
  try {
    await client.query(
      `UPDATE experiments SET state = 'concluded', ended_at = now() WHERE key = $1`,
      [key],
    );
  } finally {
    await client.end();
  }
  await redisDel([RUNNING_EXPERIMENTS_KEY]);
}

/**
 * Remove a run's experiments and their exposures (`ON DELETE CASCADE`), and the
 * hourly exposure guards (`experiments:v1:seen:<key>:<user>`) — a re-run within
 * the hour reuses the keys, and a guard left behind would refuse its writes.
 */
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

/** The arm an exposure row records for this person, or `null` — what the server stored. */
export async function exposureOf(experimentKey: string, userId: string): Promise<string | null> {
  const client = await connect();
  try {
    const { rows } = await client.query<{ variant: string }>(
      `SELECT variant FROM experiment_exposures WHERE experiment_key = $1 AND user_id = $2`,
      [experimentKey, userId],
    );
    return rows[0]?.variant ?? null;
  } finally {
    await client.end();
  }
}

/** A live questionnaire, as the admin CMS leaves one after publish (`/admin/dating/bee/questions`). */
export async function plantBeeQuestions(
  questions: readonly {
    readonly key: string;
    readonly kind: 'single' | 'multi' | 'scale';
    readonly prompt: string;
    readonly options: readonly { readonly key: string; readonly label: string }[];
    readonly required: boolean;
  }[],
): Promise<void> {
  const client = await connect();
  try {
    for (const [position, question] of questions.entries()) {
      await client.query(
        `INSERT INTO bee_questions (key, kind, prompt_json, options_json, required, position, state,
                                    published_at)
         VALUES ($1, $2, $3::jsonb, $4::jsonb, $5, $6, 'live', now())`,
        [
          question.key,
          question.kind,
          JSON.stringify({ en: question.prompt }),
          JSON.stringify(
            question.options.map((option) => ({ key: option.key, labels: { en: option.label } })),
          ),
          question.required,
          position,
        ],
      );
    }
  } finally {
    await client.end();
  }
}

/** Every live question that is not the run's own — a questionnaire the spec cannot complete. */
export async function otherLiveBeeQuestions(keyPrefix: string): Promise<string[]> {
  const client = await connect();
  try {
    const { rows } = await client.query<{ key: string }>(
      `SELECT key FROM bee_questions WHERE state = 'live' AND key NOT LIKE $1`,
      [`${keyPrefix}%`],
    );
    return rows.map((row) => row.key);
  } finally {
    await client.end();
  }
}

/**
 * Remove what Bee stored about the run's people and its questions. Bee's tables
 * name accounts without a foreign key (erasure is a data-rights contributor),
 * so deleting the accounts would leave these behind.
 */
export async function cleanUpBee(keyPrefix: string, userIds: readonly string[]): Promise<void> {
  const client = await connect();
  try {
    await client.query(
      `DELETE FROM bee_proposals WHERE user_a = ANY($1::uuid[]) OR user_b = ANY($1::uuid[])`,
      [userIds],
    );
    await client.query(`DELETE FROM bee_proposal_runs WHERE user_id = ANY($1::uuid[])`, [userIds]);
    await client.query(
      `DELETE FROM bee_answers WHERE user_id = ANY($1::uuid[]) OR question_key LIKE $2`,
      [userIds, `${keyPrefix}%`],
    );
    await client.query(`DELETE FROM bee_questions WHERE key LIKE $1`, [`${keyPrefix}%`]);
  } finally {
    await client.end();
  }
}

/** The origin of the match between two people (`like`, `instant`, `bee`…), or `null`. */
export async function matchOriginBetween(a: string, b: string): Promise<string | null> {
  const client = await connect();
  try {
    const { rows } = await client.query<{ origin: string }>(
      `SELECT origin FROM matches
        WHERE (user_a = $1 AND user_b = $2) OR (user_a = $2 AND user_b = $1)`,
      [a, b],
    );
    return rows[0]?.origin ?? null;
  } finally {
    await client.end();
  }
}

/* ------------------------------------------- the Certified Partner Program */

/**
 * TASK-106o. An **open** Certified Partner program for a category, with
 * fair-price ranges in two countries, and the listing certified in it — what
 * an administrator's builder, audit and decision leave behind (TASK-106f's
 * spec drives those). Named by `prefix` for cleanup; no audit is planted, so
 * nothing append-only is left.
 */
export async function plantCertifiedListing(options: {
  readonly prefix: string;
  readonly businessId: string;
  readonly categoryId: string;
  readonly badgeLabel: string;
  readonly estimates: readonly {
    readonly key: string;
    readonly label: string;
    readonly region: string;
    readonly currency: string;
    readonly lowMinor: number;
    readonly highMinor: number;
  }[];
}): Promise<{ programId: string; certificationId: string }> {
  const client = await connect();
  try {
    const program = await client.query<{ id: string }>(
      `INSERT INTO certified_programs (category_id, name, badge_label, criteria_json,
                                       estimates_json, state)
       VALUES ($1, $2, $3, $4, $5, 'open') RETURNING id`,
      [
        options.categoryId,
        `${options.prefix} Plumbing`,
        options.badgeLabel,
        JSON.stringify([{ key: 'licensed', label: 'Holds a trade licence' }]),
        JSON.stringify(options.estimates),
      ],
    );
    const programId = program.rows[0]!.id;
    const certification = await client.query<{ id: string }>(
      `INSERT INTO certifications (program_id, business_id, state, certified_at, decided_at)
       VALUES ($1, $2, 'certified', now(), now()) RETURNING id`,
      [programId, options.businessId],
    );
    return { programId, certificationId: certification.rows[0]!.id };
  } finally {
    await client.end();
  }
}

/** Move a planted certification, as an administrator's suspend or reinstate does. */
export async function setCertificationState(
  certificationId: string,
  state: 'certified' | 'suspended',
): Promise<void> {
  const client = await connect();
  try {
    await client.query(`UPDATE certifications SET state = $2, updated_at = now() WHERE id = $1`, [
      certificationId,
      state,
    ]);
  } finally {
    await client.end();
  }
}

/** This run's programs and their certifications (neither has an append-only child here). */
export async function cleanUpCertifiedPrograms(prefix: string): Promise<void> {
  const client = await connect();
  try {
    await client.query(
      `DELETE FROM certifications
        WHERE program_id IN (SELECT id FROM certified_programs WHERE name LIKE $1)`,
      [`${prefix}%`],
    );
    await client.query(`DELETE FROM certified_programs WHERE name LIKE $1`, [`${prefix}%`]);
  } finally {
    await client.end();
  }
}

/* ------------------------------------------------ Affiliate links (TASK-106p) */

const AFFILIATE_ALPHABET = '23456789ABCDEFGHJKMNPQRSTVWXYZ';

/** A tracking code of the minted shape, drawn here (the API's own draw is not reachable). */
function plantedAffiliateCode(): string {
  return Array.from(randomBytes(10), (byte) => AFFILIATE_ALPHABET[byte % 30]).join('');
}

export interface PlantedAffiliate {
  readonly partnerId: string;
  readonly productLink: { readonly id: string; readonly code: string };
  readonly venueLink: { readonly id: string; readonly code: string };
  readonly disabledLink: { readonly id: string; readonly code: string };
}

/**
 * An active affiliate partner with a 30-day contract and three links to the
 * listing — its product, its venue, and a disabled one — as an
 * administrator's console (TASK-106l) and a partner's dashboard (the
 * business spec) leave them. The partner is an individual affiliate on a
 * made-up account id, so nobody signing in here is the partner (no
 * self-referral). Named with the prefix, so `cleanUpAffiliates` finds it.
 */
export async function plantAffiliate(options: {
  readonly prefix: string;
  readonly businessId: string;
  readonly productId: string;
}): Promise<PlantedAffiliate> {
  const client = await connect();
  try {
    const partner = await client.query<{ id: string }>(
      `INSERT INTO partners (kind, name, country, user_id, state)
       VALUES ('affiliate', $1, 'GB', gen_random_uuid(), 'active') RETURNING id`,
      [`${options.prefix} partner`],
    );
    const partnerId = partner.rows[0]!.id;
    await client.query(
      `INSERT INTO partner_contracts (partner_id, state, starts_at, cookie_window_days,
                                      attribution_model, activated_at)
       VALUES ($1, 'active', now() - interval '1 day', 30, 'last_click', now())`,
      [partnerId],
    );
    const link = async (
      kind: 'product' | 'venue',
      targetId: string,
      disabled: boolean,
    ): Promise<{ id: string; code: string }> => {
      const code = plantedAffiliateCode();
      const row = await client.query<{ id: string }>(
        `INSERT INTO affiliate_links (partner_id, code, target_kind, target_id, business_id,
                                      disabled_at)
         VALUES ($1, $2, $3, $4, $5, CASE WHEN $6 THEN now() END) RETURNING id`,
        [partnerId, code, kind, targetId, options.businessId, disabled],
      );
      return { id: row.rows[0]!.id, code };
    };
    return {
      partnerId,
      productLink: await link('product', options.productId, false),
      venueLink: await link('venue', options.businessId, false),
      disabledLink: await link('product', options.productId, true),
    };
  } finally {
    await client.end();
  }
}

/** The clicks a link took, oldest first: who claimed each, and the window it was given. */
export async function affiliateClicksOf(linkId: string): Promise<
  readonly {
    readonly id: string;
    readonly userId: string | null;
    readonly surface: string;
    readonly windowDays: number;
  }[]
> {
  const client = await connect();
  try {
    const found = await client.query<{
      id: string;
      user_id: string | null;
      surface: string;
      window_days: number;
    }>(
      `SELECT id, user_id, surface,
              round(extract(epoch FROM expires_at - clicked_at) / 86400)::int AS window_days
         FROM affiliate_clicks WHERE link_id = $1 ORDER BY clicked_at, id`,
      [linkId],
    );
    return found.rows.map((row) => ({
      id: row.id,
      userId: row.user_id,
      surface: row.surface,
      windowDays: row.window_days,
    }));
  } finally {
    await client.end();
  }
}

/** Remove a run's partners, contracts, links and clicks (no conversion is planted here). */
export async function cleanUpAffiliates(prefix: string): Promise<void> {
  const client = await connect();
  try {
    const partners = await client.query<{ id: string }>(
      `SELECT id FROM partners WHERE name LIKE $1`,
      [`${prefix}%`],
    );
    const ids = partners.rows.map((row) => row.id);
    if (ids.length === 0) return;
    await client.query(`DELETE FROM affiliate_clicks WHERE partner_id = ANY($1::uuid[])`, [ids]);
    await client.query(`DELETE FROM affiliate_links WHERE partner_id = ANY($1::uuid[])`, [ids]);
    await client.query(`DELETE FROM partner_contracts WHERE partner_id = ANY($1::uuid[])`, [ids]);
    await client.query(`DELETE FROM partners WHERE id = ANY($1::uuid[])`, [ids]);
  } finally {
    await client.end();
  }
}

/* ------------------------------------------- data licensing (TASK-106r · MON-3) */

/** The stored consent answer of the account with this display name, or `null` if none. */
export async function dataLicensingConsentOf(
  displayName: string,
): Promise<{ readonly granted: boolean } | null> {
  const client = await connect();
  try {
    const rows = await client.query<{ granted: boolean }>(
      `SELECT c.granted FROM data_licensing_consents c
         JOIN users u ON u.id = c.user_id
        WHERE u.display_name = $1`,
      [displayName],
    );
    const row = rows.rows[0];
    return row === undefined ? null : { granted: row.granted };
  } finally {
    await client.end();
  }
}

/** Forget that answer, as if the account had never been asked. */
export async function forgetDataLicensingConsent(displayName: string): Promise<void> {
  const client = await connect();
  try {
    await client.query(
      `DELETE FROM data_licensing_consents
        WHERE user_id IN (SELECT id FROM users WHERE display_name = $1)`,
      [displayName],
    );
  } finally {
    await client.end();
  }
}

/** The answers of every account with this prefix, before `cleanUpAccounts` drops the accounts. */
export async function cleanUpDataLicensingConsents(prefix: string): Promise<void> {
  const client = await connect();
  try {
    await client.query(
      `DELETE FROM data_licensing_consents
        WHERE user_id IN (SELECT id FROM users WHERE display_name LIKE $1)`,
      [`${prefix}%`],
    );
  } finally {
    await client.end();
  }
}

/** A global config row's stored value, `undefined` when there is no row — for an exact restore. */
export async function globalConfigValue(key: string): Promise<unknown> {
  const client = await connect();
  try {
    const rows = await client.query<{ value_json: unknown }>(
      `SELECT value_json FROM config WHERE key = $1 AND scope = 'global'`,
      [key],
    );
    return rows.rows[0]?.value_json;
  } finally {
    await client.end();
  }
}

/* ------------------------------------ TASK-107g · Brand-aware rendering, MON-4 */

/** `BRAND_DIRECTORY_CACHE_KEY` in `brand-directory.service.ts` — named here for `setFlagState`'s reason. */
const BRAND_DIRECTORY_KEY = 'brands:directory:v2';

/**
 * An **active** white-label brand answering on **verified** hostnames, with
 * its theme as `brand:<slug>` config rows — the tenant manager's and the
 * operator's acts (TASK-107e/f's consoles), planted because a `.localhost`
 * name can publish no DNS TXT challenge. The operator is a `brand` partner
 * with no business: nobody signs in as it here.
 *
 * The API's directory snapshot and the theme's config cache are dropped after
 * the write, as `BrandDirectory.invalidate()` and `ConfigStore.set` do.
 */
export async function plantStorefront(input: {
  readonly slug: string;
  readonly name: string;
  readonly hostnames: readonly string[];
  readonly settings: Readonly<Record<string, unknown>>;
}): Promise<{ readonly brandId: string }> {
  const client = await connect();
  try {
    const partner = await client.query<{ id: string }>(
      `INSERT INTO partners (kind, name, country, state) VALUES ('brand', $1, 'GB', 'active') RETURNING id`,
      [input.name],
    );
    const brand = await client.query<{ id: string }>(
      `INSERT INTO brands (slug, name, state, operator_partner_id, default_country)
       VALUES ($1, $2, 'active', $3, 'GB') RETURNING id`,
      [input.slug, input.name, partner.rows[0]!.id],
    );
    const brandId = brand.rows[0]!.id;
    for (const hostname of input.hostnames) {
      await client.query(
        `INSERT INTO brand_domains (brand_id, hostname, state, token, verified_at)
         VALUES ($1, $2, 'verified', $3, now())`,
        [brandId, hostname, randomBytes(24).toString('base64url')],
      );
    }
    for (const [key, value] of Object.entries(input.settings)) {
      await client.query(
        `INSERT INTO config (key, scope, value_json, updated_by) VALUES ($1, $2, $3::jsonb, NULL)`,
        [key, `brand:${input.slug}`, JSON.stringify(value)],
      );
    }
    return { brandId };
  } finally {
    await client.end();
    await redisDel([
      BRAND_DIRECTORY_KEY,
      ...Object.keys(input.settings).map((key) => `config:v1:brand:${input.slug}:${key}`),
    ]);
  }
}

/**
 * Take a planted storefront down: its hostnames freed, its theme rows gone and
 * the brand retired (a brand row is kept, like every registry row — its slug
 * is never reused). Every brand whose slug starts with `prefix`.
 */
export async function retireStorefronts(prefix: string): Promise<void> {
  const client = await connect();
  const keys: string[] = [BRAND_DIRECTORY_KEY];
  try {
    const { rows } = await client.query<{ id: string; slug: string }>(
      `SELECT id, slug FROM brands WHERE slug LIKE $1 AND state <> 'retired'`,
      [`${prefix}%`],
    );
    for (const { id, slug } of rows) {
      const settings = await client.query<{ key: string }>(
        `DELETE FROM config WHERE scope = $1 RETURNING key`,
        [`brand:${slug}`],
      );
      keys.push(...settings.rows.map(({ key }) => `config:v1:brand:${slug}:${key}`));
      await client.query(`DELETE FROM brand_domains WHERE brand_id = $1`, [id]);
      await client.query(
        `UPDATE brands SET state = 'retired', state_reason = 'End of an e2e run.' WHERE id = $1`,
        [id],
      );
    }
  } finally {
    await client.end();
    await redisDel(keys);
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

/**
 * TASK-172 · `EVT-15`: what the pipeline kept for one upload — its status and
 * the names of its variants (`animated` for a `poster` that moved).
 */
export async function mediaVariantNames(
  mediaId: string,
): Promise<{ status: string; variants: string[] } | undefined> {
  const client = await connect();
  try {
    const { rows } = await client.query<{ status: string; variants: string[] }>(
      `SELECT status, ARRAY(SELECT jsonb_object_keys(variants_json)) AS variants
         FROM media WHERE id = $1`,
      [mediaId],
    );
    return rows[0];
  } finally {
    await client.end();
  }
}

/** TASK-172: the saved Invitation Style row of one event, as the database holds it. */
export async function invitationStyleRow(eventId: string): Promise<
  | {
      template_id: string | null;
      poster_media_id: string | null;
      palette: string | null;
      custom_hue: number | null;
      font: string;
      effect: string;
    }
  | undefined
> {
  const client = await connect();
  try {
    const { rows } = await client.query(
      `SELECT template_id, poster_media_id, palette, custom_hue, font, effect
         FROM event_invitation_styles WHERE event_id = $1`,
      [eventId],
    );
    return rows[0];
  } finally {
    await client.end();
  }
}

/** A global config row's stored value, or `undefined` when the catalogued default applies. */
export async function configValue(key: string): Promise<unknown> {
  const client = await connect();
  try {
    const { rows } = await client.query<{ value_json: unknown }>(
      `SELECT value_json FROM config WHERE key = $1 AND scope = 'global'`,
      [key],
    );
    return rows[0]?.value_json;
  } finally {
    await client.end();
  }
}

/* ------------------------------------------ TASK-244e · tournaments (TRN-1) */

/** The organizer cells a tournament run needs, each the shape of its kind (P51). */
const TOURNAMENT_CELLS: readonly (readonly [string, unknown])[] = [
  ['tournament.create', true],
  ['tournament.max_entrants', { limit: 64 }],
  ['tournament.divisions_max', { limit: 4 }],
  ['tournaments.per_month', { limit: null, period: 'monthly' }],
];

// TASK-247a: golf and bowling for the aggregate console spec.
const TOURNAMENT_FLAGS = [
  'tournaments',
  'tournaments_pickleball',
  'tournaments_golf',
  'tournaments_bowling',
] as const;

/** What `allowTournaments` found, so `restoreTournaments` puts it back. */
export interface TournamentsRestore {
  readonly flags: Readonly<Record<string, string>>;
  readonly cells: Readonly<Record<string, unknown>>;
}

/**
 * Everything a fresh database gives nobody, for one organizer (TASK-244e):
 *
 * - **`user_type = 'organizer'`** — the tournament keys are organizer-audience
 *   (`TRN-1`, q1355) and PDD §6 resolves plans by user type. Set **before the
 *   account signs in**: the audience is a claim on the access token.
 * - **The four cells on `organizer_starter`** and an admin-store subscription to
 *   it, as an operator comping a plan would (`seedOrganizer` in the business
 *   suite) — there is no default organizer plan (q219).
 * - **`tournaments`, `tournaments_pickleball`, `tournaments_golf` and
 *   `tournaments_bowling`**, which ship off.
 */
export async function allowTournaments(organizerUserId: string): Promise<TournamentsRestore> {
  const flags: Record<string, string> = {};
  for (const key of TOURNAMENT_FLAGS) {
    // oxlint-disable-next-line no-await-in-loop -- four flags, in order
    flags[key] = await flagStateOf(key);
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
    // oxlint-disable-next-line no-await-in-loop -- four flags, in order
    await setFlagState(key, 'enabled');
  }
  await redisDel([`entitlement:v1:${organizerUserId}`, `rbac:v1:${organizerUserId}`]);
  return { flags, cells };
}

/** Flags and cells back as `allowTournaments` found them; the organizer's subscriptions gone. */
export async function restoreTournaments(
  restore: TournamentsRestore,
  organizerUserId?: string,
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
    if (organizerUserId !== undefined) {
      await client.query(`DELETE FROM user_subscriptions WHERE user_id = $1`, [organizerUserId]);
    }
  } finally {
    await client.end();
  }
  for (const [key, state] of Object.entries(restore.flags)) {
    // oxlint-disable-next-line no-await-in-loop -- four flags, in order
    await restoreFlagState(key, state);
  }
  if (organizerUserId !== undefined) await redisDel([`entitlement:v1:${organizerUserId}`]);
}

/**
 * TASK-244i · stands in for the mailbox (the `plantInvitationLink` rule): the API
 * stores only the SHA-256 of an emailed partner invitation's token, so the spec
 * mints a token of the same shape and writes its hash onto the tournament's one
 * unclaimed email-invited partner row. Answers the token to open
 * `/tournaments/:id/join?t=` with.
 */
export async function plantTournamentInvite(tournamentId: string): Promise<string> {
  const token = randomBytes(32).toString('base64url');
  const hash = createHash('sha256').update(token, 'utf8').digest('hex');
  const client = await connect();
  try {
    const { rows } = await client.query<{ id: string }>(
      `UPDATE tournament_entry_members m
          SET invite_token_hash = $2
         FROM tournament_entries e
         JOIN tournament_divisions d ON d.id = e.division_id
        WHERE m.entry_id = e.id AND d.tournament_id = $1
          AND m.user_id IS NULL AND m.role = 'partner' AND m.status = 'invited'
        RETURNING m.id`,
      [tournamentId, hash],
    );
    if (rows.length !== 1) {
      throw new Error(
        `Expected one email-invited partner on ${tournamentId}, found ${rows.length}`,
      );
    }
    return token;
  } finally {
    await client.end();
  }
}

/** Each member of a tournament's entries as stored: whose, role and status (TASK-244i). */
export async function tournamentMembersOf(
  tournamentId: string,
): Promise<{ userId: string | null; role: string; status: string }[]> {
  const client = await connect();
  try {
    const { rows } = await client.query<{ user_id: string | null; role: string; status: string }>(
      `SELECT m.user_id, m.role, m.status
         FROM tournament_entry_members m
         JOIN tournament_entries e ON e.id = m.entry_id
         JOIN tournament_divisions d ON d.id = e.division_id
        WHERE d.tournament_id = $1
        ORDER BY m.role, m.created_at, m.id`,
      [tournamentId],
    );
    return rows.map((row) => ({ userId: row.user_id, role: row.role, status: row.status }));
  } finally {
    await client.end();
  }
}

/** A tournament as stored, by its (run-unique) title: what the console's presses wrote. */
export async function tournamentByTitle(
  title: string,
): Promise<{ readonly id: string; readonly status: string } | undefined> {
  const client = await connect();
  try {
    const { rows } = await client.query<{ id: string; status: string }>(
      `SELECT id, status FROM tournaments WHERE title = $1`,
      [title],
    );
    return rows[0];
  } finally {
    await client.end();
  }
}

/** Each entry of a tournament as stored: its name, admission and draw seed. */
export async function tournamentEntriesOf(
  tournamentId: string,
): Promise<{ displayName: string; admission: string; seed: number | null }[]> {
  const client = await connect();
  try {
    const { rows } = await client.query<{
      display_name: string;
      admission: string;
      seed: number | null;
    }>(
      `SELECT e.display_name, e.admission, e.seed
         FROM tournament_entries e JOIN tournament_divisions d ON d.id = e.division_id
        WHERE d.tournament_id = $1
        ORDER BY e.created_at`,
      [tournamentId],
    );
    return rows.map((row) => ({
      displayName: row.display_name,
      admission: row.admission,
      seed: row.seed,
    }));
  } finally {
    await client.end();
  }
}

/**
 * TASK-244e: a tournament's matches as stored — status, court, start, the
 * accepted result and its log's kinds — in draw order.
 */
export async function tournamentMatchesOf(tournamentId: string): Promise<
  {
    id: string;
    status: string;
    courtLabel: string | null;
    scheduledAt: string | null;
    winnerSide: string | null;
    games: { a: number; b: number }[];
    results: string[];
  }[]
> {
  const client = await connect();
  try {
    const { rows } = await client.query<{
      id: string;
      status: string;
      court_label: string | null;
      scheduled_at: Date | null;
      winner_side: string | null;
      games: { a: number; b: number }[] | null;
      results: string[] | null;
    }>(
      `SELECT m.id, m.status, m.court_label, m.scheduled_at, m.winner_side, m.games,
              (SELECT array_agg(r.kind ORDER BY r.created_at)
                 FROM tournament_results r WHERE r.match_id = m.id) AS results
         FROM tournament_matches m
         JOIN tournament_stages s ON s.id = m.stage_id
         JOIN tournament_divisions d ON d.id = s.division_id
        WHERE d.tournament_id = $1
        ORDER BY s.ordinal, m.round, m.slot`,
      [tournamentId],
    );
    return rows.map((row) => ({
      id: row.id,
      status: row.status,
      courtLabel: row.court_label,
      scheduledAt: row.scheduled_at?.toISOString() ?? null,
      winnerSide: row.winner_side,
      games: row.games ?? [],
      results: row.results ?? [],
    }));
  } finally {
    await client.end();
  }
}

/** How many matches the locked draw wrote for a tournament. */
export async function tournamentMatchCount(tournamentId: string): Promise<number> {
  const client = await connect();
  try {
    const { rows } = await client.query<{ count: string }>(
      `SELECT count(*) FROM tournament_matches m
         JOIN tournament_stages s ON s.id = m.stage_id
         JOIN tournament_divisions d ON d.id = s.division_id
        WHERE d.tournament_id = $1`,
      [tournamentId],
    );
    return Number(rows[0]?.count ?? 0);
  } finally {
    await client.end();
  }
}

/* ------------------------------------ TASK-248b · the R5 organizer consoles */

/**
 * A venue league the organizer runs, as `POST /events/:id/venue-league` leaves
 * one (TASK-248b, q1401): a weekly series of four, one published occurrence the
 * organizer can name by its address, and an `active` league over the series.
 *
 * Planted rather than started through the route, because starting one books
 * and charges the venue's weeks on a saved card (`venue_leagues`,
 * `venue_facility_payment`, an instant-book offer, Stripe) — the restaurant
 * suites' subject. The circuit console only needs a league that
 * `GET /events/:id/venue-league` answers for its organizer and that
 * `VENUE_LEAGUE_FACTS.leagueFor` finds theirs and not cancelled; a league that
 * exists answers before the route asks any flag. `venue_leagues.business_id`
 * and `venue_type_id` carry no foreign key, so they are made-up ids.
 */
export interface PlantedVenueLeague {
  readonly seriesId: string;
  readonly eventId: string;
  readonly leagueId: string;
}

export async function plantVenueLeague(
  organizerUserId: string,
  title: string,
): Promise<PlantedVenueLeague> {
  const client = await connect();
  try {
    const series = await client.query<{ id: string; first_starts_at: Date }>(
      `INSERT INTO event_series (organizer_user_id, rrule, timezone, first_starts_at,
                                 max_occurrences, status, created_by)
       VALUES ($1, 'FREQ=WEEKLY;COUNT=4', 'UTC', date_trunc('hour', now()) + interval '10 days',
               4, 'active', $1)
       RETURNING id, first_starts_at`,
      [organizerUserId],
    );
    const seriesRow = series.rows[0];
    if (seriesRow === undefined) throw new Error('the event series was not planted');
    const event = await client.query<{ id: string }>(
      `INSERT INTO events (type, status, organizer_user_id, title, description, starts_at,
                           duration_min, timezone, format, is_paid, currency, published_at,
                           series_id, occurrence_starts_at)
       VALUES ('community', 'published', $1, $2, 'A weekly league night.', $3, 120, 'UTC',
               'in_person', false, 'USD', now(), $4, $3)
       RETURNING id`,
      [organizerUserId, title, seriesRow.first_starts_at, seriesRow.id],
    );
    const eventId = event.rows[0]?.id;
    if (eventId === undefined) throw new Error('the league event was not planted');
    const league = await client.query<{ id: string }>(
      `INSERT INTO venue_leagues (series_id, business_id, organizer_user_id, venue_type_id,
                                  weeks, status, charge_lead_hours)
       VALUES ($1, gen_random_uuid(), $2, gen_random_uuid(), 4, 'active', 48)
       RETURNING id`,
      [seriesRow.id, organizerUserId],
    );
    const leagueId = league.rows[0]?.id;
    if (leagueId === undefined) throw new Error('the venue league was not planted');
    return { seriesId: seriesRow.id, eventId, leagueId };
  } finally {
    await client.end();
  }
}

/** Remove what `plantVenueLeague` wrote: the league, its event and its series. */
export async function removeVenueLeague(planted: PlantedVenueLeague): Promise<void> {
  const client = await connect();
  try {
    await client.query(`DELETE FROM venue_leagues WHERE id = $1`, [planted.leagueId]);
    await client.query(`DELETE FROM events WHERE id = $1`, [planted.eventId]);
    await client.query(`DELETE FROM event_series WHERE id = $1`, [planted.seriesId]);
  } finally {
    await client.end();
  }
}

/**
 * TASK-248c: a planted league's week, booked and accepted by a venue on two
 * courts — the rows the restaurant module's `VenueLeagueStore.bookedWeek` reads
 * (`venue_league_weeks` → `venue_bookings` `accepted` → `venue_booking_units` →
 * `venue_units`' labels), planted as the API integration suite's TASK-248b
 * league-week case plants them. The venue is a `draft` listing nobody finds,
 * its hall and courts ("Court 1", "Court 2"); the week is the planted league
 * event's (week 1), booked from the series' first occurrence for three hours.
 * Nothing is charged and no hold is taken: what booking and charging a week
 * does is the restaurant suites' subject.
 */
export interface PlantedLeagueWeekBooking {
  readonly businessId: string;
  readonly bookingId: string;
  readonly startsAt: Date;
  readonly endsAt: Date;
}

export async function plantLeagueWeekBooking(
  planted: PlantedVenueLeague,
  label: string,
): Promise<PlantedLeagueWeekBooking> {
  const client = await connect();
  try {
    const series = await client.query<{ first_starts_at: Date }>(
      `SELECT first_starts_at FROM event_series WHERE id = $1`,
      [planted.seriesId],
    );
    const startsAt = series.rows[0]?.first_starts_at;
    if (startsAt === undefined) throw new Error('the league series was not found');
    const endsAt = new Date(startsAt.getTime() + 3 * 3_600_000);
    const unique = crypto.randomUUID().slice(0, 8);
    const business = await client.query<{ id: string }>(
      `INSERT INTO businesses (slug, name, status) VALUES ($1, $2, 'draft') RETURNING id`,
      [`${label.toLowerCase().replaceAll(/[^a-z0-9]+/gu, '-')}-${unique}`, `${label} ${unique}`],
    );
    const businessId = business.rows[0]?.id;
    if (businessId === undefined) throw new Error('the venue was not planted');
    const space = await client.query<{ id: string }>(
      `INSERT INTO venue_spaces (business_id, name, cells, position)
       VALUES ($1, 'Hall', 2, 0) RETURNING id`,
      [businessId],
    );
    const venueType = crypto.randomUUID();
    const units: string[] = [];
    for (const court of [1, 2]) {
      const unit = await client.query<{ id: string }>(
        `INSERT INTO venue_units (business_id, venue_type_id, space_id, label, cells, position)
         VALUES ($1, $2, $3, $4, ARRAY[$5]::smallint[], $5) RETURNING id`,
        [businessId, venueType, space.rows[0]?.id, `Court ${String(court)}`, court],
      );
      units.push(unit.rows[0]?.id ?? '');
    }
    const booking = await client.query<{ id: string }>(
      `INSERT INTO venue_bookings (event_id, business_id, slot_start, slot_end, party_size, status,
                                   capacity_blocked, decided_at)
       VALUES ($1, $2, $3, $4, 8, 'accepted', true, now()) RETURNING id`,
      [planted.eventId, businessId, startsAt, endsAt],
    );
    const bookingId = booking.rows[0]?.id;
    if (bookingId === undefined) throw new Error('the week’s booking was not planted');
    await client.query(
      `INSERT INTO venue_booking_units (booking_id, unit_id) VALUES ($1, $2), ($1, $3)`,
      [bookingId, units[1], units[0]],
    );
    await client.query(
      `INSERT INTO venue_league_weeks (league_id, week_no, event_id, starts_at, booking_id, charge_at)
       VALUES ($1, 1, $2, $3, $4, $3)`,
      [planted.leagueId, planted.eventId, startsAt, bookingId],
    );
    return { businessId, bookingId, startsAt, endsAt };
  } finally {
    await client.end();
  }
}

/** Remove what `plantLeagueWeekBooking` wrote (its week goes with the league). */
export async function removeLeagueWeekBooking(planted: PlantedLeagueWeekBooking): Promise<void> {
  const client = await connect();
  try {
    await client.query(`DELETE FROM venue_league_weeks WHERE booking_id = $1`, [planted.bookingId]);
    await client.query(`DELETE FROM venue_bookings WHERE id = $1`, [planted.bookingId]);
    await client.query(`DELETE FROM venue_units WHERE business_id = $1`, [planted.businessId]);
    await client.query(`DELETE FROM venue_spaces WHERE business_id = $1`, [planted.businessId]);
    await client.query(`DELETE FROM businesses WHERE id = $1`, [planted.businessId]);
  } finally {
    await client.end();
  }
}

/** A circuit stop's league week as stored (`tournament_circuit_stops.league_week`). */
export async function circuitStopLeagueWeek(stopId: string): Promise<number | null> {
  const client = await connect();
  try {
    const { rows } = await client.query<{ league_week: number | null }>(
      `SELECT league_week FROM tournament_circuit_stops WHERE id = $1`,
      [stopId],
    );
    return rows[0]?.league_week ?? null;
  } finally {
    await client.end();
  }
}

/** A circuit as stored: its name, points schedule, league and linked divisions. */
export async function tournamentCircuitRow(circuitId: string): Promise<
  | {
      readonly name: string;
      readonly points: { places: number[]; participation: number; bestOf: number | null };
      readonly venueLeagueId: string | null;
      readonly stopDivisionIds: readonly string[];
    }
  | undefined
> {
  const client = await connect();
  try {
    const { rows } = await client.query<{
      name: string;
      points: { places: number[]; participation: number; bestOf: number | null };
      venue_league_id: string | null;
      stops: string[] | null;
    }>(
      `SELECT c.name, c.points, c.venue_league_id,
              (SELECT array_agg(s.division_id::text ORDER BY s.created_at)
                 FROM tournament_circuit_stops s WHERE s.circuit_id = c.id) AS stops
         FROM tournament_circuits c WHERE c.id = $1`,
      [circuitId],
    );
    const row = rows[0];
    if (row === undefined) return undefined;
    return {
      name: row.name,
      points: row.points,
      venueLeagueId: row.venue_league_id,
      stopDivisionIds: row.stops ?? [],
    };
  } finally {
    await client.end();
  }
}

/** Remove a run's circuits by name prefix; their stops go with them (`ON DELETE CASCADE`). */
export async function cleanUpTournamentCircuits(prefix: string): Promise<void> {
  const client = await connect();
  try {
    await client.query(`DELETE FROM tournament_circuits WHERE name LIKE $1`, [`${prefix}%`]);
  } finally {
    await client.end();
  }
}

/**
 * A published pickleball ruleset that offers `rotating_partners` (TASK-248b,
 * q1420): the seeded USA Pickleball 2026 settings with the format added, under
 * a run-unique key — what an administrator publishing a version naming the
 * format leaves. Planted as the API integration suite plants it; retired by
 * `retireRulesets` so the run's key is never the sport's newest published
 * ruleset for longer than the spec (the TASK-244f rule).
 */
export async function publishRotatingRuleset(key: string): Promise<string> {
  const client = await connect();
  try {
    const { rows } = await client.query<{ id: string }>(
      `INSERT INTO tournament_rulesets (sport, key, version, name, settings, status, published_at)
       SELECT 'pickleball', $1, 1, 'Pickleball rotating partners (e2e)',
              jsonb_set(settings, '{formats}', (settings -> 'formats') || '["rotating_partners"]'::jsonb),
              'published', now()
         FROM tournament_rulesets WHERE key = 'pickleball_usap_2026' AND version = 1
       RETURNING id`,
      [key],
    );
    const id = rows[0]?.id;
    if (id === undefined) throw new Error('the seeded pickleball_usap_2026 ruleset is missing');
    return id;
  } finally {
    await client.end();
  }
}

/** Retire every published ruleset under a key prefix (the trigger allows only this move). */
export async function retireRulesets(keyPrefix: string): Promise<void> {
  const client = await connect();
  try {
    await client.query(
      `UPDATE tournament_rulesets
          SET status = 'retired', retired_at = now(), updated_at = now()
        WHERE key LIKE $1 AND status = 'published'`,
      [`${keyPrefix}%`],
    );
  } finally {
    await client.end();
  }
}
