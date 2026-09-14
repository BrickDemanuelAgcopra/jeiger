/**
 * Online and hybrid events (`EVT-8`; feature map §11 "Online/hybrid: meeting URL,
 * Zoom integration, password, instructions, hide link until RSVP, provider
 * whitelist" — Super Admin: "Allowed providers, Zoom OAuth, privacy rule").
 *
 * ## The provider whitelist is data
 *
 * `event.online_providers` lists each allowed meeting provider and the hosts its
 * links live on. A meeting URL whose host is not on the list is refused; the
 * provider it matched is stored beside the link, so a client can render "Join
 * on Zoom" without parsing a URL, and an administrator removing a provider
 * stops new links to it without editing code.
 *
 * ## Who sees the link
 *
 * The meeting link, its password and the joining instructions are one bundle,
 * `OnlineAccess`. Anybody who may see the event learns *that* it is online and
 * on which provider; the bundle itself is shown to them only when the link is
 * not hidden. When it is hidden it is shown to the event's editors and hosts and
 * to people who have RSVPed — a Yes or Maybe answer, or an accepted cost-share
 * invitation (PRD §12 q274). `event.online_link_policy` is the administrator's
 * "privacy rule": `organizer_choice` lets each event decide, `always_hidden`
 * hides every link whatever the organizer chose.
 */

import { z } from 'zod';

/** Lower-case DNS name, no scheme, no port, no path. */
const HostSchema = z
  .string()
  .trim()
  .toLowerCase()
  .min(3)
  .max(253)
  .regex(/^(?:[a-z0-9-]+\.)+[a-z]{2,}$/u, 'A host is a DNS name such as zoom.us.');

/** A provider id: `zoom`, `google_meet`. Stored on the event, so it is a stable token. */
export const OnlineProviderIdSchema = z
  .string()
  .regex(/^[a-z][a-z0-9_]{1,39}$/u, 'A provider id is lower-case letters, digits and underscores.');

export const OnlineProviderRuleSchema = z
  .object({
    provider: OnlineProviderIdSchema,
    /** What a client shows: "Zoom", "Google Meet". */
    label: z.string().trim().min(1).max(60),
    /** A link matches when its host is one of these or a subdomain of one. */
    hosts: z.array(HostSchema).min(1).max(20),
  })
  .strict();
export type OnlineProviderRule = z.infer<typeof OnlineProviderRuleSchema>;

export const OnlineProvidersSchema = z
  .array(OnlineProviderRuleSchema)
  .max(50)
  .refine(
    (rules) => new Set(rules.map((rule) => rule.provider)).size === rules.length,
    'A provider is listed twice.',
  );
export type OnlineProviders = z.infer<typeof OnlineProvidersSchema>;

/**
 * The default whitelist: the four providers most meeting links come from, each
 * with the hosts its own documentation publishes join links on. An ADR-057
 * working default; an administrator adds or removes providers.
 */
export const ONLINE_PROVIDER_DEFAULTS: OnlineProviders = [
  { provider: 'zoom', label: 'Zoom', hosts: ['zoom.us', 'zoomgov.com'] },
  { provider: 'google_meet', label: 'Google Meet', hosts: ['meet.google.com'] },
  {
    provider: 'microsoft_teams',
    label: 'Microsoft Teams',
    hosts: ['teams.microsoft.com', 'teams.live.com'],
  },
  { provider: 'webex', label: 'Webex', hosts: ['webex.com'] },
];

/**
 * The provider a meeting link belongs to, or `undefined` when its host is not
 * whitelisted. Only `https:` links match: a meeting link sent in the clear is a
 * password sent in the clear.
 */
export function onlineProviderFor(url: string, rules: OnlineProviders): string | undefined {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return undefined;
  }
  if (parsed.protocol !== 'https:' || parsed.username !== '' || parsed.password !== '') {
    return undefined;
  }
  const host = parsed.hostname.toLowerCase();
  return rules.find((rule) =>
    rule.hosts.some((allowed) => host === allowed || host.endsWith(`.${allowed}`)),
  )?.provider;
}

/** The administrator's privacy rule (`event.online_link_policy`). */
export const ONLINE_LINK_POLICIES = ['organizer_choice', 'always_hidden'] as const;
export const OnlineLinkPolicySchema = z.enum(ONLINE_LINK_POLICIES);
export type OnlineLinkPolicy = z.infer<typeof OnlineLinkPolicySchema>;

/** Whether an event's link is hidden from viewers who have not RSVPed. */
export function isOnlineLinkHidden(policy: OnlineLinkPolicy, organizerHides: boolean): boolean {
  return policy === 'always_hidden' || organizerHides;
}

/** A memory ceiling on a meeting password; Zoom's own is ten characters. */
export const ONLINE_PASSWORD_MAX_LENGTH = 64;

/** Why a viewer was shown the bundle, or why not. A client words its prompt from this. */
export const ONLINE_ACCESS_REASONS = [
  'public',
  'organizer',
  'host',
  'attendee',
  'rsvp_required',
] as const;
export type OnlineAccessReason = (typeof ONLINE_ACCESS_REASONS)[number];

/** What a viewer sees of an online or hybrid event. */
export interface OnlineAccessView {
  readonly provider: string | null;
  readonly linkHidden: boolean;
  readonly reason: OnlineAccessReason;
  /** `null` unless `reason` grants access. */
  readonly url: string | null;
  readonly password: string | null;
  readonly instructions: string | null;
}
