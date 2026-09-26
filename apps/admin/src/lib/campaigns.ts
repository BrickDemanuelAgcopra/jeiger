/**
 * Notifications ▸ Campaigns' email and push composer — its pure half (P90e ·
 * TASK-090e; `CMS-1` §35 row 6, §40; ADR-117; PRD §12 q731, q740–q742).
 *
 * No `server-only` here: the pages, the actions, the composer and a unit test
 * all read it, and a test that could not import the wording the screen shows
 * would be testing a copy of it.
 *
 * ## The composer is bounded by the owner, not by the contracts
 *
 * The title and body ceilings, the channels and the per-place window come from
 * `GET /admin/campaigns/rules` (P88d's rule: a composer built from a wire
 * ceiling is a 400 waiting for a configured limit below it). `open` there is
 * the switch resolved **for no country**; the send asks it again for the
 * place's country, which is why a closed switch is worded as "may be" and the
 * send is still offered to an operator who holds the permission.
 *
 * ## A place is one select value
 *
 * `country:GB` or `city:<location id>` — {@link audienceOfChoice} turns it into
 * the request's `MarketingAudience` and refuses anything else, so a hand-edited
 * option cannot reach the API as a shape it would 422.
 *
 * ## No link (PRD §12 q742, decided here)
 *
 * The composer has no call-to-action field: a campaign has no consumer page,
 * the phone opens its not-found screen for `/p/*` (q734), and a deep link that
 * is a variable is refused by `DeepLinkTemplateSchema` (q541). The inbox item
 * carries the whole body.
 */

import {
  MarketingAudienceSchema,
  broadcastWait,
  broadcastWaitUnits,
  marketingCampaignRefusalOf,
  marketingCampaignThrottleOf,
  type MarketingAudience,
  type MarketingCampaignChannel,
  type MarketingCampaignStatus,
  type MarketingPlace,
} from '@jeiger/contracts';

/** What reading the console asks, and what the send asks (PRD §12 q741). */
export const CAMPAIGNS_READ = 'permission.notification.read' as const;
export const CAMPAIGNS_SEND = 'permission.campaign.send' as const;

/** Where the email and push half lives, beside the in-app announcements. */
export const CAMPAIGNS_PATH = '/notifications/campaigns';
export const EMAIL_PUSH_PATH = `${CAMPAIGNS_PATH}/email-push`;
export const COMPOSE_PATH = `${EMAIL_PUSH_PATH}/new`;

export function campaignPath(campaignId: string): string {
  return `${EMAIL_PUSH_PATH}/${campaignId}`;
}

/** How many campaigns one page of the list shows. */
export const CAMPAIGN_PAGE_SIZE = 25;

/** The composer's control names — one table, read by the form and the action. */
export const CAMPAIGN_FIELDS = {
  title: 'title',
  body: 'body',
  channels: 'channels',
  place: 'place',
  idempotencyKey: 'idempotencyKey',
} as const;

export const CHANNEL_LABELS: Readonly<Record<MarketingCampaignChannel, string>> = {
  email: 'Email',
  push: 'Push',
  inbox: 'In-app inbox',
};

export const STATUS_LABELS: Readonly<Record<MarketingCampaignStatus, string>> = {
  queued: 'Queued',
  sending: 'Sending',
  sent: 'Sent',
  failed: 'Failed',
};

/* ------------------------------------------------------------------ places */

export function countryChoice(code: string): string {
  return `country:${code}`;
}

export function cityChoice(locationId: string): string {
  return `city:${locationId}`;
}

/** A select value as the request's audience, or `undefined` for anything else. */
export function audienceOfChoice(choice: string | null | undefined): MarketingAudience | undefined {
  if (typeof choice !== 'string') return undefined;
  const separator = choice.indexOf(':');
  if (separator < 0) return undefined;
  const kind = choice.slice(0, separator);
  const value = choice.slice(separator + 1);
  const candidate =
    kind === 'country'
      ? { kind, country: value }
      : kind === 'city'
        ? { kind, locationId: value }
        : undefined;
  const parsed = MarketingAudienceSchema.safeParse(candidate);
  return parsed.success ? parsed.data : undefined;
}

/** "Lisbon (city, PT)" / "GB (country)". */
export function placeLabel(place: MarketingPlace): string {
  if (place.kind === 'country') return `${place.name} (country)`;
  return place.country === null ? `${place.name} (city)` : `${place.name} (city, ${place.country})`;
}

/* --------------------------------------------------------------- the form */

export interface CampaignFormValues {
  readonly title: string;
  readonly body: string;
  readonly channels: readonly string[];
  readonly place: string;
  readonly idempotencyKey: string;
}

/** The submitted form, unvalidated: the action parses it with the contracts schema. */
export function readCampaignForm(form: FormData): CampaignFormValues {
  const text = (name: string): string => {
    const value = form.get(name);
    return typeof value === 'string' ? value : '';
  };
  return {
    title: text(CAMPAIGN_FIELDS.title),
    body: text(CAMPAIGN_FIELDS.body),
    channels: form
      .getAll(CAMPAIGN_FIELDS.channels)
      .filter((value): value is string => typeof value === 'string'),
    place: text(CAMPAIGN_FIELDS.place),
    idempotencyKey: text(CAMPAIGN_FIELDS.idempotencyKey),
  };
}

/**
 * What makes two submissions the same message: the idempotency key is kept
 * while this is unchanged (a retry of one decision is one campaign) and
 * replaced when it changes (different words, or another place, are another).
 */
export function campaignFingerprint(values: Omit<CampaignFormValues, 'idempotencyKey'>): string {
  return JSON.stringify([values.title, values.body, values.channels.toSorted(), values.place]);
}

/**
 * The request paths the API names a field error by, as the composer's control
 * names: `audience` (and `audience.*`) is the place select.
 */
export function controlOfPath(path: string): string {
  if (path === 'audience' || path.startsWith('audience.')) return CAMPAIGN_FIELDS.place;
  if (path.startsWith('channels')) return CAMPAIGN_FIELDS.channels;
  return path;
}

/* --------------------------------------------------------------- refusals */

function plural(count: number, unit: string): string {
  return `${String(count)} ${unit}${count === 1 ? '' : 's'}`;
}

/** A wait as words: "3 hours 20 minutes", "24 hours", "45 minutes", or "a moment". */
export function waitWords(resetsAt: Date, now: Date): string {
  const wait = broadcastWait(resetsAt, now);
  switch (broadcastWaitUnits(wait)) {
    case 'hoursAndMinutes': {
      return `${plural(wait.hours, 'hour')} ${plural(wait.minutes, 'minute')}`;
    }
    case 'hours': {
      return plural(wait.hours, 'hour');
    }
    case 'minutes': {
      return plural(wait.minutes, 'minute');
    }
    case 'now': {
      return 'a moment';
    }
  }
}

/**
 * The sentence for a refused send, from the status and the envelope's
 * `details` (`marketingCampaignRefusalOf`). Every one says what happened to
 * the message, because "was it sent?" is the question an operator has.
 */
export function campaignRefusalMessage(
  status: number,
  details: Readonly<Record<string, unknown>> | undefined,
  apiMessage: string,
  now: Date,
): string {
  switch (marketingCampaignRefusalOf(status, details)) {
    case 'flag': {
      return 'Campaigns are switched off for this place’s country (the marketing_campaigns flag, at System ▸ Feature Flags). Nothing was sent.';
    }
    case 'empty_audience': {
      return 'Nobody in this place has opted in to marketing on the channels you chose, so there is nobody to send it to. Nothing was sent.';
    }
    case 'throttled': {
      const throttle = marketingCampaignThrottleOf(details);
      if (throttle === undefined) return apiMessage;
      const campaigns = `${String(throttle.max)} campaign${throttle.max === 1 ? '' : 's'}`;
      return `This place has already had ${campaigns} in ${String(throttle.windowHours)} hours (marketing.campaign_limit). Another can be sent in ${waitWords(new Date(throttle.resetsAt), now)}. Nothing was sent.`;
    }
    case 'invalid': {
      return 'The campaign could not be sent as written. Nothing was sent.';
    }
    case 'forbidden': {
      return `Sending a campaign needs ${CAMPAIGNS_SEND}. Nothing was sent.`;
    }
    case 'other': {
      return `The campaign could not be sent (${String(status)}). Sending again is safe: the same message is sent at most once.`;
    }
  }
}

/* ---------------------------------------------------------------- outcome */

/** The closed outcome a send redirects with (P52), read back by the detail page. */
export const CAMPAIGN_OUTCOMES = ['sent'] as const;
export type CampaignOutcome = (typeof CAMPAIGN_OUTCOMES)[number];

export function toCampaignOutcome(value: unknown): CampaignOutcome | undefined {
  return CAMPAIGN_OUTCOMES.find((outcome) => outcome === value);
}
