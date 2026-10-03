/**
 * The integration provider registry (P91c · `INT-1`; feature map §36 row 1;
 * ADR-120).
 *
 * §36 names the third parties JEIGER talks to and, for each, "keys, rate
 * limits, provider priority, webhooks (retries, logs), error logs". This file
 * is the **catalogue** of those providers — the only place a provider key
 * exists — and the pure rule that turns a subsystem's own choice plus the
 * administrator's priorities into the order it tries them.
 *
 * ## What a row decides, and what it does not
 *
 * `integration_providers` holds the **editable half** of a provider: whether it
 * may be used at all (`enabled`), whether it is a failover candidate and in
 * which order (`priority`), a per-minute ceiling, and — for a provider whose
 * secret is not an environment value — the sealed credential. The *choice* of a
 * primary stays where it always was (`notification.email_provider_order`,
 * `geo.geocoder_provider`, `ai.providers`, `security.captcha_provider`), so a
 * fresh install behaves exactly as it did before P91c: every row is seeded
 * `enabled` with **no priority**, and a provider without a priority is never
 * tried by failover.
 *
 * ## Failover is a written decision
 *
 * `ai.providers`' header says there is no AI fallback "deliberately": which
 * company sees a user's text is a data-residency decision, and an outage must
 * not remake it at three in the morning. A priority on a row is exactly that
 * decision written down in advance, so failover exists only where an
 * administrator put a secondary in writing — and only for the kinds in
 * {@link INTEGRATION_FAILOVER_KINDS}. CAPTCHA is not one: a token is minted by
 * the widget of one vendor and no other vendor can verify it (PRD §12 q767).
 *
 * ## Only named vendors
 *
 * §36 names families ("POS", "CRM", "reservation & ordering providers",
 * "analytics/BI", "RTC", "CDN") without naming a vendor, and this catalogue
 * does not invent one: such a family is in {@link INTEGRATION_KINDS} with no
 * provider, which is what the console shows (q766). **RTC is the exception
 * TASK-104a made**: `SOC-3`'s prompt asked for a provider abstraction over the
 * current options, so `rtc` names the three relay-credential issuers
 * `calls.rtc_provider` chooses between (ADR-155, PRD §12 q1060).
 */

import { z } from 'zod';

import { AiCapabilitySchema } from './ai.js';
import { IsoDateTimeSchema } from './primitives.js';

/** Every family feature map §36 row 1 names, in its order, plus the calendar P49 shipped. */
export const INTEGRATION_KINDS = [
  'geocoder',
  'search',
  'payments',
  'app_billing',
  'sms',
  'email',
  'push',
  'ai',
  'pos',
  'crm',
  'automation',
  'video_meetings',
  'calendar',
  'reservations',
  'marketing',
  'captcha',
  'identity_verification',
  'gif',
  'rtc',
  'analytics',
  'storage',
  'cdn',
  'game_server',
] as const;
export type IntegrationKind = (typeof INTEGRATION_KINDS)[number];
export const IntegrationKindSchema = z.enum(INTEGRATION_KINDS);

/**
 * The kinds whose subsystem reads a failover order. Each has a registry that
 * can try a second adapter with the same input and get an interchangeable
 * answer: a message is a message, a coordinate a coordinate, a completion a
 * completion. Not CAPTCHA (a token is bound to one vendor's widget) and not
 * AI's `embed` (a vector from another model is not comparable with the index —
 * `AI_FAILOVER_CAPABILITIES` below).
 */
export const INTEGRATION_FAILOVER_KINDS = ['email', 'geocoder', 'ai'] as const;
export type IntegrationFailoverKind = (typeof INTEGRATION_FAILOVER_KINDS)[number];

/** AI capabilities whose answer from a second vendor is interchangeable. Never `embed`. */
export const AI_FAILOVER_CAPABILITIES = ['chat', 'vision', 'transcribe', 'speak'] as const;

/**
 * Where a provider's secret lives.
 *
 * - `environment` — a deployment value (the CLAUDE.md rule for every secret an
 *   adapter already reads); the row can never hold it, and the console shows
 *   only whether it is deployed.
 * - `vault` — sealed on the row through identity's `CREDENTIAL_VAULT`, for a
 *   named vendor no environment variable exists for.
 * - `none` — the vendor needs no secret (Nominatim).
 */
export const INTEGRATION_SECRET_SOURCES = ['environment', 'vault', 'none'] as const;
export type IntegrationSecretSource = (typeof INTEGRATION_SECRET_SOURCES)[number];

/** The email adapters `EMAIL_PROVIDER` and `notification.email_provider_order` name. */
export const EMAIL_PROVIDER_NAMES = ['smtp', 'sendgrid', 'brevo'] as const;

export interface IntegrationProviderDefinition {
  /** `<kind>.<name>` — unique across the catalogue, and the row's primary key. */
  readonly key: string;
  readonly kind: IntegrationKind;
  /** The subsystem's own name for its adapter (`sendgrid`, `google`, `turnstile`). */
  readonly name: string;
  readonly label: string;
  readonly secretSource: IntegrationSecretSource;
  /** The environment variables that must all be deployed; empty unless `environment`. */
  readonly secretEnv: readonly string[];
  readonly source: string;
}

function provider(
  kind: IntegrationKind,
  name: string,
  label: string,
  secretSource: IntegrationSecretSource,
  secretEnv: readonly string[],
  source: string,
): IntegrationProviderDefinition {
  return { key: `${kind}.${name}`, kind, name, label, secretSource, secretEnv, source };
}

const ROW = 'Feature map §36 row 1';

/** Every provider JEIGER knows about. Adding one: an entry here, then `db:seed`. */
export const INTEGRATION_PROVIDERS = [
  provider(
    'geocoder',
    'google',
    'Google Maps',
    'environment',
    ['GOOGLE_MAPS_API_KEY'],
    `${ROW} ("Maps/geocoding"); P39`,
  ),
  provider(
    'geocoder',
    'mapbox',
    'Mapbox',
    'environment',
    ['MAPBOX_ACCESS_TOKEN'],
    `${ROW} ("Maps/geocoding"); P39`,
  ),
  provider(
    'geocoder',
    'nominatim',
    'Nominatim (OpenStreetMap)',
    'none',
    [],
    `${ROW} ("Maps/geocoding"); P39`,
  ),
  provider(
    'search',
    'opensearch',
    'OpenSearch',
    'environment',
    ['OPENSEARCH_PASSWORD'],
    `${ROW} ("Elasticsearch/OpenSearch")`,
  ),
  provider(
    'payments',
    'stripe',
    'Stripe',
    'environment',
    ['STRIPE_SECRET_KEY', 'STRIPE_WEBHOOK_SECRET'],
    `${ROW} ("Stripe")`,
  ),
  provider(
    'app_billing',
    'apple',
    'Apple App Store',
    'environment',
    ['APPLE_API_PRIVATE_KEY_PATH'],
    `${ROW} ("Apple/Google billing"); P78`,
  ),
  provider(
    'app_billing',
    'google_play',
    'Google Play',
    'environment',
    ['GOOGLE_PLAY_SERVICE_ACCOUNT_KEY_PATH'],
    `${ROW} ("Apple/Google billing"); P78`,
  ),
  provider(
    'sms',
    'twilio',
    'Twilio (SMS and voice)',
    'environment',
    ['TWILIO_ACCOUNT_SID', 'TWILIO_AUTH_TOKEN'],
    `${ROW} ("Twilio (SMS/voice)")`,
  ),
  provider(
    'email',
    'sendgrid',
    'SendGrid',
    'environment',
    ['SENDGRID_API_KEY'],
    `${ROW} ("SendGrid/Brevo"); P09`,
  ),
  provider(
    'email',
    'brevo',
    'Brevo',
    'environment',
    ['BREVO_API_KEY'],
    `${ROW} ("SendGrid/Brevo"); P09`,
  ),
  provider('email', 'smtp', 'SMTP relay', 'environment', ['SMTP_URL'], 'P09 (`EMAIL_PROVIDER`)'),
  provider(
    'push',
    'fcm',
    'Firebase Cloud Messaging',
    'environment',
    ['FCM_PROJECT_ID', 'FCM_SERVICE_ACCOUNT_PATH'],
    `${ROW} ("FCM/APNs")`,
  ),
  provider(
    'push',
    'apns',
    'Apple Push Notification service',
    'environment',
    ['APNS_TEAM_ID', 'APNS_KEY_ID', 'APNS_PRIVATE_KEY_PATH'],
    `${ROW} ("FCM/APNs")`,
  ),
  provider(
    'ai',
    'openai',
    'OpenAI',
    'environment',
    ['OPENAI_API_KEY'],
    `${ROW} ("LLM / vision / STT / TTS providers"); P34`,
  ),
  provider(
    'ai',
    'anthropic',
    'Anthropic',
    'environment',
    ['ANTHROPIC_API_KEY'],
    `${ROW} ("LLM / vision / STT / TTS providers"); P34`,
  ),
  provider(
    'ai',
    'google',
    'Google AI',
    'environment',
    ['GOOGLE_AI_API_KEY'],
    `${ROW} ("LLM / vision / STT / TTS providers"); P34`,
  ),
  provider('automation', 'zapier', 'Zapier', 'vault', [], `${ROW} ("Zapier")`),
  provider(
    'video_meetings',
    'zoom',
    'Zoom',
    'environment',
    ['ZOOM_OAUTH_CLIENT_SECRET'],
    `${ROW} ("Zoom"); P49 (\`integrations.oauth\`)`,
  ),
  provider(
    'calendar',
    'google_calendar',
    'Google Calendar',
    'environment',
    ['GOOGLE_CALENDAR_OAUTH_CLIENT_SECRET'],
    'Feature map §11 ("Google Calendar"); P49',
  ),
  provider('marketing', 'mailchimp', 'Mailchimp', 'vault', [], `${ROW} ("Mailchimp")`),
  provider(
    'captcha',
    'turnstile',
    'Cloudflare Turnstile',
    'environment',
    ['CAPTCHA_SECRET_KEY'],
    `${ROW} ("CAPTCHA"); P11`,
  ),
  provider(
    'captcha',
    'hcaptcha',
    'hCaptcha',
    'environment',
    ['CAPTCHA_SECRET_KEY'],
    `${ROW} ("CAPTCHA"); P11`,
  ),
  provider(
    'captcha',
    'recaptcha',
    'Google reCAPTCHA',
    'environment',
    ['CAPTCHA_SECRET_KEY'],
    `${ROW} ("CAPTCHA"); P11`,
  ),
  provider(
    'identity_verification',
    'veriff',
    'Veriff',
    'environment',
    ['VERIFF_API_KEY', 'VERIFF_SHARED_SECRET'],
    `${ROW} ("Veriff"); P70`,
  ),
  provider(
    'gif',
    'giphy',
    'GIPHY',
    'environment',
    ['GIPHY_API_KEY'],
    `${ROW} ("GIF provider"); P71`,
  ),
  /*
   * TASK-104a · `SOC-3`. Relay credentials for calls, chosen by
   * `calls.rtc_provider`. `rtc.twilio` names the SMS adapter's account pair:
   * Network Traversal tokens are minted on the same account.
   */
  provider(
    'rtc',
    'turn',
    'Own TURN server (TURN REST shared secret)',
    'environment',
    ['TURN_SHARED_SECRET'],
    `${ROW} ("RTC"); feature map §19 ("RTC provider"); TASK-104a`,
  ),
  provider(
    'rtc',
    'cloudflare',
    'Cloudflare Realtime TURN',
    'environment',
    ['CLOUDFLARE_TURN_KEY_ID', 'CLOUDFLARE_TURN_API_TOKEN'],
    `${ROW} ("RTC"); feature map §19 ("RTC provider"); TASK-104a`,
  ),
  provider(
    'rtc',
    'twilio',
    'Twilio Network Traversal',
    'environment',
    ['TWILIO_ACCOUNT_SID', 'TWILIO_AUTH_TOKEN'],
    `${ROW} ("RTC"); feature map §19 ("RTC provider"); TASK-104a`,
  ),
  provider(
    'storage',
    's3',
    'S3-compatible object storage',
    'environment',
    ['S3_SECRET_ACCESS_KEY'],
    `${ROW} ("S3/object storage")`,
  ),
  provider(
    'game_server',
    'colyseus',
    'Colyseus game server',
    'environment',
    ['GAME_SERVICE_TOKEN'],
    `${ROW} ("Colyseus game server"); P59`,
  ),
] as const satisfies readonly IntegrationProviderDefinition[];

export type IntegrationProviderKey = (typeof INTEGRATION_PROVIDERS)[number]['key'];
/** Every provider key — the list behind `integration_providers`' and `integration_errors`' CHECKs. */
export const INTEGRATION_PROVIDER_KEYS: readonly IntegrationProviderKey[] =
  INTEGRATION_PROVIDERS.map((entry) => entry.key);
export const IntegrationProviderKeySchema = z.enum(
  INTEGRATION_PROVIDER_KEYS as unknown as readonly [
    IntegrationProviderKey,
    ...IntegrationProviderKey[],
  ],
);

const byKey = new Map<string, IntegrationProviderDefinition>(
  INTEGRATION_PROVIDERS.map((entry) => [entry.key, entry]),
);

export function integrationProviderDefinition(
  key: string,
): IntegrationProviderDefinition | undefined {
  return byKey.get(key);
}

/** The catalogue key for a subsystem's adapter name, or `undefined` if none is catalogued. */
export function integrationProviderKeyOf(
  kind: IntegrationKind,
  name: string,
): IntegrationProviderKey | undefined {
  const key = `${kind}.${name}`;
  return byKey.has(key) ? (key as IntegrationProviderKey) : undefined;
}

export function isFailoverKind(kind: IntegrationKind): kind is IntegrationFailoverKind {
  return (INTEGRATION_FAILOVER_KINDS as readonly string[]).includes(kind);
}

/** The editable facts about one provider the failover order is computed from. */
export interface IntegrationProviderState {
  readonly key: string;
  readonly enabled: boolean;
  /** `null` = not a failover candidate. Lower is tried first. */
  readonly priority: number | null;
}

/**
 * The order a subsystem tries a kind's providers in.
 *
 * `primaries` is the subsystem's own choice, in its own order
 * (`notification.email_provider_order`, or the one `geo.geocoder_provider` /
 * `ai.providers` names). They come first, minus any an administrator
 * **disabled**. Then every enabled provider **with a priority** that is not
 * already listed, lowest priority first and the key breaking ties, so the
 * order is total. A provider with no row is treated as enabled with no
 * priority — the seeded state — so a missing seed changes nothing.
 *
 * A kind outside {@link INTEGRATION_FAILOVER_KINDS} gets its primaries alone.
 */
export function integrationFailoverOrder(
  kind: IntegrationKind,
  primaries: readonly string[],
  states: readonly IntegrationProviderState[],
): string[] {
  const stateOf = new Map(states.map((state) => [state.key, state]));
  const enabled = (key: string): boolean => stateOf.get(key)?.enabled ?? true;

  const order: string[] = [];
  for (const key of primaries) {
    if (enabled(key) && !order.includes(key)) order.push(key);
  }
  if (!isFailoverKind(kind)) return order;

  const prefix = `${kind}.`;
  const secondaries = states
    .filter(
      (state) =>
        state.key.startsWith(prefix) &&
        state.enabled &&
        state.priority !== null &&
        !order.includes(state.key),
    )
    .toSorted((a, b) =>
      a.priority === b.priority
        ? a.key.localeCompare(b.key)
        : (a.priority ?? 0) - (b.priority ?? 0),
    );
  return [...order, ...secondaries.map((state) => state.key)];
}

/* ------------------------------------------------------------------ wire */

/**
 * A provider's settings. Only AI reads any: a failover vendor needs a model of
 * its own for each capability it may answer, because `ai.models` and a
 * prompt's pinned model name the primary's (q768). A capability with no model
 * here is one this vendor is never failed over to.
 */
export const IntegrationProviderSettingsSchema = z.strictObject({
  models: z.partialRecord(AiCapabilitySchema, z.string().trim().min(1).max(200)).optional(),
});
export type IntegrationProviderSettings = z.infer<typeof IntegrationProviderSettingsSchema>;

export const INTEGRATION_PRIORITY_MAX = 1_000;
export const INTEGRATION_RATE_LIMIT_MAX = 1_000_000;

export const IntegrationProviderSchema = z.strictObject({
  key: IntegrationProviderKeySchema,
  kind: IntegrationKindSchema,
  name: z.string(),
  label: z.string(),
  secretSource: z.enum(INTEGRATION_SECRET_SOURCES),
  /** Names only — never a value. */
  secretEnv: z.array(z.string()),
  /** Whether the kind reads a failover order at all. */
  failover: z.boolean(),
  enabled: z.boolean(),
  priority: z.int().min(1).max(INTEGRATION_PRIORITY_MAX).nullable(),
  rateLimitPerMinute: z.int().min(1).max(INTEGRATION_RATE_LIMIT_MAX).nullable(),
  settings: IntegrationProviderSettingsSchema,
  /** Every secret this provider needs is deployed (environment) or stored (vault). */
  configured: z.boolean(),
  /** A vault credential is stored. Always `false` for the other two sources. */
  hasCredential: z.boolean(),
  updatedAt: IsoDateTimeSchema.nullable(),
});
export type IntegrationProvider = z.infer<typeof IntegrationProviderSchema>;

/** `GET /admin/integrations/providers` — every catalogued provider, in catalogue order. */
export const IntegrationProviderListSchema = z.array(IntegrationProviderSchema);

/** One provider failure — a code, never the vendor's message (it can carry a recipient or a prompt). */
export const IntegrationErrorSchema = z.strictObject({
  id: z.string(),
  provider: IntegrationProviderKeySchema,
  kind: IntegrationKindSchema,
  operation: z.string(),
  code: z.string(),
  occurredAt: IsoDateTimeSchema,
});
export type IntegrationError = z.infer<typeof IntegrationErrorSchema>;

/** `GET /admin/integrations/errors` — newest first; `nextCursor` pages further back. */
export const IntegrationErrorPageSchema = z.strictObject({
  items: z.array(IntegrationErrorSchema),
  nextCursor: z.string().nullable(),
});
export type IntegrationErrorPage = z.infer<typeof IntegrationErrorPageSchema>;

/** A short machine code: what the error log stores instead of a message. */
export const IntegrationErrorCodeSchema = z.string().regex(/^[a-z0-9_]{1,64}$/u);
