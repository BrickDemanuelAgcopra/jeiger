/**
 * Every environment variable any JEIGER deployable reads, in one zod schema.
 *
 * Why one file for eight deployables: an env var that exists in `.env.example`
 * but in nobody's schema is how secrets rot, and a var a service needs but
 * never declares is how a container boots healthy and fails on the first
 * request. Declaring them together makes both mistakes visible in review.
 *
 * The groups below are shapes, not schemas, so a deployable's schema is a
 * spread of exactly the groups it uses and nothing else — `apps/web` cannot
 * accidentally acquire a Stripe secret key by extending the API's schema.
 *
 * Rules this file follows (CLAUDE.md):
 *   · no defaults for anything secret, and no default that could mask a real
 *     env value — `@nestjs/config` v4 gives files precedence over process.env,
 *     so a default here would silently win over a deployment's own setting;
 *   · only `NEXT_PUBLIC_*` / `EXPO_PUBLIC_*` values may reach a browser or a
 *     mobile bundle, so the browser schemas contain nothing else;
 *   · product rules (`rps.best_of`, `costshare.pct_steps`, …) are NOT here —
 *     they live in the `config` table (PDD §21) and are never env vars.
 */

import { z } from 'zod';

// ---------------------------------------------------------------------------
// Building blocks
// ---------------------------------------------------------------------------

/** A non-empty secret. Never given a default: an unset secret must fail boot. */
const secret = () => z.string().min(1);

/** A filesystem path to key material mounted into the container. */
const keyPath = () => z.string().min(1);

/** Comma-separated list, e.g. CASSANDRA_CONTACT_POINTS or CORS_ALLOWED_ORIGINS. */
const csv = () =>
  z
    .string()
    .min(1)
    .transform((value) => value.split(',').map((entry) => entry.trim()))
    .pipe(z.array(z.string().min(1)).min(1));

const port = () => z.coerce.number().int().min(1).max(65_535);

// ---------------------------------------------------------------------------
// Groups
// ---------------------------------------------------------------------------

/** Present in every deployable, server or client. */
export const runtimeEnv = {
  NODE_ENV: z.enum(['development', 'test', 'production']),
} as const;

/** Every Node service: API, workers, indexer, Colyseus. */
export const serviceEnv = {
  ...runtimeEnv,
  PORT: port(),
  LOG_LEVEL: z.enum(['trace', 'debug', 'info', 'warn', 'error', 'fatal']),
  /** Allow-list, never `*` (CLAUDE.md, Absolute prohibitions). */
  CORS_ALLOWED_ORIGINS: csv(),
  /** The OTel collector in infra/local, or the cluster collector in k8s. */
  OTEL_EXPORTER_OTLP_ENDPOINT: z.url(),
  OTEL_SERVICE_NAME: z.string().min(1),
} as const;

/** PostgreSQL + PostGIS — the transactional truth (PDD §5.1). */
export const postgresEnv = {
  DATABASE_URL: z.url(),
  /**
   * CA that signs the database's server certificate, so a connection can be
   * sslmode=verify-full rather than merely encrypted. Optional only because a
   * managed provider may already be in the system trust store.
   */
  DATABASE_SSL_CA_PATH: keyPath().optional(),
  DATABASE_POOL_MAX: z.coerce.number().int().min(1).max(200),
  /**
   * Pool tuning, not a product rule, so here rather than the `config` table
   * (TASK-169e). The pool keeps up to `DATABASE_POOL_MIN` connections however
   * long they sit idle (capped at `DATABASE_POOL_MAX`) and closes the rest
   * after `DATABASE_POOL_IDLE_TIMEOUT_MS`, so the readiness probe finds a
   * connection open instead of opening one every time.
   */
  DATABASE_POOL_MIN: z.coerce.number().int().min(0).max(200).default(2),
  DATABASE_POOL_IDLE_TIMEOUT_MS: z.coerce.number().int().min(1_000).max(3_600_000).default(60_000),
  /**
   * Migrations refuse to run against a non-local host unless this is set
   * explicitly (CLAUDE.md: "Never run e2e/migrations against non-local DBs").
   */
  ALLOW_REMOTE_MIGRATIONS: z.stringbool().optional(),
} as const;

/** Cassandra — high-write time series, one keyspace per domain slice. */
export const cassandraEnv = {
  CASSANDRA_CONTACT_POINTS: csv(),
  CASSANDRA_PORT: port(),
  CASSANDRA_LOCAL_DATACENTER: z.string().min(1),
  CASSANDRA_USERNAME: z.string().min(1),
  CASSANDRA_PASSWORD: secret(),
  CASSANDRA_KEYSPACE_CORE: z.string().min(1),
  CASSANDRA_KEYSPACE_SOCIAL: z.string().min(1),
  CASSANDRA_KEYSPACE_GAME: z.string().min(1),
  CASSANDRA_KEYSPACE_ANALYTICS: z.string().min(1),
} as const;

/** Redis — sessions, OTP, quotas, rate limits, masonry seed, BullMQ. */
export const redisEnv = {
  REDIS_URL: z.url(),
} as const;

/** OpenSearch — every search index (PDD §11). */
export const opensearchEnv = {
  OPENSEARCH_URL: z.url(),
  OPENSEARCH_USERNAME: z.string().min(1),
  OPENSEARCH_PASSWORD: secret(),
  /** Local development runs the security plugin's self-signed demo certs. */
  OPENSEARCH_TLS_REJECT_UNAUTHORIZED: z.stringbool(),
  OPENSEARCH_INDEX_PREFIX: z.string().min(1),
} as const;

/** S3-compatible object storage + CDN (CLAUDE.md, Media & upload safety). */
export const storageEnv = {
  S3_ENDPOINT: z.url(),
  S3_REGION: z.string().min(1),
  S3_ACCESS_KEY_ID: z.string().min(1),
  S3_SECRET_ACCESS_KEY: secret(),
  S3_BUCKET_PRIVATE: z.string().min(1),
  S3_BUCKET_PUBLIC: z.string().min(1),
  /** MinIO needs path-style addressing; most managed S3 does not. */
  S3_FORCE_PATH_STYLE: z.stringbool(),
  /** Signed-URL base the CDN serves media from. */
  CDN_BASE_URL: z.url(),
} as const;

/**
 * The media pipeline's two external tools and its scratch space (`MED-1`, P17).
 *
 * All three have defaults, which is why they are here rather than in the
 * `config` table: they are *deployment* facts (where a binary lives, which
 * directory is writable), not product rules an administrator tunes. The rules —
 * sizes, formats, durations, bitrates — are `media.*` and `upload.*` config
 * keys, and nothing in this group is one.
 *
 * The two binaries are resolved from `PATH` by default and are only actually
 * required by `api-worker`, which is the only image that ships them: `api-core`
 * accepts a video and enqueues it, and never spawns anything. A path rather
 * than a bundled npm binary because a downloaded ffmpeg is an unpinned
 * executable entering the image outside the lockfile's review.
 */
export const mediaEnv = {
  FFMPEG_PATH: z.string().min(1).default('ffmpeg'),
  FFPROBE_PATH: z.string().min(1).default('ffprobe'),
  /**
   * Where multipart uploads and transcodes land before they reach the bucket.
   *
   * Disk rather than memory because `upload.max_video_bytes` defaults to 512 MB
   * and a heap buffer of that size per concurrent upload is an OOM waiting for
   * traffic. Empty means the platform temporary directory, which is the tmpfs
   * `--read-only` containers are given.
   */
  MEDIA_TMP_DIR: z.string().default(''),
} as const;

/** Sessions and tokens (CLAUDE.md, Auth). */
export const authEnv = {
  JWT_ISSUER: z.url(),
  JWT_AUDIENCE: z.string().min(1),
  /*
   * Token lifetimes are deliberately NOT here. They are product rules an
   * administrator tunes, so PDD §21 puts them in the `config` table:
   * `security.access_token_ttl_minutes` and `security.refresh_token_ttl_days`,
   * catalogued in `@jeiger/contracts` by TASK-007 and read by TASK-010's
   * identity module. `JWT_ACCESS_TTL_SECONDS` / `JWT_REFRESH_TTL_SECONDS` were
   * declared here in TASK-002, before that catalogue existed, and were removed
   * in TASK-010 when the implementation showed nothing read them — a variable
   * that is declared, documented and ignored is exactly the drift this file's
   * header exists to prevent, and two sources for one number eventually
   * disagree.
   */
  /** Ed25519 signing keys — a path to mounted key material, never the key. */
  JWT_ED25519_PRIVATE_KEY_PATH: keyPath(),
  JWT_ED25519_PUBLIC_KEY_PATH: keyPath(),
  /** Rotation: the previous public key stays verifiable until it expires. */
  JWT_ED25519_PREVIOUS_PUBLIC_KEY_PATH: keyPath().optional(),
  /** Column encryption for PII (CLAUDE.md, Security). */
  PII_ENCRYPTION_KEY_PATH: keyPath(),

  /*
   * Social login (`AUTH-1`) — the **secret** half only.
   *
   * The editable half of a provider (enabled, client id, issuer or endpoints,
   * scopes, redirect URI) is the `oauth.providers` config row, because feature
   * map §1 gives the Super Admin "OAuth provider config (keys, enable/disable)"
   * and that has to work without a deploy. The secret cannot follow it there:
   * CLAUDE.md admits no exception to "no hardcoded secrets — env/ConfigService
   * only", and the `config` table is admin-readable. So the split is by
   * sensitivity, and a provider whose secret is absent resolves *disabled*
   * rather than rendering a button that cannot work.
   *
   * Every value is optional: a deployment that offers no social login, and the
   * local one that offers none until the developer creates the OAuth apps, must
   * still boot. TASK-002's single `OIDC_*` trio was a placeholder for one
   * unnamed provider and nothing ever read it; it is replaced here rather than
   * kept, for the reason TASK-010 removed the JWT TTL variables — a declared,
   * documented, unread variable is exactly the drift this file exists to stop.
   */
  GOOGLE_OAUTH_CLIENT_SECRET: secret().optional(),
  FACEBOOK_OAUTH_CLIENT_SECRET: secret().optional(),
  /**
   * Apple has no static client secret: it is an ES256 JWT the server mints per
   * request from a `.p8` signing key, valid for at most six months. So the
   * "secret" is three values plus a mounted key file, and all four must be
   * present together for the provider to resolve enabled.
   */
  APPLE_OAUTH_TEAM_ID: z.string().min(1).optional(),
  APPLE_OAUTH_KEY_ID: z.string().min(1).optional(),
  APPLE_OAUTH_PRIVATE_KEY_PATH: keyPath().optional(),

  /**
   * The Spotify profile integration's client secret (`PROF-2`, P18).
   *
   * Separate from the three above because it is not a sign-in: `oauth.providers`
   * decides who may *authenticate*, and `spotify.integration` decides whether an
   * already-signed-in account may attach an artist list to their profile.
   * Merging the two would put Spotify in the sign-in picker the moment somebody
   * enabled the profile field.
   *
   * Optional, and its absence resolves the integration *disabled* — the same
   * rule the OAuth providers follow, for the same reason.
   */
  SPOTIFY_CLIENT_SECRET: secret().optional(),

  /**
   * The Google Calendar connection's client secret (`EVT-9`, P49).
   *
   * Not `GOOGLE_OAUTH_CLIENT_SECRET`: signing in with Google and letting JEIGER
   * write to somebody's calendar are different consents, usually registered as
   * different OAuth clients, and `integrations.oauth` carries this one's client id.
   * Optional, and an absent secret resolves the connection disabled.
   */
  GOOGLE_CALENDAR_OAUTH_CLIENT_SECRET: secret().optional(),

  /**
   * The CAPTCHA provider's server-side verification secret (`AUTH-4`).
   *
   * One variable for all three providers because exactly one is selected at a
   * time by `security.captcha_provider`, and three variables of which two are
   * always unset is a configuration nobody can review. The *site* key is public
   * and belongs to the web/mobile bundles as a `NEXT_PUBLIC_*` value.
   */
  CAPTCHA_SECRET_KEY: secret().optional(),

  /**
   * The Have I Been Pwned range API's base URL (`https://api.pwnedpasswords.com`),
   * for ASVS 2.1.7's breached-password check (PRD §12 q180, TASK-109a2).
   *
   * Unset means the check is skipped — which is what a local run, CI and every
   * test want, since only a deployment should send even a five-character hash
   * prefix off the machine. The chart sets it for staging and prod. A lookup
   * that fails is a password accepted and a warning logged (fail open).
   */
  PWNED_PASSWORDS_URL: z.url().optional(),
} as const;

/** Money. No card data ever touches JEIGER (CLAUDE.md, Money). */
export const paymentsEnv = {
  STRIPE_SECRET_KEY: secret(),
  STRIPE_WEBHOOK_SECRET: secret(),
  /*
   * TASK-191 · the signing secret of the dashboard's *Connected accounts*
   * event destination. Express accounts' `account.updated` and `payout.*`
   * reach only a destination of that scope, which has its own `whsec_`
   * (docs.stripe.com/connect/webhooks), delivered to
   * `POST /webhooks/stripe/connect`. Optional: unset, that route answers 503
   * and payouts are refreshed only by the dashboard's "Check again".
   */
  STRIPE_CONNECT_WEBHOOK_SECRET: secret().optional(),
  STRIPE_CONNECT_CLIENT_ID: z.string().min(1),
  /** Store billing: receipts are validated server-side. */
  APPLE_IAP_SHARED_SECRET: secret().optional(),
  APPLE_IAP_ISSUER_ID: z.string().min(1).optional(),
  APPLE_IAP_KEY_ID: z.string().min(1).optional(),
  APPLE_IAP_PRIVATE_KEY_PATH: keyPath().optional(),
  GOOGLE_PLAY_SERVICE_ACCOUNT_PATH: keyPath().optional(),
} as const;

/** Notification channel adapters (PDD §12). */
/*
 * Telnyx SMS and voice (TASK-111, ADR-175, PRD §12 q1221) — every key optional,
 * like every other provider's: a capability without its keys reports itself
 * unavailable, and `api-core` and both workers boot with none of them.
 */
export const messagingEnv = {
  /** API v2 key (`Authorization: Bearer`): every outbound Telnyx call. */
  TELNYX_API_KEY: secret().optional(),
  /**
   * The account's Ed25519 public key, base64 of 32 bytes (Mission Control ▸
   * Keys & Credentials ▸ Public Key), that every webhook's
   * `telnyx-signature-ed25519` is checked against. Unset, every Telnyx webhook
   * answers 503 — inbound texting is one-way.
   */
  TELNYX_PUBLIC_KEY: z
    .string()
    .regex(/^[A-Za-z0-9+/]{43}=$/u, 'base64 of a 32-byte Ed25519 public key')
    .optional(),
  /**
   * The Messaging Profile whose number pool sends every SMS (`from` omitted);
   * its Advanced Opt-Out answers STOP/HELP. With the API key, SMS is available.
   */
  TELNYX_MESSAGING_PROFILE_ID: z.string().min(1).optional(),
  /**
   * The voice OTP fallback (`AUTH-2`): the TeXML application (with an outbound
   * voice profile) the call is placed through, and the caller id it shows.
   * Either unset, "call me instead" is not offered.
   */
  TELNYX_VOICE_CONNECTION_ID: z.string().min(1).optional(),
  TELNYX_VOICE_FROM_NUMBER: z
    .string()
    .regex(/^\+[1-9]\d{1,14}$/u, 'E.164')
    .optional(),
  /**
   * The Telnyx account's UUID (`account_sid` in the account-scoped TeXML call's
   * path, sent as `AccountSid` in every TeXML webhook): an identifier, not a
   * credential. The voice OTP is placed through
   * `POST /v2/texml/Accounts/{account_sid}/Calls`, the endpoint that takes a ring
   * `Timeout` (TASK-111c); unset, "call me instead" is not offered.
   */
  TELNYX_ACCOUNT_SID: z
    .string()
    .regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u, 'a UUID')
    .optional(),
  /**
   * The outbound voice profile each receptionist or call-tracking number's own
   * TeXML application is created with, so its `<Dial>` can reach the PSTN.
   */
  TELNYX_OUTBOUND_VOICE_PROFILE_ID: z.string().min(1).optional(),
  /**
   * The public base Telnyx calls the AI receptionist's voice webhooks under
   * (`AIP-1`) — `…/api/v1/webhooks/voice/telnyx` behind this deployment's
   * host, without a trailing slash; the route appends `/incoming`, `/turn`…
   * Optional: unset, no number can be provisioned and every voice webhook is
   * refused with 503.
   */
  TELNYX_VOICE_WEBHOOK_BASE_URL: z
    .url({ protocol: /^https$/u })
    .refine((value) => !value.endsWith('/'), 'No trailing slash')
    .optional(),

  EMAIL_PROVIDER: z.enum(['smtp', 'sendgrid', 'brevo']),
  EMAIL_FROM_ADDRESS: z.email(),
  EMAIL_FROM_NAME: z.string().min(1),
  /** Used when EMAIL_PROVIDER=smtp — Mailpit locally, a relay in staging. */
  SMTP_URL: z.url().optional(),
  SENDGRID_API_KEY: secret().optional(),
  BREVO_API_KEY: secret().optional(),

  FCM_PROJECT_ID: z.string().min(1).optional(),
  FCM_SERVICE_ACCOUNT_PATH: keyPath().optional(),
  APNS_TEAM_ID: z.string().min(1).optional(),
  APNS_KEY_ID: z.string().min(1).optional(),
  APNS_PRIVATE_KEY_PATH: keyPath().optional(),
  APNS_BUNDLE_ID: z.string().min(1).optional(),
  /**
   * Which APNs host the push adapter talks to (P34, `NOT-1`).
   *
   * Explicit rather than derived from `NODE_ENV`, because the two do not line
   * up: a TestFlight build is a **production**-signed app pointed at staging,
   * and an Xcode debug build is a sandbox-signed app that may well be pointed
   * at a production API. Guessing from `NODE_ENV` would send tokens to the
   * wrong host, and Apple answers that with `BadDeviceToken` — the same answer
   * a genuinely dead token gives, which the adapter prunes. So the wrong guess
   * would not merely fail to deliver; it would quietly delete every real
   * device row.
   *
   * Defaults to `production` for the same reason: a deployment that forgot the
   * variable should fail to reach *development* devices rather than prune live
   * ones.
   */
  APNS_ENVIRONMENT: z.enum(['sandbox', 'production']).default('production'),

  /**
   * Signs the one-click unsubscribe links every marketing email carries
   * (feature map §32, "marketing opt-in/unsubscribe").
   *
   * A dedicated secret rather than the Ed25519 session key: an unsubscribe link
   * lives in an inbox for years and is forwarded, so it must not be verifiable
   * with — or rotate alongside — the key that signs access tokens.
   */
  NOTIFICATION_UNSUBSCRIBE_SECRET: secret(),
} as const;

/** The ai module's provider abstraction (PDD §4). */
export const aiEnv = {
  /**
   * The provider used for a capability `ai.providers` names none for.
   *
   * `google` was added by P27 alongside its adapter. It is a *fallback*, not
   * the selection: which vendor answers which capability is `ai.providers`, a
   * config row with no default, because it is a purchasing and data-residency
   * decision rather than a deployment one.
   */
  AI_PROVIDER: z.enum(['anthropic', 'openai', 'google']),
  ANTHROPIC_API_KEY: secret().optional(),
  OPENAI_API_KEY: secret().optional(),
  /**
   * Gemini's key (P27).
   *
   * Optional like the other two, and for the reason `oauth.providers` states: a
   * provider whose secret is not deployed resolves **unavailable** rather than
   * broken, so a half-configured environment refuses with "no provider" instead
   * of a 401 from a vendor.
   */
  GOOGLE_AI_API_KEY: secret().optional(),
  /** Model ids are a central setting, not code; this is only the fallback. */
  AI_DEFAULT_MODEL: z.string().min(1),
} as const;

/** Geocoding and map tiles behind the geo module's proxy (PDD §4). */
export const mapsEnv = {
  MAPS_PROVIDER: z.enum(['google', 'mapbox']),
  GOOGLE_MAPS_API_KEY: secret().optional(),
  MAPBOX_ACCESS_TOKEN: secret().optional(),
} as const;

/** Identity verification (VER-*). */
export const verificationEnv = {
  VERIFF_BASE_URL: z.url().optional(),
  VERIFF_API_KEY: secret().optional(),
  VERIFF_SHARED_SECRET: secret().optional(),
} as const;

/**
 * App Store and Google Play billing (`PAY-1` mobile, P78 · ADR-086).
 *
 * Every value is optional and each store is **unavailable, not broken**
 * without its own: the store routes answer 503 `store_unavailable` and the
 * webhooks refuse every delivery rather than accepting an unverifiable one.
 * The Apple root certificates are public and committed
 * (`apps/api/assets/apple-roots/`); `APPLE_ROOT_CERTS_DIR` only overrides them.
 * The two key files are mounted like `PII_ENCRYPTION_KEY_PATH`, never inlined.
 */
export const storeBillingEnv = {
  APPLE_BUNDLE_ID: z.string().min(1).optional(),
  /** App Store Connect's numeric app id; production notifications are checked against it. */
  APPLE_APP_APPLE_ID: z.coerce.number().int().positive().optional(),
  APPLE_ROOT_CERTS_DIR: z.string().min(1).optional(),
  /** OCSP revocation checks on Apple's chain. Off only for tests with a generated chain. */
  APPLE_ONLINE_CHECKS: z.enum(['true', 'false']).optional(),
  /** App Store Server API credentials (subscription status on verify and restore). */
  APPLE_API_ISSUER_ID: z.string().min(1).optional(),
  APPLE_API_KEY_ID: z.string().min(1).optional(),
  APPLE_API_PRIVATE_KEY_PATH: z.string().min(1).optional(),
  GOOGLE_PLAY_PACKAGE_NAME: z.string().min(1).optional(),
  GOOGLE_PLAY_SERVICE_ACCOUNT_KEY_PATH: z.string().min(1).optional(),
  /** Pub/Sub push: the audience its OIDC token names, and the account that signs it. */
  GOOGLE_RTDN_AUDIENCE: z.string().min(1).optional(),
  GOOGLE_RTDN_SERVICE_ACCOUNT: z.email().optional(),
} as const;

/**
 * Chat extras (`SOC-2`, P71). The GIF provider's key; `messaging.gif_provider`
 * chooses the provider and an absent key resolves it unavailable, not broken.
 */
export const chatExtrasEnv = {
  GIPHY_API_KEY: secret().optional(),
} as const;

/**
 * Calls (`SOC-3`, TASK-104a · ADR-156). Prosody's `app_secret`, which signs the
 * Jitsi room tokens; `calls.jitsi` names the domain and app id, and an absent
 * secret resolves calls unavailable, not broken.
 */
export const callsEnv = {
  JITSI_APP_SECRET: secret().optional(),
} as const;

/**
 * Online and hybrid events (`EVT-8`, P49).
 *
 * TASK-002 reserved a Server-to-Server trio (account id, client id, secret) that
 * nothing read. P49 creates each meeting in the *organizer's* Zoom account, through
 * a user-level OAuth app, so the organizer is the meeting's host (PRD §12 q276):
 * the client id is the `integrations.oauth` row's and only the secret is here.
 * Replaced rather than kept, for the reason P11 replaced the unread `OIDC_*` trio.
 */
export const conferencingEnv = {
  ZOOM_OAUTH_CLIENT_SECRET: secret().optional(),
} as const;

/**
 * Design with Canva (`EVT-18`, TASK-177, PRD §12 q1269, q1286).
 *
 * The Canva Connect app's client secret, in `api-core` and nowhere else: it
 * does every token call, and the web's `/api/canva/callback` only forwards the
 * code and state. The client id is the `canva.client_id` config row. Optional:
 * absent, Design with Canva reports unavailable.
 */
export const canvaEnv = {
  CANVA_CLIENT_SECRET: secret().optional(),
} as const;

/** How a service reaches the Colyseus RPS server (PDD §9). */
export const gameClientEnv = {
  COLYSEUS_URL: z.url(),
  /**
   * The shared secret `apps/game` presents on the API's internal game routes
   * (P58, `ServiceTokenGuard`).
   *
   * Optional, and that is deliberate: until P59 there is no game server, and a
   * required value would make every developer's `.env` carry a credential for a
   * deployable that does not exist. Absent, the guard refuses **every** service
   * call rather than allowing any — a closed door, not an open one.
   */
  GAME_SERVICE_TOKEN: secret().optional(),
} as const;

/**
 * Where a CMS publish tells the consumer web to drop its cache (P90 · `CMS-1`,
 * ADR-116 §4). `api-worker` POSTs the changed cache tags to every address the
 * URL's host resolves to — a headless Service, so every web pod hears it —
 * signed with the secret (`@jeiger/contracts/cms-crypto`).
 *
 * Both optional, and absent means **no push**: a published change then reaches
 * a reader when the web's own `cacheLife` expires rather than at once. That is
 * a slower page, not a broken one, and it is what a developer machine without
 * the web app running wants. The secret is at least 32 characters because it
 * is an HMAC key, not a password.
 */
export const cmsRevalidationEnv = {
  CMS_REVALIDATE_URL: z.url({ protocol: /^https?$/u }).optional(),
  CMS_REVALIDATE_SECRET: secret().min(32).optional(),
} as const;

/**
 * Outbound webhooks (P91c · `INT-1`, ADR-120 §4). A webhook URL is typed by a
 * business, so `api-core` (when it is saved) and `api-worker` (at every
 * attempt) refuse `http`, private, loopback and link-local targets. `true`
 * lifts that for a development machine or a test receiver on `127.0.0.1`,
 * and is **ignored under `NODE_ENV=production`** whatever it says.
 */
export const webhooksEnv = {
  WEBHOOKS_ALLOW_PRIVATE_TARGETS: z.stringbool().optional(),
} as const;

/** The Colyseus server's own settings (P59 · TASK-059, ADR-067). */
export const gameServerEnv = {
  /** Reconnection window; PDD §9.2 fixes it at 300s. */
  COLYSEUS_RECONNECT_SECONDS: z.coerce.number().int().min(1),
  /**
   * Where the room reaches `api-core` — the in-cluster address, never the
   * public one: the internal routes are not on any Ingress.
   */
  API_INTERNAL_URL: z.url(),
  /**
   * The shared secret presented on `/internal/game/*`. Required here, unlike
   * `gameClientEnv`'s optional copy: a game server without it can resolve no
   * seat and read no state, so it is a deployment that can never work.
   */
  GAME_SERVICE_TOKEN: secret(),
  /**
   * How often the fleet tells the API it is alive (PDD §9.2's outage clock).
   * Operational, not a product rule — the product rule is
   * `rps.outage_grace_minutes`, which this must stay far below.
   */
  GAME_HEARTBEAT_SECONDS: z.coerce.number().int().min(1).max(300),
  /**
   * The safety poll: how often an open room re-reads its game even when nobody
   * has nudged it. Deadlines and nudges trigger reads on their own; this only
   * bounds how stale a view can get when something happened elsewhere (the
   * outage sweep, a player moving from a second device).
   */
  GAME_STATE_POLL_SECONDS: z.coerce.number().int().min(1).max(600),
} as const;

/**
 * The only values allowed to reach a browser bundle.
 *
 * Every one of these is public **by definition** — an API origin the browser
 * connects to, a CDN it loads images from, a site key a widget renders. A value
 * that would be a secret if it leaked does not belong here, because Next inlines
 * these into the client bundle at build time and bakes them into the image.
 * `apps/web/test/bundle/client-env.test.ts` asserts the converse: that nothing
 * *else* reaches the chunks.
 */
export const nextPublicEnv = {
  NEXT_PUBLIC_API_URL: z.url(),
  NEXT_PUBLIC_SITE_URL: z.url(),
  NEXT_PUBLIC_COLYSEUS_URL: z.url(),
  NEXT_PUBLIC_CDN_URL: z.url(),
  NEXT_PUBLIC_MAPS_PUBLIC_KEY: z.string().min(1).optional(),
  /**
   * Which CAPTCHA widget the registration and OTP forms render (P28).
   *
   * The *enforcing* side is `security.captcha_provider`, a config row the API
   * reads — but no endpoint exposes it, and the browser has to know which
   * script to load before it can render anything. A site key is public by
   * definition (it appears in the widget's markup), so this mirrors
   * `NEXT_PUBLIC_MAPS_PUBLIC_KEY`.
   *
   * **The two can drift**, and the failure is visible rather than silent: a
   * widget for the wrong provider produces a token the API refuses, and `none`
   * renders nothing while the API accepts the request. Confirmed with the user
   * and recorded as a PRD §12 open question — a public `/auth/config` endpoint
   * is the better long-term answer.
   */
  NEXT_PUBLIC_CAPTCHA_PROVIDER: z
    .enum(['none', 'turnstile', 'hcaptcha', 'recaptcha'])
    .default('none'),
  NEXT_PUBLIC_CAPTCHA_SITE_KEY: z.string().min(1).optional(),
} as const;

/** The only values allowed to reach the Expo bundle. */
export const expoPublicEnv = {
  EXPO_PUBLIC_API_URL: z.url(),
  EXPO_PUBLIC_SITE_URL: z.url(),
  EXPO_PUBLIC_COLYSEUS_URL: z.url(),
  EXPO_PUBLIC_CDN_URL: z.url(),
  /**
   * `'1'` only in a Metro started for Detox (P73): the app silences LogBox, whose
   * development-only toast sits over the tab bar and swallows the test's taps.
   * Absent everywhere else; a release build has no LogBox to silence.
   */
  EXPO_PUBLIC_E2E: z.enum(['0', '1']).optional(),
  /**
   * The white-label brand this build is for (TASK-107h · `MON-4`, ADR-011 §2):
   * its slug, sent as `x-jeiger-brand` on every API call, so the API answers
   * as that storefront and binds the accounts made on it (ADR-170). Absent in
   * the core's own app. The shape of contracts' `BrandIdSchema`, which this
   * package cannot import (`apps/mobile`'s env test holds the two together).
   * A storefront, not a credential (PRD §12 q1171): nothing secret.
   */
  EXPO_PUBLIC_BRAND: z
    .string()
    .min(1)
    .max(64)
    .regex(/^[a-z0-9][a-z0-9-]*$/u)
    .optional(),
} as const;

// ---------------------------------------------------------------------------
// Per-deployable schemas (PDD §16 images)
// ---------------------------------------------------------------------------

/** `api-core`. */
export const apiEnvSchema = z.object({
  ...serviceEnv,
  ...postgresEnv,
  ...cassandraEnv,
  ...redisEnv,
  ...opensearchEnv,
  ...storageEnv,
  ...mediaEnv,
  ...authEnv,
  ...paymentsEnv,
  ...messagingEnv,
  ...aiEnv,
  ...mapsEnv,
  ...verificationEnv,
  ...storeBillingEnv,
  ...chatExtrasEnv,
  ...callsEnv,
  ...conferencingEnv,
  ...canvaEnv,
  ...gameClientEnv,
  ...cmsRevalidationEnv,
  ...webhooksEnv,
});

/** `notification-worker`: no HTTP surface, no CORS. */
export const workerEnvSchema = z.object({
  ...serviceEnv,
  ...postgresEnv,
  ...cassandraEnv,
  ...redisEnv,
  ...storageEnv,
  ...paymentsEnv,
  ...messagingEnv,
  ...aiEnv,
});

/**
 * `api-worker`: `workerEnvSchema` plus the two groups its jobs actually need.
 *
 * A superset rather than a second list, because the two workers are the same
 * process shape and only their *work* differs. `api-worker` drains the
 * `AUTH-6` erasure and export queues (P12), and those two jobs are the reason
 * for both additions:
 *
 *  - `authEnv` — a GDPR export contains the subject's own address and number,
 *    so the job has to *decrypt* the `users` PII columns. That needs
 *    `PII_ENCRYPTION_KEY_PATH`, and `KeyMaterial` reads the Ed25519 pair
 *    alongside it at boot.
 *  - `opensearchEnv` — PDD §15's erasure is "across Postgres, Cassandra, search
 *    and object store", and a worker that cannot reach the search cluster
 *    cannot finish the fourth of those.
 *  - `mediaEnv` (P17) — this is the only image that *spawns* ffmpeg, because
 *    PDD §16 and the P17 prompt put video transcoding here. `api-core` has the
 *    group too, for the multipart scratch directory; `notification-worker` has
 *    neither and must not, for the reason below.
 *
 * `notification-worker` keeps `workerEnvSchema` untouched: it indexes nothing
 * and decrypts nothing, and demanding a signing key of it would be exactly the
 * "validating the wrong contract" mistake `worker-entrypoint.ts` warns about.
 */
export const apiWorkerEnvSchema = workerEnvSchema.extend({
  ...authEnv,
  ...opensearchEnv,
  ...mediaEnv,
  /* P90: the CMS revalidation push runs in this process (`CmsJobsModule`). */
  ...cmsRevalidationEnv,
  /* P91c: outbound webhook deliveries run in this process (`OutboundWebhooksJobsModule`). */
  ...webhooksEnv,
});

/**
 * `indexer`: reads the stores, writes OpenSearch, touches no money.
 *
 * `storageEnv` was added by P38, and it is a correction rather than a feature.
 * `IndexerModule` imports the `@Global()` `InfraModule`, which constructs
 * `StorageService` — so the process reads `S3_BUCKET_PRIVATE` at boot whatever
 * this schema says, and a search document carrying a media URL calls
 * `publicUrl()` and needs `CDN_BASE_URL`. Without the group the container died
 * with `Configuration key "S3_BUCKET_PRIVATE" does not exist`, which is exactly
 * the failure the header of this file describes: "a var a service needs but
 * never declares is how a container boots healthy and fails on the first
 * request" — except it did not even get that far.
 *
 * `authEnv` is there for the same reason and is the less comfortable half.
 * `IndexerModule` imports `IdentityModule` — it has to, because `ProfileModule`
 * and `BusinessModule` resolve services that reach it, and a `@Global()` module
 * absent from one composition root is what `test/composition-roots.test.ts`
 * exists to catch — and `IdentityModule` constructs `KeyMaterial` at boot, which
 * reads the Ed25519 pair and the PII encryption key. So the `indexer` process
 * cannot start without them, and the deployment therefore mounts them.
 *
 * **That is more privilege than this deployable should hold**, it is the
 * pre-existing behaviour rather than something P38 introduced (the compose file
 * has always given the indexer container these paths), and it is recorded as a
 * PRD §12 open question: the fix is `IdentityModule` not constructing key
 * material with no consumer, which is an `apps/api` change.
 *
 * Both went unnoticed until P38 because `docker-compose.apps.yml` hands every
 * API-family container `api-core`'s full environment, and the integration suite
 * and `search:reindex` both build `IndexerModule` from the developer `.env`.
 * The Helm chart is the first thing to give this process exactly its own
 * contract, and these two groups are what "exactly" turned out to mean —
 * measured by running `dist/indexer.js` with one group added at a time, not
 * guessed.
 */
export const indexerEnvSchema = z.object({
  ...serviceEnv,
  ...postgresEnv,
  ...cassandraEnv,
  ...redisEnv,
  ...opensearchEnv,
  ...storageEnv,
  ...authEnv,
});

/**
 * `colyseus` (apps/game): the room is a view, so it reaches **no** store but
 * Redis (Colyseus presence and the matchmaking driver) and nothing but the API.
 *
 * P59 removed what TASK-002 had guessed it would need — PostgreSQL, Cassandra,
 * the Ed25519 *private* key and the PII key. The truth it shows is read over
 * `/internal/game/rooms/:gameId/state`, the log is appended by the API, and a
 * room JWT is verified with the public half alone: holding the private key
 * would make the process that reports who won able to mint its own seats.
 */
export const gameEnvSchema = z.object({
  ...serviceEnv,
  ...redisEnv,
  JWT_ISSUER: authEnv.JWT_ISSUER,
  JWT_ED25519_PUBLIC_KEY_PATH: authEnv.JWT_ED25519_PUBLIC_KEY_PATH,
  JWT_ED25519_PREVIOUS_PUBLIC_KEY_PATH: authEnv.JWT_ED25519_PREVIOUS_PUBLIC_KEY_PATH,
  ...gameServerEnv,
});

/** `web-consumer`, `web-business`: server half of a Next.js app. */
export const webEnvSchema = z.object({
  ...runtimeEnv,
  ...nextPublicEnv,
  /** Server Components and Route Handlers call the API with this base URL. */
  API_INTERNAL_URL: z.url(),
  /** Signs the CSRF token on cookie-authenticated mutations. */
  CSRF_SECRET: secret(),
  OTEL_EXPORTER_OTLP_ENDPOINT: z.url(),
  OTEL_SERVICE_NAME: z.string().min(1),
});

/**
 * `web-consumer`: the shared web schema plus the mobile app-link association.
 *
 * ## What these three values are for
 *
 * `apps/web/src/app/.well-known/apple-app-site-association/route.ts` and its
 * `assetlinks.json` sibling read them, and they are served only from the
 * **consumer** origin — PDD §12's universal links are `https://jeiger.com/…`,
 * not `business.` or `admin.`. So they belong here rather than in
 * `webEnvSchema`, exactly as `NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY` belongs to
 * the business surface: "an unused-but-required value is how a wrong one
 * survives to production unnoticed".
 *
 * ## All three optional, and why that is not a loophole
 *
 * A deployment with no published mobile app is coherent, and both routes already
 * answer `200` with an empty document when these are unset — the association
 * simply does not exist, which is the truth. Making them required would mean a
 * developer running `apps/web` had to invent an Apple team id.
 *
 * They are **not** `NEXT_PUBLIC_`: both documents are produced by a Route
 * Handler on the server, and a team id in the client bundle would be a value
 * shipped to every visitor for no reason.
 *
 * What none of this prevents is the failure worth knowing about: a **wrong**
 * fingerprint or app id makes iOS and Android decline the association silently,
 * with every link opening the browser and no error anywhere. That is why
 * `infra/release/smoke.sh` checks the shape of both documents on every release
 * rather than only that the route answers.
 */
export const consumerEnvSchema = webEnvSchema.extend({
  APPLE_APP_ID: z
    .string()
    .min(1)
    .optional()
    .describe('`<teamID>.<bundleID>` — the iOS app this origin is associated with.'),
  ANDROID_PACKAGE_NAME: z
    .string()
    .min(1)
    .optional()
    .describe('The Android application id, e.g. `com.jeiger`.'),
  ANDROID_CERT_FINGERPRINTS: z
    .string()
    .min(1)
    .optional()
    .describe(
      'Comma-separated SHA-256 fingerprints of the signing certificate(s). Public by ' +
        'definition; both the upload and the Play-managed certificate are listed during a ' +
        'Play App Signing migration.',
    ),
  /*
   * P76 · `HOME-5`: "Gift this" is paid with Stripe Elements on the consumer
   * site, the second surface to render them — the move `businessEnvSchema`'s
   * header said would come. Optional for the same reason: without it the gift
   * checkout says it cannot take payments, and every other page works.
   */
  NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY: z
    .string()
    .min(1)
    .optional()
    .describe('Stripe Elements’ publishable key. Public by definition; the secret is the API’s.'),
  /*
   * TASK-104b · `SOC-3`: the deployment's Jitsi Meet origin, which the call
   * screen frames (ADR-156). Read by `proxy.ts` at request time to name it in
   * `frame-src` and `Permissions-Policy` — a header cannot wait for a config
   * row. Optional: unset, calls on this site join with no camera or
   * microphone, so set it to `https://` + `calls.jitsi.domain` when calls go on.
   */
  CALLS_JITSI_ORIGIN: z
    .url({ protocol: /^https$/u })
    .optional()
    .describe('`https://` + `calls.jitsi.domain`: the origin the call screen frames.'),
  /*
   * P90b · `CMS-1` (ADR-116 §4): what `POST /api/revalidate` verifies the
   * API's signed cache-tag push with — the same value as `api-worker`'s
   * `CMS_REVALIDATE_SECRET`. Only the consumer site renders CMS content, so
   * only it receives the push. Optional, and **unset refuses every push**
   * rather than accepting unsigned ones: a published change then reaches
   * readers when the reads' `cacheLife` runs out, which is the shipped state.
   */
  CMS_REVALIDATE_SECRET: secret()
    .min(32)
    .optional()
    .describe('HMAC key for the CMS revalidation push; must equal api-worker’s.'),
  /*
   * TASK-252 · q1480: the business dashboard's origin, which `/for-business`
   * links to for sign-up and sign-in. Read by a Server Component at request
   * time, so not `NEXT_PUBLIC_` and no build argument; the chart derives it
   * from `hosts.business`. Optional: unset, the two dashboard links are left
   * out and Add a business remains.
   */
  BUSINESS_SITE_URL: z
    .url({ protocol: /^https?$/u })
    .optional()
    .describe('`https://` + `hosts.business`: where a merchant signs up.'),
});

/**
 * `web-business`: the consumer app's schema plus the Stripe publishable key.
 *
 * ## Why it is not in `nextPublicEnv`
 *
 * `PAY-1`'s web half is the business dashboard's billing screen (`PLAN-1`,
 * `PLAN-3`); since P76 the consumer site's gift checkout renders Elements too,
 * and `consumerEnvSchema` carries the same optional key. A value in `nextPublicEnv` is required by
 * `apps/web` and `apps/admin` as well, and an unused-but-required variable is
 * how a wrong one survives to production unnoticed — the argument
 * `adminEnvSchema` makes for omitting three values it has no use for. It moves
 * up when a second surface needs it.
 *
 * ## Why it is public, and optional
 *
 * A publishable key is public by definition: it appears in the markup Stripe's
 * own script renders, and it can do nothing but tokenise a card against an
 * account that has already been told to expect it. The secret half is
 * `STRIPE_SECRET_KEY`, which is `apps/api`'s and never leaves it.
 *
 * Optional because a deployment without it is a coherent one — the dashboard's
 * other fifteen screens work, and the billing screen says the card form is not
 * configured rather than rendering a widget that cannot submit. Requiring it
 * would make a local developer supply a Stripe key to edit opening hours.
 */
export const businessEnvSchema = webEnvSchema.extend({
  NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY: z
    .string()
    .min(1)
    .optional()
    .describe('Stripe Elements’ publishable key. Public by definition; the secret is the API’s.'),
  /*
   * TASK-336: the consumer site's origin, which the organization console
   * links to for the public brand page. `BUSINESS_SITE_URL`'s mirror: read by
   * a Server Component at request time, so not `NEXT_PUBLIC_` and no build
   * argument; the chart derives it from `hosts.consumer`. Optional: unset, the
   * console leaves the link out.
   */
  CONSUMER_SITE_URL: z
    .url({ protocol: /^https?$/u })
    .optional()
    .describe('`https://` + `hosts.consumer`: where the public brand page is.'),
});

/**
 * `web-admin`: the consumer app's schema plus one value only the console has.
 *
 * ## The allow-list is optional, and empty means no restriction
 *
 * A deployment that has not configured one must not lock itself out, and an
 * allow-list that silently matched nothing would do exactly that. Empty is
 * therefore "every address", and the entries are CIDRs so a range can be given
 * without listing it.
 *
 * It is **not** an authorisation. Network position proves nothing about who is
 * asking, and every route the console calls is gated again by `@AdminOnly()`
 * and `@RequiresPermission()` at the API. This narrows who may reach the
 * surface at all — feature map §38's "security" row — and nothing more.
 *
 * Server-only, deliberately: a `NEXT_PUBLIC_` allow-list would be a list of the
 * operator's office ranges published to every visitor.
 */
export const adminEnvSchema = webEnvSchema
  /*
   * Values the console has no use for, or no need of.
   *
   * It opens no game socket and draws no map. Requiring those would make a
   * deployment supply URLs nobody reads, and an unused-but-required value is
   * how a wrong one survives to production unnoticed. The CDN is **optional**
   * rather than required: `next.config.ts` still declares no `remotePatterns`
   * (no `next/image` of user media), but the moderation queue and the
   * verification compare view draw signed storage URLs with `<img>`, so an
   * enforced CSP's `img-src` needs the origin (PRD §12 q447, TASK-109a).
   * Unset, the console loads no remote image at all.
   *
   * The CAPTCHA pair stays: `security.captcha_required_on` is a config row, so
   * whether staff sign-in needs a widget is an administrator's decision rather
   * than this schema's. It defaults to `none` and costs nothing unset.
   */
  .omit({
    NEXT_PUBLIC_CDN_URL: true,
    NEXT_PUBLIC_COLYSEUS_URL: true,
    NEXT_PUBLIC_MAPS_PUBLIC_KEY: true,
  })
  .extend({
    NEXT_PUBLIC_CDN_URL: z.url().optional(),
    ADMIN_IP_ALLOWLIST: z
      .string()
      .optional()
      .describe('Comma-separated CIDRs. Empty or unset means no restriction.'),
  });

/** `apps/mobile` (Expo). Tokens live in secure storage, never in env. */
export const mobileEnvSchema = z.object({
  ...runtimeEnv,
  ...expoPublicEnv,
});

/** Every deployable's schema, keyed by the name used in infra and CI. */
export const ENV_SCHEMAS = {
  'api-core': apiEnvSchema,
  'api-worker': apiWorkerEnvSchema,
  'notification-worker': workerEnvSchema,
  indexer: indexerEnvSchema,
  colyseus: gameEnvSchema,
  'web-consumer': consumerEnvSchema,
  'web-business': businessEnvSchema,
  'web-admin': adminEnvSchema,
  mobile: mobileEnvSchema,
} as const;

export type Deployable = keyof typeof ENV_SCHEMAS;

export type ApiEnv = z.infer<typeof apiEnvSchema>;
export type WorkerEnv = z.infer<typeof workerEnvSchema>;
export type ApiWorkerEnv = z.infer<typeof apiWorkerEnvSchema>;
export type IndexerEnv = z.infer<typeof indexerEnvSchema>;
export type GameEnv = z.infer<typeof gameEnvSchema>;
export type WebEnv = z.infer<typeof webEnvSchema>;
export type ConsumerEnv = z.infer<typeof consumerEnvSchema>;
export type BusinessEnv = z.infer<typeof businessEnvSchema>;
export type AdminEnv = z.infer<typeof adminEnvSchema>;
export type MobileEnv = z.infer<typeof mobileEnvSchema>;
