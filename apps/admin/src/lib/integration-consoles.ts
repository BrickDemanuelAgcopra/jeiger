/**
 * Integrations (feature map §36 row 1, §40 Integrations; `INT-1`; P91d ·
 * TASK-091d; ADR-120) — the vocabulary every Integrations screen shares.
 *
 * **Pure, and not `server-only`**, so `test/unit/integration-consoles.test.ts`
 * can hold it to the contracts catalogue in both directions (P85e).
 *
 * ## Seven of §40's nine children are one list, filtered
 *
 * P91c's API answers one providers list. §40 names Maps, Payments,
 * Email/SMS/Push, AI Providers, POS/CRM, Zoom and Game Server; each is the
 * providers of some {@link IntegrationKind}s, so each is a row of
 * {@link PROVIDER_CONSOLES} and one component draws them all (the P89c "one
 * table" rule). A kind no child names is drawn on the section's own page
 * ({@link OTHER_KINDS}), so every catalogued provider has exactly one home —
 * which the test asserts rather than trusts.
 *
 * POS/CRM is a real node with no provider: §36 names the families and no
 * vendor, and the catalogue refuses to invent one (PRD §12 q766). The screen
 * says so rather than drawing an empty table that reads as "none configured".
 *
 * ## A control is drawn only where the service would accept it
 *
 * {@link providerControls} restates `IntegrationAdminService`'s three refusals
 * as what to draw — a priority only on a kind that reads a failover order
 * (`failover_unsupported`), a model only for an AI capability the vendor
 * offers and that may fail over at all (`not_ai`, `unsupported`, never
 * `embed`), a credential only where the secret is sealed on the row
 * (`secret_is_environment`) — so the console never offers a field that 422s
 * (P81b). The test sweeps every catalogued provider against the same rules.
 *
 * ## Where the primary is chosen
 *
 * A row decides whether a provider may be used and whether it is a *failover*
 * candidate; the *primary* is still the subsystem's own config key, and each
 * already has a home. {@link PROVIDER_CONSOLES} names the key and the page
 * that edits it, so this console explains the choice instead of becoming a
 * second editor for it (P85e: one rule, one home). `geo.geocoder_provider` had
 * no screen of its own, so Maps is its home.
 */

import {
  AI_FAILOVER_CAPABILITIES,
  INTEGRATION_KINDS,
  INTEGRATION_PRIORITY_MAX,
  INTEGRATION_PROVIDERS,
  INTEGRATION_RATE_LIMIT_MAX,
  PROVIDER_CAPABILITIES,
  isFailoverKind,
  type AiCapability,
  type AiProviderName,
  type FieldError,
  type IntegrationKind,
  type IntegrationProvider,
} from '@jeiger/contracts';

/** Where a subsystem's primary provider is chosen. */
export interface PrimaryChoice {
  readonly key: string;
  /** The console page that edits the key; `null` when it is edited on this very screen. */
  readonly editedAt: string | null;
}

export interface ProviderConsole {
  /** Exactly the §40 label, so the nav test can match it. */
  readonly label: string;
  readonly kinds: readonly IntegrationKind[];
  readonly description: string;
  readonly primaries: readonly PrimaryChoice[];
  /** Config keys this screen is the home of, drawn in `SettingsScreen`. */
  readonly keys: readonly string[];
  /** Set when the kinds have no catalogued vendor — the open question that says why. */
  readonly question?: string;
}

/**
 * §40 Integrations' provider children, keyed by the nav slug.
 *
 * `satisfies` keeps the slugs literal, so the route files name a row that
 * exists and the test can compare these keys with `nav.ts`.
 */
export const PROVIDER_CONSOLES = {
  maps: {
    label: 'Maps',
    kinds: ['geocoder'],
    description:
      'The geocoders that turn an address into a coordinate. The primary is geo.geocoder_provider; a geocoder with a priority is tried when the primary fails.',
    primaries: [{ key: 'geo.geocoder_provider', editedAt: null }],
    keys: ['geo.geocoder_provider'],
  },
  payments: {
    label: 'Payments',
    kinds: ['payments', 'app_billing'],
    description:
      'Stripe for everything JEIGER charges, and the two stores for what a phone buys. None of these fails over: a charge is made where the card or the store account is.',
    primaries: [],
    keys: [],
  },
  'email-sms-push': {
    label: 'Email/SMS/Push',
    kinds: ['email', 'sms', 'push'],
    description:
      'The delivery vendors behind every notification. Email tries notification.email_provider_order first, then any provider given a priority here.',
    primaries: [{ key: 'notification.email_provider_order', editedAt: '/notifications/email' }],
    keys: [],
  },
  'ai-providers': {
    label: 'AI Providers',
    kinds: ['ai'],
    description:
      'Which AI vendors may be called, and which may answer when the primary fails. A failover vendor needs its own model per capability, and an embedding is never failed over.',
    primaries: [{ key: 'ai.providers', editedAt: '/ai/models-prompts' }],
    keys: [],
  },
  'pos-crm': {
    label: 'POS/CRM',
    kinds: ['pos', 'crm'],
    description:
      'Point-of-sale and CRM connectors. Feature map §36 names the families and no vendor, so nothing is catalogued and there is nothing to configure yet.',
    primaries: [],
    keys: [],
    question: 'PRD §12 q766',
  },
  zoom: {
    label: 'Zoom',
    kinds: ['video_meetings'],
    description:
      'The meeting links an online event carries. Its credentials are deployment values; the switch and ceiling are here.',
    primaries: [],
    keys: [],
  },
  'game-server': {
    label: 'Game Server',
    kinds: ['game_server'],
    description:
      'The Colyseus deployment that shows an RPS match. It is a view over the API, never the result — see Games for the rules it plays.',
    primaries: [],
    keys: [],
  },
} as const satisfies Readonly<Record<string, ProviderConsole>>;

export type ProviderConsoleSlug = keyof typeof PROVIDER_CONSOLES;

export const PROVIDER_CONSOLE_SLUGS = Object.keys(PROVIDER_CONSOLES) as ProviderConsoleSlug[];

/** Every kind the section's own page lists, because no child names it. In catalogue order. */
export const OTHER_KINDS: readonly IntegrationKind[] = INTEGRATION_KINDS.filter(
  (kind) =>
    !Object.values(PROVIDER_CONSOLES).some((entry) =>
      (entry.kinds as readonly IntegrationKind[]).includes(kind),
    ),
);

/** The primary choices drawn on the section page, for the kinds it lists. */
export const OTHER_PRIMARIES: readonly PrimaryChoice[] = [
  { key: 'security.captcha_provider', editedAt: '/system/security' },
];

/** Kinds that have at least one catalogued provider, for a screen that must not draw an empty group. */
export function kindsWithProviders(kinds: readonly IntegrationKind[]): IntegrationKind[] {
  return kinds.filter((kind) => INTEGRATION_PROVIDERS.some((entry) => entry.kind === kind));
}

/** A kind as a heading. `app_billing` reads badly on a screen. */
export const KIND_LABEL: Readonly<Record<IntegrationKind, string>> = {
  geocoder: 'Geocoding',
  search: 'Search',
  payments: 'Payments',
  app_billing: 'App store billing',
  sms: 'SMS and voice',
  email: 'Email',
  push: 'Push',
  ai: 'AI',
  pos: 'Point of sale',
  crm: 'CRM',
  automation: 'Automation',
  video_meetings: 'Video meetings',
  calendar: 'Calendar',
  reservations: 'Reservations and ordering',
  marketing: 'Marketing',
  captcha: 'CAPTCHA',
  identity_verification: 'Identity verification',
  gif: 'GIFs',
  rtc: 'Real-time communication',
  analytics: 'Analytics and BI',
  storage: 'Object storage',
  cdn: 'CDN',
  game_server: 'Game server',
};

/* ------------------------------------------------------------ controls */

export interface ProviderControls {
  /** `priority` — only a kind that reads a failover order. */
  readonly priority: boolean;
  /** `settings.models.<capability>` — only AI, only what the vendor offers, never `embed`. */
  readonly models: readonly AiCapability[];
  /** `PUT|DELETE …/credential` — only a provider whose secret is sealed on the row. */
  readonly credential: boolean;
}

export function providerControls(
  provider: Pick<IntegrationProvider, 'kind' | 'name' | 'secretSource'>,
): ProviderControls {
  const offered =
    provider.kind === 'ai' && provider.name in PROVIDER_CAPABILITIES
      ? PROVIDER_CAPABILITIES[provider.name as AiProviderName]
      : [];
  return {
    priority: isFailoverKind(provider.kind),
    models: AI_FAILOVER_CAPABILITIES.filter((capability) => offered.includes(capability)),
    credential: provider.secretSource === 'vault',
  };
}

/** One sentence about where a provider's secret lives, and whether it is there. */
export function secretSentence(provider: {
  readonly secretSource: IntegrationProvider['secretSource'];
  readonly secretEnv: readonly string[];
  readonly configured: boolean;
  readonly hasCredential: boolean;
}): string {
  switch (provider.secretSource) {
    case 'none':
      return 'Needs no secret.';
    case 'vault':
      return provider.hasCredential
        ? 'A credential is stored, sealed. It is never shown again.'
        : 'No credential is stored, so it cannot be used.';
    case 'environment':
      return provider.configured
        ? `Deployment secret ${provider.secretEnv.join(', ')} is deployed.`
        : `Deployment secret ${provider.secretEnv.join(', ')} is not deployed, so it cannot be used.`;
  }
}

/* ------------------------------------------------------------ the form */

/** What `PATCH /admin/integrations/providers/:key` is sent. */
export interface ProviderUpdateBody {
  readonly enabled: boolean;
  readonly rateLimitPerMinute: number | null;
  readonly priority?: number | null;
  readonly settings?: { readonly models: Partial<Record<AiCapability, string>> };
}

export type ProviderUpdateRead =
  | { readonly ok: true; readonly body: ProviderUpdateBody }
  | { readonly ok: false; readonly fieldErrors: readonly FieldError[] };

/**
 * The provider form, read.
 *
 * Only the fields {@link providerControls} draws are sent: a priority on a
 * kind that never fails over would 422, and a `settings` on a non-AI provider
 * would too. A blank number is `null` (no priority, no ceiling), never zero.
 * `enabled` is always sent, because an unticked checkbox sends nothing and the
 * form always draws it. The paths are the API's own, so an error it returns
 * lands on the same control.
 */
export function readProviderForm(
  form: FormData,
  provider: Pick<IntegrationProvider, 'kind' | 'name' | 'secretSource'>,
): ProviderUpdateRead {
  const controls = providerControls(provider);
  const errors: FieldError[] = [];

  const rate = optionalInt(form, 'rateLimitPerMinute', 1, INTEGRATION_RATE_LIMIT_MAX, errors);
  const priority = controls.priority
    ? optionalInt(form, 'priority', 1, INTEGRATION_PRIORITY_MAX, errors)
    : undefined;

  const models: Partial<Record<AiCapability, string>> = {};
  for (const capability of controls.models) {
    const value = textOf(form, `models.${capability}`);
    if (value === undefined) continue;
    if (value.length > 200) {
      errors.push({
        path: `settings.models.${capability}`,
        code: 'too_big',
        message: 'A model id is at most 200 characters.',
      });
      continue;
    }
    models[capability] = value;
  }

  if (errors.length > 0) return { ok: false, fieldErrors: errors };
  return {
    ok: true,
    body: {
      enabled: form.get('enabled') === 'on',
      rateLimitPerMinute: rate ?? null,
      ...(controls.priority ? { priority: priority ?? null } : {}),
      ...(provider.kind === 'ai' ? { settings: { models } } : {}),
    },
  };
}

function optionalInt(
  form: FormData,
  name: string,
  min: number,
  max: number,
  errors: FieldError[],
): number | undefined {
  const value = textOf(form, name);
  if (value === undefined) return undefined;
  // `Number('')` is 0 and `Number('1e3')` is 1000: ask for digits, then range.
  if (!/^\d{1,9}$/u.test(value) || Number(value) < min || Number(value) > max) {
    errors.push({
      path: name,
      code: 'invalid',
      message: `A whole number from ${String(min)} to ${max.toLocaleString('en-GB')}, or blank for none.`,
    });
    return undefined;
  }
  return Number(value);
}

function textOf(form: FormData, name: string): string | undefined {
  const value = form.get(name);
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length === 0 ? undefined : trimmed;
}

/* ------------------------------------------------------------ outcomes */

/**
 * What a redirect after a decision says (P52/P85e): a closed list, because the
 * value arrives in a query string anybody can edit.
 */
export const INTEGRATION_OUTCOMES = {
  saved: 'Saved. Every process reads the change within 15 seconds.',
  credential_set: 'The credential is sealed and stored. It will not be shown again.',
  credential_cleared: 'The credential is removed; the provider cannot be used until one is stored.',
  endpoint_updated: 'The endpoint is saved.',
  endpoint_deleted: 'The endpoint, its deliveries and their log are deleted.',
  redelivered: 'The delivery is queued again with a fresh retry schedule.',
} as const;

export type IntegrationOutcome = keyof typeof INTEGRATION_OUTCOMES;

export function integrationOutcomeOf(value: unknown): IntegrationOutcome | undefined {
  return typeof value === 'string' && Object.hasOwn(INTEGRATION_OUTCOMES, value)
    ? (value as IntegrationOutcome)
    : undefined;
}
