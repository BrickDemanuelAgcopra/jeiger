/**
 * The personal calendar outside JEIGER (`EVT-9`; feature map §11 "Save event,
 * personal calendar (attending/hosting/saved/past), .ics, Google Calendar" —
 * Super Admin: "Calendar config, integration mgmt"; §11 online row "Zoom OAuth").
 *
 * ## Two account connections, one shape
 *
 * An organizer connects **Zoom** so JEIGER can create the meeting for an online
 * event, and anybody connects **Google Calendar** so the events they attend and
 * host appear there. Both are OAuth 2.0 authorization-code flows against a
 * provider whose *editable* half (on/off, client id, endpoints, scopes) is the
 * `integrations.oauth` config row and whose client secret is an environment value
 * — the `oauth.providers` arrangement P11 made for social sign-in. A provider
 * whose secret is not deployed resolves disabled rather than broken.
 */

import { z } from 'zod';

export const EVENT_INTEGRATION_PROVIDERS = ['zoom', 'google_calendar'] as const;
export const EventIntegrationProviderSchema = z.enum(EVENT_INTEGRATION_PROVIDERS);
export type EventIntegrationProvider = z.infer<typeof EventIntegrationProviderSchema>;

export const INTEGRATION_CONNECTION_STATUSES = ['active', 'error'] as const;
export type IntegrationConnectionStatus = (typeof INTEGRATION_CONNECTION_STATUSES)[number];

/** One provider's editable configuration. Secrets are never here. */
export const IntegrationOauthProviderSchema = z
  .object({
    enabled: z.boolean(),
    /** Public by design — it appears in the authorization URL. */
    clientId: z.string().max(400),
    authorizationUrl: z.url(),
    tokenUrl: z.url(),
    revokeUrl: z.url().optional(),
    /** Where the provider's REST API lives. */
    apiBaseUrl: z.url(),
    scopes: z.array(z.string().min(1).max(200)).max(20),
    /** Derived from `notification.web_base_url` when absent — see `IntegrationProviderRegistry`. */
    redirectUri: z.url().optional(),
  })
  .strict();
export type IntegrationOauthProvider = z.infer<typeof IntegrationOauthProviderSchema>;

export const IntegrationOauthProvidersSchema = z
  .object({
    zoom: IntegrationOauthProviderSchema,
    google_calendar: IntegrationOauthProviderSchema,
  })
  .strict();
export type IntegrationOauthProviders = z.infer<typeof IntegrationOauthProvidersSchema>;

/**
 * Off, with each provider's published endpoints. The URLs are from Zoom's
 * "OAuth 2.0" guide and Google's "Using OAuth 2.0 for Web Server Applications"
 * and Calendar API v3 reference; the scopes are the narrowest that do the job —
 * Zoom's granular meeting write/update/delete scopes, and Google's
 * `calendar.events`, which reaches events and not calendar settings or ACLs.
 */
export const INTEGRATION_OAUTH_DEFAULTS: IntegrationOauthProviders = {
  zoom: {
    enabled: false,
    clientId: '',
    authorizationUrl: 'https://zoom.us/oauth/authorize',
    tokenUrl: 'https://zoom.us/oauth/token',
    revokeUrl: 'https://zoom.us/oauth/revoke',
    apiBaseUrl: 'https://api.zoom.us/v2',
    scopes: ['meeting:write:meeting', 'meeting:update:meeting', 'meeting:delete:meeting'],
  },
  google_calendar: {
    enabled: false,
    clientId: '',
    authorizationUrl: 'https://accounts.google.com/o/oauth2/v2/auth',
    tokenUrl: 'https://oauth2.googleapis.com/token',
    revokeUrl: 'https://oauth2.googleapis.com/revoke',
    apiBaseUrl: 'https://www.googleapis.com/calendar/v3',
    scopes: ['https://www.googleapis.com/auth/calendar.events'],
  },
};

/** What `GET /me/integrations` lists. Never a token. */
export interface IntegrationConnectionView {
  readonly provider: EventIntegrationProvider;
  /** Whether the provider is configured and deployed, so a client can offer "Connect". */
  readonly available: boolean;
  readonly connected: boolean;
  readonly status: IntegrationConnectionStatus | null;
  readonly connectedAt: string | null;
}

/**
 * A Google Calendar event id for a JEIGER event.
 *
 * Google accepts a client-chosen id of 5–1024 characters from base32hex's
 * alphabet, `a-v` and `0-9`. A UUID's hex digits are inside that alphabet, so the
 * id is the UUID without its hyphens behind a fixed prefix — deterministic, so a
 * retried insert of the same event is the same event rather than a duplicate.
 */
export function googleCalendarEventIdFor(eventId: string): string {
  return `jeiger${eventId.replaceAll('-', '').toLowerCase()}`;
}

/** The query parameter the personal feed's token travels in (redacted from logs as `t`). */
export const CALENDAR_FEED_TOKEN_PARAM = 't';
